import {
  AGENT_HOOK,
  PROTOCOL_VERSION,
  type AgentMsg,
  type HistoryEntry,
  type InstanceIdentity,
  type InstanceMeta,
  type Paths,
  type Recording,
  type SequencedAgentMsg,
} from './protocol';
import {
  createMemoryTransportPair,
  type AgentHook,
  type ClientTransport,
} from './transport';

type Event = Exclude<SequencedAgentMsg, { t: 'welcome' | 'snapshot' }>;

export type ClientStatus =
  | 'connecting'
  | 'connected'
  | 'incompatible'
  | 'closed';

export interface LogEntry extends InstanceIdentity {
  key: number;
  kind: 'created' | 'changed' | 'disposed';
  at: number;
  existing?: boolean;
  firstVersion?: number;
  firstAt?: number;
  version?: number;
  paths?: Paths;
}

export interface ActivityBucket {
  at: number;
  count: number;
}

export interface LiveInstance extends InstanceMeta {
  activity?: ActivityBucket[];
}

const identity = ({
  id,
  generation,
  className,
  name,
}: InstanceIdentity): InstanceIdentity => ({ id, generation, className, name });

function addActivity(
  buckets: ActivityBucket[] = [],
  at: number,
  count: number,
) {
  const second = Math.floor(at / 1000) * 1000;
  const last = buckets[buckets.length - 1];
  if (last?.at === second) {
    return [...buckets.slice(0, -1), { at: second, count: last.count + count }];
  }
  return [
    ...buckets.filter((b) => b.at > second - 60_000).slice(-59),
    { at: second, count },
  ];
}

/** Instances of a class that lived under `SHORT_LIVED_MS`. */
export interface ChurnEntry {
  className: string;
  at: number;
  count: number;
}

export const SHORT_LIVED_MS = 1000;
const CHURN_SIZE = 200;

export interface ClientState {
  status: ClientStatus;
  session?: string;
  /** Events after this key may be missing until the next snapshot. */
  gapAfter?: number;
  /** Set when `status` is `'incompatible'`. */
  agentProtocol?: number;
  /** The agent's `CONNECT_VERSION`; unset for agents that predate it. */
  agentVersion?: string;
  consoleEnabled?: boolean;
  traceConsumers?: boolean;
  supportsRelationships?: boolean;
  recording?: Recording;
  oldestVersion?: number;
  canLoadEarlier?: boolean;
  instances: LiveInstance[];
  selectedId: string | null;
  unavailable?: InstanceIdentity;
  /** Recorded changes of the selected instance, oldest first. */
  history: HistoryEntry[];
  log: LogEntry[];
  /** Short-lived instances, oldest first. */
  churn: ChurnEntry[];
}

export interface DevToolsClientOptions {
  logSize?: number;
  historySize?: number;
}

/**
 * Speaks the protocol and exposes a store for `useSyncExternalStore`
 * (`subscribe` / `getSnapshot`). Knows nothing about `@blac/core`.
 */
export class DevToolsClient {
  private readonly listeners = new Set<() => void>();
  private instances = new Map<string, LiveInstance>();
  private legacyGeneration = 0;
  private readonly logSize: number;
  private readonly historySize?: number;
  private recording?: Recording;
  private oldestVersion?: number;
  private status: ClientStatus = 'connecting';
  private agentProtocol: number | undefined;
  private agentVersion: string | undefined;
  private consoleEnabled?: boolean;
  private traceConsumers?: boolean;
  private supportsRelationships?: boolean;
  private session: string | undefined;
  private lastSeq = 0;
  private resyncing = false;
  private selectedId: string | null = null;
  private selected?: InstanceIdentity;
  private locked = false;
  private gapAfter?: number;
  private history: HistoryEntry[] = [];
  /** Grows to twice `logSize` before trimming, so appends stay O(1). */
  private log: LogEntry[] = [];
  private logView: LogEntry[] = [];
  private logDirty = false;
  private logKey = 0;
  private churn: ChurnEntry[] = [];
  private notifyQueued = false;
  private state: ClientState;
  private readonly off: Array<() => void>;

  constructor(
    private readonly transport: ClientTransport,
    { logSize = 1000, historySize }: DevToolsClientOptions = {},
  ) {
    this.logSize = Number.isFinite(logSize)
      ? Math.max(1, Math.floor(logSize))
      : 1000;
    if (historySize !== undefined && Number.isFinite(historySize))
      this.historySize = Math.max(1, Math.floor(historySize));
    this.state = this.build();
    this.off = [
      transport.onMessage((msg) => this.handle(msg)),
      transport.onClose(() => this.setClosed()),
    ];
    this.hello();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ClientState => this.state;

  /** Pass a lifetime to inspect a historical event without following replacements. */
  select(id: string | null, lifetime?: InstanceIdentity): void {
    const target = lifetime ?? (id ? this.instances.get(id) : undefined);
    this.locked = !!lifetime;
    if (
      id === this.selectedId &&
      target?.generation === this.selected?.generation
    )
      return;
    this.selectedId = id;
    this.selected = target && identity(target);
    this.history = [];
    this.watchSelected();
    this.touch();
  }

  refreshRelationships(): void {
    const current = this.current();
    if (!current || !this.supportsRelationships) return;
    this.transport.send({
      t: 'relationships',
      id: current.id,
      generation: current.generation,
    });
  }

  private earlierPage(): number | undefined {
    if (this.oldestVersion === undefined) return;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const { version } = this.history[i];
      if (
        version > this.oldestVersion &&
        this.history[i - 1]?.version !== version - 1
      )
        return version;
    }
  }

  loadEarlier(): void {
    const current = this.current();
    const before = this.earlierPage();
    if (current && before !== undefined) {
      this.transport.send({
        t: 'history',
        id: current.id,
        generation: current.generation,
        before,
      });
    }
  }

  clearLog(): void {
    this.gapAfter = undefined;
    this.log = [];
    this.logDirty = true;
    this.touch();
  }

  close(): void {
    if (this.status === 'closed') return;
    this.transport.send({ t: 'bye' });
    this.transport.close();
    this.setClosed();
  }

  private hello(): void {
    this.transport.send({ t: 'hello', protocol: PROTOCOL_VERSION });
  }

  private current(): LiveInstance | undefined {
    const meta = this.selectedId && this.instances.get(this.selectedId);
    return meta &&
      (!this.locked || this.selected?.generation === meta.generation)
      ? meta
      : undefined;
  }

  private watchSelected(): void {
    this.oldestVersion = undefined;
    const current = this.current();
    if (current) this.selected = identity(current);
    const generation = current?.generation;
    this.transport.send({ t: 'watch', id: current?.id ?? null, generation });
    if (current)
      this.transport.send({ t: 'history', id: current.id, generation });
  }

  private setClosed(): void {
    if (this.status === 'closed') return;
    this.status = 'closed';
    this.clearLive();
    this.selected = undefined;
    this.selectedId = null;
    for (const off of this.off) off();
    this.touch();
  }

  private clearLive(): void {
    this.instances.clear();
    this.history = [];
    this.oldestVersion = undefined;
    this.resyncing = false;
  }

  private handle(msg: AgentMsg): void {
    if (this.status === 'closed') return;
    if (msg.t === 'ready') return this.hello();
    if (msg.t === 'bye') return this.waitForAgent();

    if (msg.t === 'welcome') {
      this.agentVersion = msg.version;
      this.consoleEnabled = msg.consoleEnabled;
      this.traceConsumers = msg.traceConsumers;
      this.supportsRelationships = msg.relationships;
      this.recording = msg.recording;
      if (msg.protocol !== PROTOCOL_VERSION) {
        this.clearLive();
        this.status = 'incompatible';
        this.agentProtocol = msg.protocol;
        return this.touch();
      }
      return this.adopt(msg.session, msg.seq, msg.instances);
    }
    if (this.status !== 'connected') return;
    if (msg.t === 'snapshot') {
      return this.adopt(msg.session, msg.seq, msg.instances);
    }

    if (this.resyncing) return;
    if (msg.session !== this.session || msg.seq !== this.lastSeq + 1) {
      return this.resync();
    }
    this.lastSeq = msg.seq;
    this.apply(msg);
  }

  private resync(): void {
    if (this.resyncing) return;
    this.resyncing = true;
    this.transport.send({ t: 'snapshot' });
  }

  /**
   * The agent went away (reload, navigation, lost port). Its instances are
   * gone; the log stays until a new session starts over.
   */
  private waitForAgent(): void {
    this.status = 'connecting';
    this.agentProtocol = undefined;
    this.agentVersion = undefined;
    this.clearLive();
    this.touch();
  }

  /** The selection survives a new session so a reload keeps the inspector. */
  private adopt(session: string, seq: number, instances: InstanceMeta[]): void {
    instances = instances.map((meta) => this.withGeneration(meta));
    const fresh = session !== this.session;
    this.history = [];
    if (fresh) {
      this.session = session;
      this.locked = false;
      this.selected = undefined;
      this.gapAfter = undefined;
      this.log = [];
      this.logDirty = true;
      this.churn = [];
      // Start the log with what already exists, so it isn't blank on connect.
      for (const meta of [...instances].sort(
        (a, b) => a.createdAt - b.createdAt,
      )) {
        this.record('created', meta, meta.createdAt, {
          existing: true,
          version: meta.version,
        });
      }
    } else this.gapAfter = this.logKey;
    this.lastSeq = seq;
    this.resyncing = false;
    this.status = 'connected';
    this.agentProtocol = undefined;
    const previous = this.instances;
    this.instances = new Map();
    for (const meta of instances) {
      const old = previous.get(meta.id);
      this.instances.set(
        meta.id,
        !fresh && old && old.generation === meta.generation
          ? { ...meta, activity: old.activity }
          : meta,
      );
    }
    if (this.selectedId) this.watchSelected();
    this.touch();
  }

  private withGeneration(meta: InstanceMeta): InstanceMeta {
    return meta.generation === undefined
      ? { ...meta, generation: --this.legacyGeneration }
      : meta;
  }

  private apply(msg: Event): void {
    switch (msg.t) {
      case 'created': {
        const meta = this.withGeneration(msg.meta);
        this.instances.set(meta.id, meta);
        this.record('created', meta, meta.createdAt);
        if (msg.meta.id === this.selectedId) {
          this.history = [];
          this.watchSelected();
        } else if (!this.locked && this.isRecreationOfSelected(msg.meta.id)) {
          this.selectedId = msg.meta.id;
          this.history = [];
          this.watchSelected();
        }
        break;
      }
      case 'changed': {
        const meta = this.instances.get(msg.id);
        if (!meta) return;
        const firstVersion =
          msg.firstVersion ?? Math.min(meta.version + 1, msg.version);
        const next = {
          ...meta,
          version: msg.version,
          updatedAt: msg.at,
          activity: addActivity(
            meta.activity,
            msg.at,
            msg.version - firstVersion + 1,
          ),
        };
        this.instances.set(msg.id, next);
        this.record('changed', next, msg.at, {
          version: msg.version,
          firstVersion,
          firstAt: msg.firstAt,
          paths: msg.paths,
        });
        break;
      }
      case 'status': {
        const meta = this.instances.get(msg.id);
        if (!meta) return;
        const status =
          msg.status.relationships || !meta.status?.relationships
            ? msg.status
            : { ...msg.status, relationships: meta.status.relationships };
        this.instances.set(msg.id, { ...meta, status });
        break;
      }
      case 'ephemeral':
        for (const [className, count] of Object.entries(msg.counts)) {
          this.addChurn({ className, at: msg.at, count });
        }
        break;
      case 'disposed': {
        const meta = this.instances.get(msg.id);
        if (!meta) return;
        this.instances.delete(msg.id);
        if (msg.id === this.selectedId) this.history = [];
        this.record('disposed', meta, msg.at, { version: meta.version });
        if (msg.at - meta.createdAt < SHORT_LIVED_MS) {
          this.addChurn({ className: meta.className, at: msg.at, count: 1 });
        }
        break;
      }
      // Older agents keep disposed instances and send this when they drop one.
      case 'removed':
        this.instances.delete(msg.id);
        break;
      case 'history': {
        const current = this.current();
        if (
          !current ||
          msg.id !== current.id ||
          (msg.generation !== undefined &&
            msg.generation !== current.generation)
        )
          return;
        const byVersion = new Map(this.history.map((e) => [e.version, e]));
        for (const entry of msg.entries) byVersion.set(entry.version, entry);
        const limit = this.historySize ?? this.recording?.historySize ?? 50;
        const received =
          msg.entries[msg.entries.length - 1]?.version ?? current.version;
        const latest = Math.max(
          received,
          this.history[this.history.length - 1]?.version ?? 0,
        );
        this.oldestVersion =
          msg.oldestVersion === undefined
            ? undefined
            : Math.max(msg.oldestVersion, latest - limit + 1);
        const oldest = this.oldestVersion ?? 0;
        this.history = [...byVersion.values()]
          .filter((e) => e.version >= oldest)
          .sort((a, b) => a.version - b.version)
          .slice(-limit);
        break;
      }
    }
    this.touch();
  }

  private record(
    kind: LogEntry['kind'],
    meta: InstanceMeta,
    at: number,
    details?: Pick<
      LogEntry,
      'version' | 'paths' | 'firstVersion' | 'firstAt' | 'existing'
    >,
  ): void {
    const entry: LogEntry = {
      key: ++this.logKey,
      kind,
      ...identity(meta),
      at,
      ...details,
    };
    this.log.push(entry);
    if (this.log.length > this.logSize * 2) {
      this.log = this.log.slice(-this.logSize);
    }
    this.logDirty = true;
  }

  private addChurn(entry: ChurnEntry): void {
    this.churn = [...this.churn.slice(1 - CHURN_SIZE), entry];
  }

  /** A keyed instance came back (`Id#n`) after the selected one was disposed. */
  private isRecreationOfSelected(id: string): boolean {
    return (
      !!this.selectedId &&
      !this.instances.has(this.selectedId) &&
      baseId(this.selectedId) === baseId(id)
    );
  }

  private touch(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      this.state = this.build();
      for (const listener of this.listeners) listener();
    });
  }

  private build(): ClientState {
    if (this.logDirty) {
      this.logDirty = false;
      this.logView = this.log.slice(-this.logSize);
    }
    return {
      status: this.status,
      session: this.session,
      gapAfter: this.gapAfter,
      agentProtocol: this.agentProtocol,
      agentVersion: this.agentVersion,
      consoleEnabled: this.consoleEnabled,
      traceConsumers: this.traceConsumers,
      supportsRelationships: this.supportsRelationships,
      recording: this.recording,
      oldestVersion: this.oldestVersion,
      canLoadEarlier: this.earlierPage() !== undefined,
      instances: [...this.instances.values()],
      selectedId: this.selectedId,
      unavailable: this.current() ? undefined : this.selected,
      history: this.history,
      log: this.logView,
      churn: this.churn,
    };
  }
}

const baseId = (id: string) => id.replace(/#\d+$/, '');

/** Connect to the agent running in this page (the overlay host). */
export function connectInPage(): DevToolsClient | undefined {
  const hook = (globalThis as Record<symbol, AgentHook | undefined>)[
    AGENT_HOOK
  ];
  if (!hook) return undefined;
  const { client, agent } = createMemoryTransportPair();
  hook.connect(agent);
  return new DevToolsClient(client);
}

export type { ClientTransport } from './transport';
