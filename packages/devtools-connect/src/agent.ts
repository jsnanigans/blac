import { ALL_PATHS, isIsolatedClass, isKeepAliveClass } from '@blac/core';
import type { BlacPlugin, PathSet, PluginContext } from '@blac/core';
import {
  AGENT_HOOK,
  CONNECT_VERSION,
  PROTOCOL_VERSION,
  type AgentMsg,
  type ClientMsg,
  type HistoryEntry,
  type InstanceMeta,
  type InstanceStatus,
  type Paths,
  type SequencedAgentMsg,
} from './protocol';
import { serialize, type SerializeLimits } from './serialize';
import { Consumers } from './consumers';
import {
  createWindowAgentTransport,
  type AgentHook,
  type AgentTransport,
} from './transport';

export interface DevToolsAgentConfig {
  /** Recorded changes kept per instance. */
  historySize?: number;
  /** UTF-8 JSON bytes per history message. Defaults to 1 MiB, minimum 1 KiB. */
  maxHistoryBytes?: number;
  /** Capture useBloc interests and notifications for watched instances in development. */
  traceConsumers?: boolean;
  /** Field names to mask in state, maps and constructor args. */
  redact?: readonly string[];
  /** Allow the page console to access the live, unredacted instance as $bloc. */
  exposeToConsole?: boolean;
  limits?: Partial<SerializeLimits>;
}

type Container = NonNullable<PluginContext['container']>;
type Body = SequencedAgentMsg extends infer M
  ? M extends M
    ? Omit<M, 'session' | 'seq'>
    : never
  : never;

interface Change {
  trace?: ReturnType<Consumers['capture']>;
  version: number;
  at: number;
  paths: Paths;
  state: unknown;
}

interface Entry {
  id: string;
  generation: number;
  /** The core's id, without the `#n` added for a duplicate. */
  baseId: string;
  container: Container;
  keepAlive: boolean;
  isolated: boolean;
  active: boolean;
  className: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  args: unknown;
  ring: Change[];
  lastRelease?: InstanceStatus['lastRelease'];
  heldSince?: Map<string, number>;
  lastInjection?: InstanceStatus['lastInjection'];
}

interface Batch {
  firstVersion: number;
  firstAt: number;
  version: number;
  at: number;
  paths: Paths;
}

// Registry IDs can collide across distinct constructors with the same name.
function registration({ container, baseId, className }: Entry) {
  const type = container.constructor as Parameters<typeof isKeepAliveClass>[0];
  const instances = container.$blac.registry.getInstancesMap(type);
  const record = instances.get(baseId.slice(className.length + 1));
  return record?.instance === container ? record : undefined;
}

interface Connection {
  transport: AgentTransport;
  active: boolean;
  seq: number;
  watching: string | null;
  selectionOrder: number;
  /** Last history version sent for `watching`. */
  sent: number;
  created: string[];
  changed: Map<string, Batch>;
  disposed: Array<{ id: string; at: number; batch?: Batch }>;
  status: Set<string>;
  ephemeral: Map<string, number>;
  off: Array<() => void>;
}

const FLUSH_MS = 16;
const newSession = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const encoder = new TextEncoder();
const byteSize = (data: unknown) => encoder.encode(JSON.stringify(data)).length;
/** The page global the selected instance is exposed as. */
const CONSOLE_GLOBAL = '$bloc';

const mergePaths = (a: Paths | undefined, b: Paths): Paths => {
  if (a === undefined) return b;
  if (a === 'all' || b === 'all') return 'all';
  return [...new Set([...a, ...b])];
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * The core only reports precise paths while a path-scoped consumer (e.g.
 * `useBloc`) is registered; otherwise it reports everything. In that case fall
 * back to the top-level keys that differ, which costs one shallow compare.
 */
function decodePaths(
  container: Container,
  paths: PathSet,
  prev: unknown,
  next: unknown,
): Paths {
  if (paths !== ALL_PATHS) {
    const { interner } = container as unknown as {
      interner: { lookup(id: number): string };
    };
    try {
      return [
        ...new Set(
          [...(paths as Set<number>)].map((id) => interner.lookup(id)),
        ),
      ];
    } catch {
      return 'all';
    }
  }
  if (!isObject(prev) || !isObject(next)) return 'all';
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const changed = [...keys].filter((key) => {
    const left = Object.getOwnPropertyDescriptor(prev, key);
    const right = Object.getOwnPropertyDescriptor(next, key);
    return !left || !right || !Object.is(left.value, right.value);
  });
  return changed.length > 0 ? changed : 'all';
}

/**
 * Records every container with plain references (no serialization) and only
 * serializes and sends once a client has said `hello`.
 */
export class DevToolsAgent implements BlacPlugin {
  readonly name = 'DevToolsAgent';
  readonly version = '3.0.0';

  private session = newSession();
  private readonly historySize: number;
  private readonly maxHistoryBytes: number;
  private byContainer = new WeakMap<object, Entry>();
  private readonly byId = new Map<string, Entry>();
  private readonly connections = new Set<Connection>();
  private hook?: AgentHook & { react?: Pick<Consumers, 'commit' | 'notify'> };
  private consumers?: Consumers;
  private previousConsole?: PropertyDescriptor;
  private ctx: PluginContext | undefined;
  private exposed: Container | undefined;
  private selectionOrder = 0;
  private readonly redact?: ReadonlySet<string>;
  private duplicates = 0;
  private generation = 0;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly config: DevToolsAgentConfig = {}) {
    this.historySize =
      config.historySize !== undefined && Number.isFinite(config.historySize)
        ? Math.max(1, Math.floor(config.historySize))
        : 50;
    this.maxHistoryBytes =
      config.maxHistoryBytes !== undefined &&
      Number.isFinite(config.maxHistoryBytes)
        ? Math.max(1024, Math.floor(config.maxHistoryBytes))
        : 1024 * 1024;
    if (config.redact?.length) this.redact = new Set(config.redact);
  }

  private sendHistory(
    conn: Connection,
    entry: Entry,
    after = -1,
    before = Infinity,
  ): void {
    const entries: HistoryEntry[] = [];
    const body = {
      t: 'history' as const,
      id: entry.id,
      generation: entry.generation,
      oldestVersion: entry.ring[0].version,
      entries,
    };
    let remaining =
      this.maxHistoryBytes -
      byteSize({ ...body, session: this.session, seq: conn.seq + 1 });
    for (let i = entry.ring.length - 1; i >= 0; i--) {
      const change = entry.ring[i];
      if (change.version >= before) continue;
      if (change.version <= after) break;
      const { version, at, paths } = change;
      let snapshot: HistoryEntry = {
        version,
        at,
        paths,
        state: serialize(change.state, this.config.limits, this.redact),
        ...(change.trace && { consumers: change.trace() }),
      };
      snapshot.bytes = byteSize(snapshot);
      let cost =
        snapshot.bytes + String(snapshot.bytes).length + ',"bytes":'.length;
      if (cost > remaining) {
        if (entries.length) break;
        snapshot = {
          version,
          at,
          paths: 'all',
          state: {
            __type: 'Truncated',
            reason: 'bytes',
            total: snapshot.bytes,
          },
        };
        snapshot.bytes = byteSize(snapshot);
        cost = byteSize(snapshot);
      }
      entries.push(snapshot);
      remaining -= cost + 1;
    }
    if (entries.length || after < 0) {
      entries.reverse();
      this.send(conn, body);
    }
  }

  onInstall(ctx: PluginContext): void {
    this.ctx = ctx;
    const react = this.config.traceConsumers
      ? new Consumers(
          (container) => {
            const entry = this.byContainer.get(container);
            if (entry)
              for (const conn of this.connections)
                if (conn.watching === entry.id) return true;
            return false;
          },
          (container) => {
            const entry = this.byContainer.get(container);
            if (!entry) return;
            for (const conn of this.connections)
              if (conn.watching === entry.id) conn.status.add(entry.id);
            this.scheduleFlush();
          },
        )
      : undefined;
    this.consumers = react;
    this.hook = {
      connect: (transport) => this.connect(transport),
      react: react && {
        commit: (container, ...args) => {
          if (this.byContainer.has(container)) react.commit(container, ...args);
        },
        notify: react.notify.bind(react),
      },
    };
    (globalThis as Record<symbol, unknown>)[AGENT_HOOK] = this.hook;
    if (typeof window === 'undefined') return;
    const transport = createWindowAgentTransport();
    this.connect(transport);
    transport.send({ t: 'ready', protocol: PROTOCOL_VERSION });
  }

  onUninstall(): void {
    for (const conn of this.connections) {
      if (conn.active) this.rawSend(conn, { t: 'bye' });
      this.drop(conn);
    }
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const g = globalThis as Record<symbol, unknown>;
    if (g[AGENT_HOOK] === this.hook) delete g[AGENT_HOOK];
    this.session = newSession();
    this.byId.clear();
    this.byContainer = new WeakMap();
    this.consumers = undefined;
    this.hook = undefined;
    this.ctx = undefined;
    this.syncConsole();
  }

  onCreated(ctx: PluginContext): void {
    const container = ctx.container;
    if (!container || isExcluded(container)) return;

    const meta = ctx.getInstanceMetadata(container);
    const baseId = meta.id;
    const generation = ++this.generation;
    const publicId =
      (this.redact && meta.args !== undefined) ||
      baseId.length > this.maxHistoryBytes / 12
        ? `${meta.className.slice(0, 40)}:private-${generation}`
        : baseId;
    let id = publicId;
    while (this.byId.has(id)) id = `${publicId}#${++this.duplicates}`;
    const Type = container.constructor as Parameters<
      typeof isKeepAliveClass
    >[0];
    const entry: Entry = {
      id,
      generation,
      baseId,
      container,
      keepAlive: isKeepAliveClass(Type),
      isolated: isIsolatedClass(Type),
      active: false,
      className: meta.className,
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.createdAt,
      version: 0,
      args: meta.args,
      ring: [
        {
          version: 0,
          at: meta.createdAt,
          paths: 'all',
          state: container.state,
        },
      ],
    };
    this.byContainer.set(container, entry);
    this.byId.set(id, entry);

    for (const conn of this.connections) if (conn.active) conn.created.push(id);
    this.scheduleFlush();
  }

  onStateChange(
    ctx: PluginContext,
    prev: unknown,
    next: unknown,
    paths: PathSet,
  ): void {
    const container = ctx.container;
    const entry = container && this.byContainer.get(container);
    if (!container || !entry) return;

    const at = Date.now();
    const decoded = decodePaths(container, paths, prev, next);
    entry.version++;
    entry.updatedAt = at;
    entry.ring.push({
      version: entry.version,
      at,
      paths: decoded,
      state: next,
      trace: this.consumers?.capture(container, next, decoded),
    });
    if (entry.ring.length > this.historySize) entry.ring.shift();

    for (const conn of this.connections) {
      if (!conn.active) continue;
      const batch = conn.changed.get(entry.id);
      if (batch) {
        batch.paths = mergePaths(batch.paths, decoded);
        batch.at = at;
        batch.version = entry.version;
      } else {
        conn.changed.set(entry.id, {
          firstVersion: entry.version,
          firstAt: at,
          version: entry.version,
          at,
          paths: decoded,
        });
      }
    }
    this.scheduleFlush();
  }

  /** Only live instances are kept; a disposed one is forgotten at once. */
  onDestroyed(ctx: PluginContext): void {
    const container = ctx.container;
    const entry = container && this.byContainer.get(container);
    if (!entry) return;

    this.byContainer.delete(container);
    this.byId.delete(entry.id);
    const at = Date.now();
    for (const conn of this.connections) {
      if (!conn.active) continue;
      if (conn.watching === entry.id) conn.watching = null;
      const batch = conn.changed.get(entry.id);
      conn.changed.delete(entry.id);
      conn.status.delete(entry.id);
      const pending = conn.created.indexOf(entry.id);
      // Created and disposed within one flush: the client never saw it.
      if (pending >= 0) {
        conn.created.splice(pending, 1);
        const { className } = entry;
        conn.ephemeral.set(className, (conn.ephemeral.get(className) ?? 0) + 1);
      } else conn.disposed.push({ id: entry.id, at, batch });
    }
    if (this.exposed === container) this.syncConsole();
    this.scheduleFlush();
  }

  onActivate(ctx: PluginContext): void {
    this.setActive(ctx, true);
  }

  onDeactivate(ctx: PluginContext): void {
    this.setActive(ctx, false);
  }

  onRefAcquired(ctx: PluginContext, id: string): void {
    const entry = ctx.container && this.byContainer.get(ctx.container);
    if (
      entry &&
      !id.startsWith('useBloc@') &&
      !id.startsWith('_watch_') &&
      !entry.heldSince?.has(id)
    )
      (entry.heldSince ??= new Map()).set(id, Date.now());
    this.statusChanged(ctx);
  }

  onRefReleased(ctx: PluginContext, id: string): void {
    const container = ctx.container;
    const entry = container && this.byContainer.get(container);
    if (!container || !entry) return;
    entry.lastRelease = { id, at: Date.now() };
    if (
      (this.consumers || entry.heldSince?.has(id)) &&
      !(
        registration(entry)?.refs.has(id) ??
        ctx.getRefIds(entry.baseId).includes(id)
      )
    ) {
      this.consumers?.release(container, id);
      entry.heldSince?.delete(id);
    }
    this.statusChanged(ctx);
  }

  onDepsChanged(
    ctx: PluginContext,
    previous: Readonly<Record<string, unknown>>,
    current: Readonly<Record<string, unknown>>,
  ): void {
    const entry = ctx.container && this.byContainer.get(ctx.container);
    if (!entry) return;
    const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
    entry.lastInjection = {
      at: Date.now(),
      keys: [...keys].filter((k) => !Object.is(previous[k], current[k])),
    };
    this.statusChanged(ctx);
  }

  onHydrationChange(ctx: PluginContext): void {
    this.statusChanged(ctx);
  }

  private setActive(ctx: PluginContext, active: boolean): void {
    const entry = ctx.container && this.byContainer.get(ctx.container);
    if (!entry) return;
    entry.active = active;
    this.statusChanged(ctx);
  }

  private statusChanged(ctx: PluginContext): void {
    const entry = ctx.container && this.byContainer.get(ctx.container);
    if (!entry) return;
    for (const conn of this.connections) {
      if (conn.active) conn.status.add(entry.id);
    }
    this.scheduleFlush();
  }

  /** Attach a client transport. Nothing is sent until it says `hello`. */
  connect(transport: AgentTransport): () => void {
    const conn: Connection = {
      transport,
      active: false,
      seq: 0,
      watching: null,
      selectionOrder: 0,
      sent: 0,
      created: [],
      changed: new Map(),
      disposed: [],
      status: new Set(),
      ephemeral: new Map(),
      off: [],
    };
    this.connections.add(conn);
    conn.off.push(
      transport.onMessage((msg) => this.handle(conn, msg)),
      transport.onClose(() => this.drop(conn)),
    );
    return () => this.drop(conn);
  }

  private handle(conn: Connection, msg: ClientMsg): void {
    switch (msg.t) {
      case 'hello': {
        const compatible = msg.protocol === PROTOCOL_VERSION;
        this.reset(conn, compatible);
        this.send(conn, {
          t: 'welcome',
          protocol: PROTOCOL_VERSION,
          version: CONNECT_VERSION,
          consoleEnabled: !!this.config.exposeToConsole,
          traceConsumers: !!this.config.traceConsumers,
          relationships: true,
          recording: {
            historySize: this.historySize,
            maxHistoryBytes: this.maxHistoryBytes,
            redacting: !!this.redact,
          },
          instances: compatible ? this.allMeta() : [],
        });
        break;
      }
      case 'bye':
        this.reset(conn, false);
        break;
      case 'watch': {
        if (!conn.active) break;
        const entry = msg.id ? this.byId.get(msg.id) : undefined;
        const current =
          msg.generation === undefined || entry?.generation === msg.generation
            ? entry
            : undefined;
        conn.watching = current?.id ?? null;
        conn.sent = current?.version ?? 0;
        conn.selectionOrder = ++this.selectionOrder;
        this.syncConsole();
        if (current && this.consumers)
          this.send(conn, {
            t: 'status',
            id: current.id,
            status: this.status(current, true),
          });
        break;
      }
      case 'relationships': {
        const entry =
          conn.active && conn.watching === msg.id && this.byId.get(msg.id);
        if (entry && msg.generation === entry.generation) {
          const status = this.status(entry, true);
          status.relationships = this.relationships(entry);
          this.send(conn, { t: 'status', id: entry.id, status });
        }
        break;
      }
      case 'history': {
        const entry = conn.active ? this.byId.get(msg.id) : undefined;
        if (
          !entry ||
          (msg.generation !== undefined && msg.generation !== entry.generation)
        )
          break;
        this.sendHistory(conn, entry, -1, msg.before);
        break;
      }
      case 'snapshot':
        if (!conn.active) break;
        this.reset(conn, true);
        this.send(conn, { t: 'snapshot', instances: this.allMeta() });
        break;
    }
  }

  private reset(conn: Connection, active: boolean) {
    conn.active = active;
    conn.seq = 0;
    conn.watching = null;
    this.syncConsole();
    conn.sent = 0;
    conn.created = [];
    conn.changed.clear();
    conn.disposed = [];
    conn.status.clear();
    conn.ephemeral.clear();
  }

  /** Expose the selected instance in the page console, like React's `$r`. */
  private syncConsole(): void {
    if (!this.config.exposeToConsole) return;
    let selected: Connection | undefined;
    for (const conn of this.connections) {
      if (
        conn.active &&
        conn.watching &&
        conn.selectionOrder > (selected?.selectionOrder ?? 0)
      )
        selected = conn;
    }
    const container = selected?.watching
      ? this.byId.get(selected.watching)?.container
      : undefined;
    if (this.exposed === container) return;
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      CONSOLE_GLOBAL,
    );
    if (container) {
      if (descriptor && !descriptor.configurable) return;
      if (!this.exposed || descriptor?.value !== this.exposed)
        this.previousConsole = descriptor;
      if (
        !Reflect.defineProperty(globalThis, CONSOLE_GLOBAL, {
          configurable: true,
          writable: true,
          value: container,
        })
      )
        return;
    } else {
      if (descriptor?.value === this.exposed) {
        if (this.previousConsole)
          Reflect.defineProperty(
            globalThis,
            CONSOLE_GLOBAL,
            this.previousConsole,
          );
        else Reflect.deleteProperty(globalThis, CONSOLE_GLOBAL);
      }
      this.previousConsole = undefined;
    }
    this.exposed = container;
  }

  private hasActive(): boolean {
    for (const conn of this.connections) if (conn.active) return true;
    return false;
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) return;
    if (!this.hasActive()) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, FLUSH_MS);
  }

  private flush(): void {
    for (const conn of this.connections) {
      if (!conn.active) continue;
      const { created, changed, disposed, status, ephemeral } = conn;
      conn.created = [];
      conn.changed = new Map();
      conn.disposed = [];
      conn.status = new Set();
      conn.ephemeral = new Map();

      // Disposals first, so a keyed instance re-created in the same frame
      // (same id) arrives after its predecessor is gone.
      for (const { id, at, batch } of disposed) {
        if (batch) this.send(conn, { t: 'changed', id, ...batch });
        this.send(conn, { t: 'disposed', id, at });
      }
      if (ephemeral.size > 0) {
        const counts = Object.fromEntries(ephemeral);
        this.send(conn, { t: 'ephemeral', at: Date.now(), counts });
      }
      for (const id of created) {
        const entry = this.byId.get(id);
        if (entry) this.send(conn, { t: 'created', meta: this.meta(entry) });
        status.delete(id);
      }
      for (const id of status) {
        const entry = this.byId.get(id);
        if (entry) {
          this.send(conn, {
            t: 'status',
            id,
            status: this.status(entry, conn.watching === id),
          });
        }
      }
      for (const [id, batch] of changed) {
        const entry = this.byId.get(id);
        if (!entry) continue;
        this.send(conn, { t: 'changed', id, ...batch });
        if (conn.watching !== id) continue;
        const after = conn.sent;
        conn.sent = entry.version;
        this.sendHistory(conn, entry, after);
      }
    }
  }

  private allMeta(): InstanceMeta[] {
    return [...this.byId.values()].map((entry) => this.meta(entry));
  }

  private meta(entry: Entry): InstanceMeta {
    return {
      id: entry.id,
      generation: entry.generation,
      className: entry.className,
      name: entry.name,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      version: entry.version,
      ...(entry.args !== undefined && {
        args: serialize(entry.args, this.config.limits, this.redact),
      }),
      keepAlive: entry.keepAlive,
      isolated: entry.isolated,
      status: this.status(entry),
    };
  }

  private relationships(entry: Entry) {
    const { container } = entry;
    const { registry } = container.$blac;
    const identity = ({ id, generation, name, className }: Entry) => ({
      id,
      generation,
      name,
      className,
    });
    const dependencies = [];
    const dependents = [];
    for (const Type of registry.getTypes()) {
      for (const row of registry.getInstancesMap(Type).values()) {
        if (!row.dependents?.size) continue;
        if (row.instance === container) {
          for (const owner of row.dependents) {
            const source = this.byContainer.get(owner);
            if (source) dependents.push(identity(source));
          }
        }
        if (row.dependents.has(container)) {
          const target = this.byContainer.get(row.instance);
          if (target) dependencies.push(identity(target));
        }
      }
    }
    return { dependencies, dependents, injected: Object.keys(container.deps) };
  }

  private status(entry: Entry, watched = false): InstanceStatus {
    const record = registration(entry);
    const refs = record
      ? [...record.refs.keys()]
      : (this.ctx?.getRefIds(entry.baseId) ?? []);
    const meta = this.ctx?.getInstanceMetadata(entry.container);
    return {
      active: entry.active || refs.length > 0 || !!record?.dependents?.size,
      refs,
      ...(entry.lastRelease && { lastRelease: entry.lastRelease }),
      ...(entry.heldSince?.size && {
        heldSince: Object.fromEntries(entry.heldSince),
      }),
      ...(entry.lastInjection && { lastInjection: entry.lastInjection }),
      ...(watched &&
        this.consumers && {
          consumers: this.consumers.list(entry.container),
        }),
      hydration: meta?.hydrationStatus ?? 'idle',
      ...(meta?.hydrationError && {
        hydrationError: String(meta.hydrationError.message),
      }),
      ...(meta?.changedWhileHydrating && { changedWhileHydrating: true }),
    };
  }

  private send(conn: Connection, body: Body): void {
    this.rawSend(conn, {
      ...body,
      session: this.session,
      seq: ++conn.seq,
    } as AgentMsg);
  }

  private rawSend(conn: Connection, msg: AgentMsg): void {
    try {
      conn.transport.send(msg);
    } catch {
      this.drop(conn);
    }
  }

  private drop(conn: Connection): void {
    if (!this.connections.delete(conn)) return;
    this.syncConsole();
    for (const off of conn.off) off();
    conn.active = false;
  }
}

function isExcluded(container: Container): boolean {
  return (
    (container.constructor as { __excludeFromDevTools?: boolean })
      .__excludeFromDevTools === true
  );
}

export function createDevToolsAgent(
  config?: DevToolsAgentConfig,
): DevToolsAgent {
  return new DevToolsAgent(config);
}
