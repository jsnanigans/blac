import type {
  StateContainer,
  StateContainerConstructor,
  StateContainerRegistry,
} from '@blac/core';
import { resolveInstanceKey } from '@blac/core';
import { DEP_BRAND, ON_DISPOSE } from '@blac/core/internal';
import {
  ALL_PATHS,
  emptyPathSet,
  pathSetEquals,
  trackRender,
  ProxyCache,
  type Consumer,
  type PathSet,
} from '@dirtytalk/structural';
import { deferRelease } from './deferRelease';

const NO_PATHS: PathSet = emptyPathSet();

export interface DepProxyEntry {
  trackedRef: { current: unknown };
  proxy: StateContainer;
}

interface DepEntry {
  // One live set per `.track()` call, merged at commit: reads keep landing in
  // each call's own set until the render ends.
  parts: PathSet[];
  paths: PathSet;
  Type: StateContainerConstructor;
  key: string;
  args: unknown;
  renderedState: unknown;
  trackedValue: unknown;
  proxy: StateContainer;
}

interface RenderCleanup {
  disarm: () => void;
  trackedRef: { current: unknown };
  assignedValue: unknown;
}

interface DepSub {
  consumer: Consumer;
  /** A dep disposed from outside re-renders the consumer onto its successor. */
  offDispose: () => void;
  registry: StateContainerRegistry;
  Type: StateContainerConstructor;
  key: string;
}

/**
 * Render-local capture of primary + dependency path reads for a single render
 * attempt. Kept separate from committed `DepSession` state so suspended or
 * abandoned renders cannot corrupt the live committed subscriptions.
 */
export class RenderDepCapture {
  private primaryParts: PathSet[];
  private primaryPaths: PathSet;
  entries: Map<StateContainer, DepEntry> | null = null;
  private cleanups: RenderCleanup[] | null = null;

  constructor(
    readonly primary: StateContainer,
    private readonly primaryRawState: unknown,
    private readonly primaryTrackedValue: unknown,
    private readonly primaryTrackedBloc: StateContainer,
    primaryPaths: PathSet,
    private readonly primaryTrackedRef: { current: unknown },
    private readonly primaryDisarm: () => void,
  ) {
    this.primaryPaths = primaryPaths;
    this.primaryParts = [primaryPaths];
  }

  get settledPrimaryPaths(): PathSet {
    return this.primaryPaths;
  }

  trackDep(
    dep: StateContainer,
    Type: StateContainerConstructor,
    key: string,
    args: unknown,
    session: DepSession,
    getDepProxy: (dep: StateContainer) => DepProxyEntry,
  ): [unknown, StateContainer] {
    if (dep === this.primary) {
      if (dep.state === this.primaryRawState) {
        return [this.primaryTrackedValue, this.primaryTrackedBloc];
      }
      // Mid-render mutation of the primary container: track without a cache so
      // the active primary render session is not disarmed.
      const result = trackRender(dep.state, dep.interner);
      this.primaryParts.push(result.paths);
      const depProxy = getDepProxy(dep);
      depProxy.trackedRef.current = result.value;
      (this.cleanups ??= []).push({
        disarm: result.disarm,
        trackedRef: depProxy.trackedRef,
        assignedValue: result.value,
      });
      return [result.value, depProxy.proxy];
    }

    const entries = (this.entries ??= new Map());
    const existing = entries.get(dep);
    if (existing !== undefined) {
      if (dep.state === existing.renderedState) {
        return [existing.trackedValue, existing.proxy];
      }
      // Mid-render mutation of an already-tracked dep: track without a cache so
      // `existing`'s active session is not disarmed, while keeping the original
      // `renderedState` so commit detects the state change since initial read.
      const result = trackRender(dep.state, dep.interner);
      existing.parts.push(result.paths);
      const depProxy = getDepProxy(dep);
      depProxy.trackedRef.current = result.value;
      (this.cleanups ??= []).push({
        disarm: result.disarm,
        trackedRef: depProxy.trackedRef,
        assignedValue: result.value,
      });
      return [result.value, depProxy.proxy];
    }

    const proxyCache = session.getProxyCache(dep);
    const depProxy = getDepProxy(dep);
    const result = trackRender(dep.state, dep.interner, proxyCache);
    depProxy.trackedRef.current = result.value;
    (this.cleanups ??= []).push({
      disarm: result.disarm,
      trackedRef: depProxy.trackedRef,
      assignedValue: result.value,
    });
    entries.set(dep, {
      parts: [result.paths],
      paths: result.paths,
      Type,
      key,
      args,
      renderedState: dep.state,
      trackedValue: result.value,
      proxy: depProxy.proxy,
    });
    return [result.value, depProxy.proxy];
  }

  /**
   * Merge each container's per-call sets once the render's reads are done.
   * Idempotent so StrictMode simulated remounts can commit the same capture.
   */
  settle(): PathSet {
    this.primaryPaths = mergeParts(this.primaryParts);
    if (this.entries !== null) {
      for (const entry of this.entries.values()) {
        entry.paths = mergeParts(entry.parts);
      }
    }
    return this.primaryPaths;
  }

  /**
   * Stops primary and dep tracked proxies from recording and clears tracked
   * overrides so post-commit reads see live state. Does not clear `entries`
   * or `primaryPaths`, preserving them for StrictMode effect re-invocation.
   */
  finishRender(): void {
    this.primaryDisarm();
    if (this.primaryTrackedRef.current === this.primaryTrackedValue) {
      this.primaryTrackedRef.current = null;
    }
    const cleanups = this.cleanups;
    if (cleanups === null) return;
    for (const item of cleanups) {
      item.disarm();
      if (item.trackedRef.current === item.assignedValue) {
        item.trackedRef.current = null;
      }
    }
    cleanups.length = 0;
  }
}

/**
 * Committed dependency subscriptions and per-(consumer, instance) ProxyCaches
 * owned by one `useBloc` consumer.
 *
 * Render attempts write only into a `RenderDepCapture`; `DepSession` itself is
 * mutated exclusively at commit (`reconcile`, `clear`, `dispose`).
 */
export class DepSession {
  // Most consumers read no deps, so everything dep-related is allocated on the
  // first dep a render records.
  private subs: Map<StateContainer, DepSub> | null = null;
  private proxyCaches: WeakMap<StateContainer, ProxyCache> | null = null;
  private reconciled = false;
  private lastPrimary: StateContainer | null = null;
  private lastPrimaryPaths: PathSet = NO_PATHS;
  private lastEntries: Map<StateContainer, DepEntry> | null = null;

  constructor(
    private readonly consumerId: string,
    private readonly onChange: () => void,
  ) {}

  private get refId(): string {
    return `useBloc@${this.consumerId}:dep`;
  }

  getProxyCache(dep: StateContainer): ProxyCache {
    const proxyCaches = (this.proxyCaches ??= new WeakMap());
    let cache = proxyCaches.get(dep);
    if (cache === undefined) {
      cache = new ProxyCache();
      proxyCaches.set(dep, cache);
    }
    return cache;
  }

  isUnchanged(capture: RenderDepCapture): boolean {
    if (
      !this.reconciled ||
      this.lastPrimary !== capture.primary ||
      !pathSetEquals(this.lastPrimaryPaths, capture.settledPrimaryPaths)
    ) {
      return false;
    }
    const last = this.lastEntries;
    const entries = capture.entries;
    if ((last?.size ?? 0) !== (entries?.size ?? 0)) return false;
    if (last === null || entries === null) return true;
    for (const [container, entry] of entries) {
      const prev = last.get(container);
      if (prev === undefined || !sameEntry(prev, entry)) return false;
    }
    return true;
  }

  hasStaleSnapshots(capture: RenderDepCapture): boolean {
    const entries = capture.entries;
    if (entries === null) return false;
    for (const [dep, entry] of entries) {
      if (dep.$blac.disposed || dep.state !== entry.renderedState) {
        return true;
      }
    }
    return false;
  }

  /**
   * Reconcile committed dependency subscriptions against `capture`.
   * Returns `true` if any dependency changed state after render (e.g., via
   * `onActivate` or sibling layout effect), was disposed, or rotated.
   * Callers coalesce retries so multiple changed deps trigger at most one bump.
   */
  reconcile(
    registry: StateContainerRegistry,
    capture: RenderDepCapture,
  ): boolean {
    const entries = capture.entries;
    let needsRetry = false;
    let skipped = false;

    const subs = this.subs;
    if (subs !== null) {
      for (const [dep, sub] of subs) {
        if (entries?.has(dep) !== true) {
          this.drop(dep, sub);
          subs.delete(dep);
        }
      }
    }

    if (entries !== null) {
      for (const [dep, entry] of entries) {
        // StrictMode's simulated unmount can dispose a dep this render captured;
        // re-render so the session resolves the live instance.
        if (dep.$blac.disposed) {
          needsRetry = true;
          skipped = true;
          continue;
        }
        const existing = subs?.get(dep);
        if (existing) {
          existing.consumer.setPaths(entry.paths);
          if (dep.state !== entry.renderedState) {
            needsRetry = true;
          }
          continue;
        }
        const refId = this.refId;
        const live = registry.acquire(entry.Type, entry.key, {
          canCreate: true,
          countRef: true,
          refId,
          args: entry.args,
        });
        // The key now maps to another instance; re-render against that one.
        if (live !== dep) {
          deferRelease(registry, entry.Type, entry.key, refId, live);
          needsRetry = true;
          skipped = true;
          continue;
        }
        if (dep.$blac.disposed) {
          needsRetry = true;
          skipped = true;
          continue;
        }
        const consumer = dep.consume(this.onChange);
        consumer.setPaths(entry.paths);
        (this.subs ??= new Map()).set(dep, {
          consumer,
          offDispose: dep[ON_DISPOSE](() => {
            if (!registry.destroyed) this.onChange();
          }),
          registry,
          Type: entry.Type,
          key: entry.key,
        });
        // Catch writes that happened during activation or sibling layout before
        // `consume` was attached.
        if (dep.state !== entry.renderedState) {
          needsRetry = true;
        }
      }
    }

    if (skipped) {
      this.reconciled = false;
      this.lastPrimary = null;
      this.lastPrimaryPaths = NO_PATHS;
      this.lastEntries = null;
    } else {
      this.reconciled = true;
      this.lastPrimary = capture.primary;
      this.lastPrimaryPaths = capture.settledPrimaryPaths;
      this.lastEntries =
        entries === null || entries.size === 0 ? null : new Map(entries);
    }

    return needsRetry;
  }

  /**
   * Drop all committed dependency subscriptions and stale caches (e.g., when
   * switching to `select` mode).
   */
  clear(): void {
    const subs = this.subs;
    if (subs !== null) {
      for (const [dep, sub] of subs) this.drop(dep, sub);
      subs.clear();
    }
    this.reconciled = false;
    this.lastPrimary = null;
    this.lastPrimaryPaths = NO_PATHS;
    this.lastEntries = null;
    this.proxyCaches = null;
  }

  dispose(): void {
    this.clear();
  }

  private drop(dep: StateContainer, sub: DepSub): void {
    sub.consumer.dispose();
    sub.offDispose();
    deferRelease(sub.registry, sub.Type, sub.key, this.refId, dep);
  }
}

function sameEntry(a: DepEntry, b: DepEntry): boolean {
  return (
    pathSetEquals(a.paths, b.paths) &&
    a.key === b.key &&
    Object.is(a.args, b.args)
  );
}

function mergeParts(parts: PathSet[]): PathSet {
  if (parts.length === 1) return parts[0];
  const out = new Set<number>();
  for (const part of parts) {
    if (part === ALL_PATHS) return ALL_PATHS;
    for (const id of part) out.add(id);
  }
  return out;
}

interface DepAccessOptionsLike {
  args?: unknown;
}

/** Structural shape of a branded `depend()` handle as seen from React. */
export interface DepHandleLike {
  track(options?: DepAccessOptionsLike): [unknown, StateContainer];
  untracked(options?: DepAccessOptionsLike): StateContainer;
  readonly [DEP_BRAND]: {
    Type: StateContainerConstructor;
    defaultArgs?: unknown;
  };
}

/**
 * Wrap a dep handle read inside a tracked getter. During an active auto-track
 * render (`activeSession.current` is set), `.track()` records the dep's read
 * paths into that render's `RenderDepCapture` and returns a tracked proxy, so
 * the dep's own getters track too.
 *
 * Outside an active render (event handlers, effects, select mode), both
 * `.track()` and `.untracked()` delegate directly to the original core handle
 * so core records dependent ownership and scoped registry lifecycle properly.
 */
export function makeDepWrapper(
  handle: DepHandleLike,
  registry: StateContainerRegistry,
  session: DepSession,
  activeSession: { current: RenderDepCapture | null },
  getDepProxy: (dep: StateContainer) => DepProxyEntry,
): DepHandleLike {
  const brand = handle[DEP_BRAND];

  const wrapper = {
    untracked: (options?: DepAccessOptionsLike) => handle.untracked(options),
    track: (options?: DepAccessOptionsLike) => {
      const capture = activeSession.current;
      if (capture === null) {
        return handle.track(options);
      }

      const args = options?.args ?? brand.defaultArgs;
      const key = resolveInstanceKey(brand.Type, args);
      const dep = registry.acquire(brand.Type, key, {
        canCreate: true,
        countRef: false,
        args,
        sweepIfUnowned: true,
      }) as unknown as StateContainer;

      return capture.trackDep(dep, brand.Type, key, args, session, getDepProxy);
    },
  } as DepHandleLike;

  Object.defineProperty(wrapper, DEP_BRAND, {
    value: brand,
    enumerable: false,
    writable: false,
    configurable: false,
  });

  return wrapper;
}
