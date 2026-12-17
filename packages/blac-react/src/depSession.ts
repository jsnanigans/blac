import type {
  StateContainer,
  StateContainerConstructor,
  StateContainerRegistry,
} from '@blac/core';
import { resolveInstanceKey } from '@blac/core';
import { assertArgs, DEP_BRAND, ON_DISPOSE } from '@blac/core/internal';
import {
  ALL_PATHS,
  pathSetEquals,
  trackRender,
  ProxyCache,
  type Consumer,
  type PathSet,
} from '@dirtytalk/structural';
import { deferRelease } from './deferRelease';
import { recordCommit, dependencyListener } from './devtools';

export interface DepProxyEntry {
  trackedRef: { current: unknown };
  proxy: StateContainer;
}

interface DepBinding {
  activeSession: RenderDepCapture | null;
  getDepProxy(dep: StateContainer): DepProxyEntry;
}

interface DepEntry {
  dep: StateContainer;
  next: DepEntry | null;
  // One live set per `.track()` call, merged at commit: reads keep landing in
  // each call's own set until the render ends.
  parts: PathSet[] | null;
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
  private primaryParts: PathSet[] | null = null;
  private primaryPaths: PathSet;
  first: DepEntry | null = null;
  private entries: Map<StateContainer, DepEntry> | null = null;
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
  }

  trackDep(
    dep: StateContainer,
    Type: StateContainerConstructor,
    key: string,
    args: unknown,
    session: DepSession,
    binding: DepBinding,
  ): [unknown, StateContainer] {
    if (dep === this.primary) {
      if (dep.state === this.primaryRawState) {
        return [this.primaryTrackedValue, this.primaryTrackedBloc];
      }
      // Mid-render mutation of the primary container: track without a cache so
      // the active primary render session is not disarmed.
      const result = trackRender(dep.state, dep.interner);
      (this.primaryParts ??= [this.primaryPaths]).push(result.paths);
      const depProxy = binding.getDepProxy(dep);
      depProxy.trackedRef.current = result.value;
      (this.cleanups ??= []).push({
        disarm: result.disarm,
        trackedRef: depProxy.trackedRef,
        assignedValue: result.value,
      });
      return [result.value, depProxy.proxy];
    }

    const existing = this.find(dep);
    if (existing !== undefined) {
      if (dep.state === existing.renderedState) {
        return [existing.trackedValue, existing.proxy];
      }
      // Mid-render mutation of an already-tracked dep: track without a cache so
      // `existing`'s active session is not disarmed, while keeping the original
      // `renderedState` so commit detects the state change since initial read.
      const result = trackRender(dep.state, dep.interner);
      (existing.parts ??= [existing.paths]).push(result.paths);
      const depProxy = binding.getDepProxy(dep);
      depProxy.trackedRef.current = result.value;
      (this.cleanups ??= []).push({
        disarm: result.disarm,
        trackedRef: depProxy.trackedRef,
        assignedValue: result.value,
      });
      return [result.value, depProxy.proxy];
    }

    const proxyCache = session.getProxyCache(dep);
    const depProxy = binding.getDepProxy(dep);
    const result = trackRender(dep.state, dep.interner, proxyCache);
    depProxy.trackedRef.current = result.value;
    (this.cleanups ??= []).push({
      disarm: result.disarm,
      trackedRef: depProxy.trackedRef,
      assignedValue: result.value,
    });
    const entry: DepEntry = {
      dep,
      next: null,
      parts: null,
      paths: result.paths,
      Type,
      key,
      args,
      renderedState: dep.state,
      trackedValue: result.value,
      proxy: depProxy.proxy,
    };
    if (this.first === null) {
      this.first = entry;
    } else {
      (this.entries ??= new Map()).set(dep, entry);
    }
    return [result.value, depProxy.proxy];
  }

  watchAll(dep: StateContainer): void {
    if (dep === this.primary) {
      this.primaryPaths = ALL_PATHS;
      this.primaryParts = null;
      return;
    }
    const entry = this.find(dep);
    if (entry) {
      entry.paths = ALL_PATHS;
      entry.parts = null;
    }
  }

  find(dep: StateContainer): DepEntry | undefined {
    return this.first?.dep === dep ? this.first : this.entries?.get(dep);
  }

  /**
   * Merge each container's per-call sets once the render's reads are done.
   * Idempotent so StrictMode simulated remounts can commit the same capture.
   */
  settle(): PathSet {
    if (this.primaryParts) this.primaryPaths = mergeParts(this.primaryParts);
    if (this.first?.parts) this.first.paths = mergeParts(this.first.parts);
    if (this.entries !== null && this.first !== null) {
      let tail = this.first;
      for (const entry of this.entries.values()) {
        if (entry.parts) entry.paths = mergeParts(entry.parts);
        tail.next = entry;
        tail = entry;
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
    this.cleanups = null;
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
  constructor(
    private readonly primaryRefId: string,
    private readonly onChange: () => void,
  ) {}

  private get refId(): string {
    return `${this.primaryRefId}:dep`;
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

  /**
   * Reconcile committed dependency subscriptions against `capture`.
   * Returns `true` if any dependency changed state after render (e.g., via
   * `onActivate` or sibling layout effect), was disposed, or rotated.
   * Callers coalesce retries so multiple changed deps trigger at most one bump.
   */
  reconcile(
    registry: StateContainerRegistry,
    capture: RenderDepCapture,
    options?: { debugName?: string },
  ): boolean {
    let needsRetry = false;

    const subs = this.subs;
    if (subs !== null) {
      for (const [dep, sub] of subs) {
        if (!capture.find(dep)) {
          this.drop(dep, sub);
          subs.delete(dep);
        }
      }
    }

    for (let entry = capture.first; entry !== null; entry = entry.next) {
      const dep = entry.dep;
      // StrictMode's simulated unmount can dispose a dep this render captured;
      // re-render so the session resolves the live instance.
      if (dep.$blac.disposed) {
        needsRetry = true;
        continue;
      }
      const existing = subs?.get(dep);
      if (existing) {
        if (!pathSetEquals(existing.consumer.paths, entry.paths)) {
          existing.consumer.setPaths(entry.paths);
        }
        recordCommit(dep, existing.consumer, this.refId, 'dependency', options);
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
        continue;
      }
      if (dep.$blac.disposed) {
        needsRetry = true;
        continue;
      }
      const consumer = dep.consume(
        dependencyListener(dep, refId, this.onChange),
      );
      consumer.setPaths(entry.paths);
      recordCommit(dep, consumer, refId, 'dependency', options);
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

function mergeParts(parts: PathSet[]): PathSet {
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
 * render (`binding.activeSession` is set), `.track()` records the dep's read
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
  binding: DepBinding,
): DepHandleLike {
  const brand = handle[DEP_BRAND];

  const wrapper = {
    untracked: (options?: DepAccessOptionsLike) => handle.untracked(options),
    track: (options?: DepAccessOptionsLike) => {
      const capture = binding.activeSession;
      if (capture === null) {
        return handle.track(options);
      }

      const args =
        options?.args === undefined ? brand.defaultArgs : options.args;
      assertArgs(brand.Type, args, 'depend.track');
      const key = resolveInstanceKey(brand.Type, args);
      const dep = registry.acquire(brand.Type, key, {
        canCreate: true,
        countRef: false,
        args,
        sweepIfUnowned: true,
      }) as unknown as StateContainer;

      return capture.trackDep(dep, brand.Type, key, args, session, binding);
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
