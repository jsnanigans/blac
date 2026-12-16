import {
  StructuralContainer,
  type DeepPartial,
  type StructuralContainerOptions,
} from '@dirtytalk/structural';
import { generateSimpleId } from '../utils/idGenerator';
import { IS_DEV } from '../constants';
import { getRegistry } from '../registry/config';
import { assertArgs, resolveInstanceKey } from './resolveInstanceKey';
import type { StateContainerRegistry } from './StateContainerRegistry';
import type {
  ExtractArgs,
  ExtractState,
  StateContainerConstructor,
} from '../types/utilities';
import {
  APPLY_DEPS,
  INIT_CONFIG,
  ON_ACTIVATED,
  ON_DISPOSE,
  REMOVE_DEPS_OWNER,
  SET_ACTIVE,
  SET_REGISTRY,
  WITH_TRACKED_STATE,
} from './symbols';
import { type EqualityFn, getBlacConfig } from '../config';
import { getClassEquality, getBlacName } from '../utils/static-props';
import { moveBindings } from './ownership';
import { BlacMeta, META_BRAND, type BlacHydration } from './meta';

export type PatchOptions = { merge?: 'deep' | 'shallow' };

/**
 * Brand symbol carried (non-enumerable) on every handle returned by
 * `depend()`. Framework adapters (`@blac/react`) use this to detect handles
 * inside a tracked-proxy and swap in a session-bound wrapper.
 *
 * @internal — exported from `@blac/core/internal` for `@blac/react`.
 */
export const DEP_BRAND = Symbol('blac.depHandle');

/**
 * Per-access options for a {@link DepHandle}. `args` resolves the specific dep
 * instance for this call; omit it to fall back to the default args passed to
 * `depend()`. Args resolve at call time so they can derive from current state.
 */
export interface DepAccessOptions<T extends StateContainerConstructor> {
  args?: ExtractArgs<T>;
}

/**
 * Branded handle returned by `StateContainer.depend()`. Two intention-revealing
 * accessors, no callable surface:
 *
 * - `handle.track(options?)` — base impl: returns `[instance.state, instance]`
 *   live with no subscription. The React layer replaces `.track()` per-consumer
 *   so that cross-bloc state changes trigger re-renders of the reading component.
 * - `handle.untracked(options?)` — returns the live dep instance with no
 *   tracking. Use for imperative calls (`.untracked().doThing()`) and one-off
 *   state reads that should not subscribe the reader.
 * - `handle[DEP_BRAND]` — carries `{ Type, defaultArgs }` for framework use.
 */
export interface DepHandle<T extends StateContainerConstructor> {
  track(options?: DepAccessOptions<T>): [ExtractState<T>, InstanceType<T>];
  untracked(options?: DepAccessOptions<T>): InstanceType<T>;
  readonly [DEP_BRAND]: { Type: T; defaultArgs?: ExtractArgs<T> };
}

export interface StateContainerConfig {
  name?: string;
  debug?: boolean;
  instanceId?: string;
  /** Args passed at acquire time; forwarded to init(). */
  args?: unknown;
  /**
   * The registry that created this instance. Lifecycle events, deps and
   * `depend()` route here instead of the module-global, which is what makes a
   * scoped registry isolating.
   * @internal
   */
  registry?: StateContainerRegistry;
}

export type HydrationStatus = 'idle' | 'hydrating' | 'hydrated' | 'error';

export type SystemEvent = 'stateChanged' | 'dispose' | 'hydrationChanged';

export interface SystemEventPayloads<S> {
  stateChanged: { state: S; previousState: S };
  dispose: void;
  hydrationChanged: {
    status: HydrationStatus;
    previousStatus: HydrationStatus;
    error?: Error;
    changedWhileHydrating: boolean;
  };
}

type SystemEventHandler<S, E extends SystemEvent> = (
  payload: SystemEventPayloads<S>[E],
) => void;

// Shared initial values for per-instance records that are replaced, never
// mutated, so no container pays for an empty object it may never fill.
const EMPTY_RECORD: Readonly<Record<string, never>> = Object.freeze({});

let deactivatedReason: DOMException | undefined;

// Counts real state changes across all containers; the `flush()` test helper
// drains until it stops moving.
let stateChangeCount = 0;

/** @internal */
export function getStateChangeCount(): number {
  return stateChangeCount;
}

/**
 * Shallow per-key `Object.is` comparison of two plain records. Keys are
 * considered: a key present in one but not the other (regardless of value)
 * makes the records unequal. Used to detect real deps changes.
 */
function shallowEqualRecord(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    if (!(key in b)) return false;
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * BlaC's lifecycle/identity/dependency layer on top of `StructuralContainer`
 * (which provides `state`, `emit`/`patch`/`update`, `consume` and `subscribe`).
 * StateContainer adds identity/lifecycle/hydration (`$blac: BlacMeta`),
 * cross-bloc deps (`depend()`), per-consumer deps slices, and registry
 * integration. Subscribe via `onSystemEvent(...)` for coarse lifecycle
 * events, `subscribe(cb)` for every state change or `consume(cb)` for
 * path-scoped ones.
 */
export abstract class StateContainer<
  S extends object = any,
  Args = void,
  Deps extends object = Record<string, never>,
> extends StructuralContainer<S> {
  static __excludeFromDevTools = false;

  /** @internal phantom — the args type this bloc is constructed with (see init()) */
  declare readonly __args: Args;
  /** @internal phantom — the injected deps type */
  declare readonly __deps: Deps;

  // Per-consumer deps slices (APPLY_DEPS / REMOVE_DEPS_OWNER). Framework
  // adapters wire these per consumer: `@blac/react/src/useBloc.ts` reads them.

  private _depsByOwner: Map<string, Partial<Deps>> | null = null;
  private _deps: Partial<Deps> = EMPTY_RECORD as Partial<Deps>;

  get deps(): Readonly<Deps> {
    return this._deps as Readonly<Deps>;
  }

  /**
   * @internal Apply one owner's (consumer's) deps slice. Shallow-merges the
   * slice, reconciles keys the owner dropped since its last apply (other
   * owners' keys untouched), dev-warns on cross-owner key collisions, then
   * recomputes the merged view and fires onDepsChanged if it changed.
   *
   * Idempotent: re-applying an identical slice for the same owner is a no-op.
   */
  [APPLY_DEPS](ownerId: string, slice: Partial<Deps>): void {
    if (this._disposed) return;

    const owners = (this._depsByOwner ??= new Map());
    const prevSlice = owners.get(ownerId);

    if (prevSlice && shallowEqualRecord(prevSlice, slice)) {
      return;
    }

    if (IS_DEV) {
      for (const key of Object.keys(slice) as (keyof Deps)[]) {
        for (const [otherOwner, otherSlice] of owners) {
          if (otherOwner === ownerId) continue;
          if (
            key in otherSlice &&
            (otherSlice as Record<keyof Deps, unknown>)[key] !==
              (slice as Record<keyof Deps, unknown>)[key]
          ) {
            console.warn(
              `[${this._name}] multiple owners writing dep \`${String(
                key,
              )}\`; last write wins`,
            );
          }
        }
      }
    }

    owners.set(ownerId, { ...slice });
    this.reconcileDeps();
  }

  /**
   * @internal Withdraw an owner's entire deps slice (consumer unmounted).
   */
  [REMOVE_DEPS_OWNER](ownerId: string): void {
    if (this._disposed) return;
    if (!this._depsByOwner?.delete(ownerId)) return;
    this.reconcileDeps();
  }

  /**
   * @internal Subscribe to this instance's own disposal. Delegates to the
   * per-instance `'dispose'` system event — used by `watch()` in place of
   * filtering the global registry `'disposed'` event.
   */
  [ON_DISPOSE](handler: () => void): () => void {
    return this.onSystemEvent('dispose', handler);
  }

  /**
   * @internal Run `handler` on every activation, and now if already active.
   * Backs `onActivated()`.
   */
  [ON_ACTIVATED](handler: (signal: AbortSignal) => void): () => void {
    if (this._disposed) return () => {};
    (this._activationHandlers ??= new Set()).add(handler);
    if (this._activation === true) this._activation = new AbortController();
    if (this._activation) handler(this._activation.signal);
    return () => {
      this._activationHandlers?.delete(handler);
    };
  }

  /**
   * @internal Drive the 0↔1 ownership transition. Idempotent: repeated calls
   * with the same value are no-ops, so the registry can call it from every
   * acquire/release without tracking edges itself.
   *
   * Returns the transition to publish. Unobserved activations need no signal
   * until an onActivated handler subscribes.
   */
  [SET_ACTIVE](
    active: boolean,
    observeActivation = true,
  ): { kind: 'activated'; signal: AbortSignal } | 'deactivated' | 'none' {
    if (this._disposed) return 'none';
    if (active === (this._activation !== null)) return 'none';
    if (active) {
      if (
        !observeActivation &&
        !this._activationHandlers?.size &&
        this.onActivate === StateContainer.prototype.onActivate
      ) {
        this._activation = true;
        return 'none';
      }
      this._activation = new AbortController();
      const { signal } = this._activation;
      this.onActivate(signal);
      if (this._activationHandlers) {
        const handlers = [...this._activationHandlers];
        for (const handler of handlers) {
          try {
            handler(signal);
          } catch (error) {
            console.error(
              `[${this._name}] Error in onActivated handler:`,
              error,
            );
          }
        }
      }
      return { kind: 'activated', signal };
    }
    this._abortActivation();
    this.onDeactivate();
    return 'deactivated';
  }

  private _abortActivation(): void {
    // A bare `abort()` builds a new AbortError (stack trace included) on every
    // deactivation; one shared reason keeps the same `name` without that cost.
    if (this._activation === true) {
      this._activation = null;
      return;
    }
    this._activation?.abort(
      (deactivatedReason ??= new DOMException(
        'The bloc was deactivated',
        'AbortError',
      )),
    );
    this._activation = null;
  }

  private reconcileDeps(): void {
    const prev = this._deps;
    const next: Partial<Deps> = {};
    if (this._depsByOwner) {
      for (const slice of this._depsByOwner.values()) {
        Object.assign(next, slice);
      }
    }
    for (const key of Object.keys(prev) as (keyof Deps)[]) {
      if (!(key in next)) {
        (next as Record<keyof Deps, unknown>)[key] = undefined;
      }
    }

    if (shallowEqualRecord(prev, next)) return;

    this._deps = next;
    this.onDepsChanged(next as Readonly<Deps>, prev as Readonly<Deps>);
    this._registry.emit(
      'depsChanged',
      this,
      prev as Readonly<Record<string, unknown>>,
      next as Readonly<Record<string, unknown>>,
    );
  }

  protected onDepsChanged(_next: Readonly<Deps>, _prev: Readonly<Deps>): void {}

  private _disposed = false;
  private _lifetime?: AbortController;
  // The hydration state machine; built by the first `$blac.hydration` read.
  private _hydration: BlacHydration<S> | null = null;
  private _args?: Args;
  private _initCalled = false;
  // true means active with no signal requested yet.
  private _activation: AbortController | true | null = null;
  private _activationHandlers: Set<(signal: AbortSignal) => void> | null = null;

  // Dev-only emit-rate circuit breaker state (see configureBlac.maxEmitsPerSecond).
  private _emitWindowStart = 0;
  private _emitCount = 0;
  private _emitRateWarned = false;

  // System-event handlers (stateChanged | dispose | hydrationChanged).
  // Allocated on the first `onSystemEvent` call.
  private _systemEventHandlers: Map<
    SystemEvent,
    Set<SystemEventHandler<S, any>>
  > | null = null;

  // Cross-bloc dependencies recorded by depend(). Map<DepCtor, instanceKey>.
  private _dependencies: Map<StateContainerConstructor, string> | null = null;

  // Pending state-change capture; set by emit(), drained by the channel-bridge
  // callback on flush. Coalesced: multiple emits in one tick collapse to one
  // (prev = the first prev, next = the latest next).
  private _pendingChange: { prev: S; next: S } | null = null;

  // Unsubscribe from the internal bridge that turns channel flushes into
  // 'stateChanged' system events.
  private _bridgeUnsub: (() => void) | null = null;

  // Falls back to the module-global for a bare `new`'d container; a registry
  // that creates the instance overwrites this via `[INIT_CONFIG]`.
  private _registry = getRegistry();

  /** @internal */
  [SET_REGISTRY](registry: StateContainerRegistry): void {
    if (this._registry === registry) return;
    this._registry = registry;
    moveBindings(this, registry);
  }
  private _equalityFn: EqualityFn =
    getClassEquality(this.constructor as StateContainerConstructor) ??
    getBlacConfig().equality;

  // Identity fields. The `$blac` meta getters close over these.
  private _name: string = getBlacName(
    this.constructor as StateContainerConstructor,
  );
  private _debug: boolean = false;
  // Set by `[INIT_CONFIG]`; for an unconfigured container `$blac.id` fills it
  // in on first read. Deliberately a plain field, not a getter — devtools
  // enumerates prototype getters to find user-defined ones, and a
  // `_instanceId` accessor would show up there as bloc state.
  private _instanceId?: string;
  private _createdAt: number = Date.now();

  /**
   * Reserved meta namespace: identity (`name`/`id`/`debug`/`createdAt`),
   * lifecycle (`disposed`/`dependencies`), and the `hydration` sub-surface.
   * Own, frozen, branded data property — `buildTrackedProxy` only intercepts
   * prototype getters of the container, so this own property is proxy-safe.
   * Its members are prototype accessors over the container (non-enumerable).
   */
  readonly $blac: BlacMeta<S> = new BlacMeta<S>(this);

  /**
   * Both set only for the duration of a `[WITH_TRACKED_STATE]` call. TS-private
   * so they stay out of the public surface.
   */
  private _stateOverride: S | undefined;
  private _depHandleHook: ((handle: object) => unknown) | undefined;

  override get state(): S {
    return this._stateOverride ?? super.state;
  }

  /**
   * @internal Run `fn` (with `this` = this instance, so a prototype getter can
   * be passed directly) while `state` reports `tracked` and dep handles read
   * off `this` route through `onDepHandle`. Restored in `finally`, and
   * nestable — getters reading other getters stay in tracked context.
   *
   * The dep hook lives here rather than in the adapter's proxy because getters
   * now run with `this` = the real instance (so ES `#private` works), which
   * means a `this.someDep` read never passes through the proxy's trap.
   */
  [WITH_TRACKED_STATE]<R>(
    tracked: S,
    fn: () => R,
    onDepHandle?: (handle: object) => unknown,
  ): R {
    const prevState = this._stateOverride;
    const prevHook = this._depHandleHook;
    this._stateOverride = tracked;
    this._depHandleHook = onDepHandle;
    try {
      return fn.call(this);
    } finally {
      this._stateOverride = prevState;
      this._depHandleHook = prevHook;
    }
  }

  get args(): Args | undefined {
    return this._args;
  }

  /**
   * Declare a cross-bloc dependency. Returns a branded handle with two
   * accessors — the dep instance is resolved against the registry on each call,
   * which keeps the surface immune to dep-instance churn:
   *
   * - `handle.track(options?)` — reactive read. Returns `[state, instance]`.
   *   Inside a getter reached through the React proxy this subscribes the
   *   reading component to the dep's changes (base impl: live, no subscription).
   * - `handle.untracked(options?)` — returns the live instance with no tracking,
   *   for imperative method calls and one-off reads.
   *
   * `defaultArgs` resolves the dep instance when an accessor is called without
   * its own `args`; per-call `options.args` overrides it and can derive from
   * current state. This does NOT auto-resubscribe outside the React proxy;
   * non-React consumers needing updates should subscribe explicitly.
   */
  protected depend<T extends StateContainerConstructor>(
    Type: T,
    defaultArgs?: ExtractArgs<T>,
  ): DepHandle<T> {
    if (!this._dependencies) {
      this._dependencies = new Map();
    }
    try {
      this._dependencies.set(Type, resolveInstanceKey(Type, defaultArgs));
    } catch {
      // A `static key` that needs args only a per-call access supplies.
    }

    const resolve = (args?: ExtractArgs<T>): InstanceType<T> => {
      const effectiveArgs = args === undefined ? defaultArgs : args;
      assertArgs(Type, effectiveArgs, 'depend');
      const key = resolveInstanceKey(Type, effectiveArgs);
      // Same no-ref semantics as `ensure()`, but records `this` as a
      // dependent edge on the resolved entry so the registry can sweep it
      // on `this`'s disposal (see StateContainerRegistry._releaseDependent).
      // A disposed owner can never release that edge, so it records none.
      if (this._disposed && IS_DEV) {
        console.warn(
          `[blac] ${this._name}: dependency accessed after dispose. Guard ` +
            `with \`if (this.$blac.disposed) return\` after each \`await\`.`,
        );
      }
      return this._registry.acquire(Type, key, {
        canCreate: true,
        countRef: false,
        args: effectiveArgs,
        dependent: this._disposed ? undefined : this,
        sweepIfUnowned: this._disposed,
      }) as InstanceType<T>;
    };

    const handle = {
      track: (
        options?: DepAccessOptions<T>,
      ): [ExtractState<T>, InstanceType<T>] => {
        // While a consumer is rendering, `.track()` must go through its
        // session-bound wrapper so the read subscribes that consumer. The
        // wrapper is only reachable via the hook, since `this.<dep>` is read
        // straight off the real instance.
        const wrapped = this._depHandleHook?.(handle) as
          | DepHandle<T>
          | undefined;
        if (wrapped !== undefined && wrapped !== handle) {
          return wrapped.track(options);
        }
        const instance = resolve(options?.args);
        return [instance.state as ExtractState<T>, instance];
      },
      untracked: (options?: DepAccessOptions<T>): InstanceType<T> =>
        resolve(options?.args),
    } as DepHandle<T>;

    Object.defineProperty(handle, DEP_BRAND, {
      value: { Type, defaultArgs },
      enumerable: false,
      writable: false,
      configurable: false,
    });

    return handle;
  }

  constructor(initialState: S, options?: StructuralContainerOptions) {
    super(initialState, options);
  }

  /**
   * Called once after construction with the args passed at acquire time, before the first
   * state snapshot is read by any consumer. Override to seed args-derived state (via
   * this.emit(...)) or kick off loads.
   */
  protected init(_args: Args): void {}

  /**
   * Called when this instance goes from unowned to owned (first ref or first
   * `depend()` dependent). Override to start work that should only run while
   * something is actually using the instance — fetches, timers, listeners.
   *
   * `signal` aborts on the matching `onDeactivate` and on dispose, so
   * async work started here can be cancelled without extra bookkeeping.
   *
   * Runs before the first `useBlocDeps` slice is applied, so `this.deps` is
   * empty on first activation — use `onDepsChanged` for deps-driven work.
   */
  protected onActivate(_signal: AbortSignal): void {}

  /**
   * Called when this instance goes from owned back to unowned while surviving
   * in the registry (i.e. `keepAlive`). A disposed instance does NOT get this
   * callback — `dispose()` is the teardown path for that case.
   */
  protected onDeactivate(): void {}

  /**
   * @internal Framework-only configuration entry point (registry + testing
   * helpers). Writes the `_`-private identity fields directly, emits the
   * registry `created` event, and runs `init()` once. See `INIT_CONFIG`.
   */
  [INIT_CONFIG](config: StateContainerConfig): void {
    this._args = config.args as Args;
    const className = getBlacName(
      this.constructor as StateContainerConstructor,
    );
    this._name = config.name || className;
    this._debug = config.debug ?? false;
    this._instanceId = generateSimpleId(className, config.instanceId);
    // Must precede init(): init() may `depend()` or emit, and both have to
    // resolve against the owning registry.
    if (config.registry) this[SET_REGISTRY](config.registry);
    // `created` must fire after init(): firing it first lets a plugin start
    // hydration that init()'s own seeding emit then cancels, silently
    // discarding persisted state.
    if (!this._initCalled) {
      this._initCalled = true;
      this.init(this._args);
    }
    this._registry.emit('created', this);

    // Clobber guard: a subclass class-field `$blac = ...` initializes after
    // `super()` and would overwrite the base's own meta property. Dev-only.
    if (IS_DEV) {
      if (!(this.$blac as unknown as Record<symbol, unknown>)?.[META_BRAND]) {
        console.warn(
          `[blac] ${this.constructor.name} appears to declare its own \`$blac\` ` +
            `member, which shadows the reserved meta namespace. \`$blac\` is ` +
            `reserved by StateContainer — remove the subclass field.`,
        );
      }
    }
  }

  dispose(): void {
    if (this._disposed) return;

    if (this._debug) {
      console.log(`[${this._name}] Disposing...`);
    }

    // Reconcile to an empty deps view so a final onDepsChanged(next, prev)
    // fires with all keys absent (undefined). After this, APPLY_DEPS /
    // REMOVE_DEPS_OWNER are guarded by _disposed.
    if (this._depsByOwner) {
      this._depsByOwner.clear();
      this.reconcileDeps();
    }

    this._disposed = true;
    this._lifetime?.abort();

    if (this._hydration?.status === 'hydrating') {
      this._hydration.fail(
        new Error(`Hydration cancelled because ${this._name} was disposed`),
      );
    }

    this.emitSystemEvent('dispose', undefined as void);

    // Tear down the channel bridge so we don't leak a subscription.
    this._bridgeUnsub?.();
    this._bridgeUnsub = null;

    // Dispose is the teardown path for an active instance: the signal aborts
    // but `onDeactivate` does NOT fire, so a container has exactly one teardown
    // callback per lifecycle rather than two.
    this._abortActivation();

    this._systemEventHandlers = null;
    this._activationHandlers = null;
    this._pendingChange = null;

    this._registry.emit('disposed', this);

    // Tear down the channel itself (cancels any scheduled flush).
    super.dispose();

    if (this._debug) {
      console.log(`[${this._name}] Disposed successfully`);
    }
  }

  // `emit` layers the disposed guard, equality short-circuit, emit-rate
  // breaker, hydration flag tracking, and pending-change capture for the
  // 'stateChanged' system event on top of `super.emit`, which still owns the
  // actual change detection.

  protected override emit(next: S): void {
    this.applyState(next, 'default');
  }

  /**
   * Deep-merges by default. `{ merge: 'shallow' }` replaces each given
   * top-level key instead, for writes that must drop nested keys (reset a
   * record to `{}`, remove an entry).
   */
  protected override patch(
    partial: DeepPartial<S>,
    options?: { merge?: 'deep' },
  ): void;
  protected override patch(
    partial: Partial<S>,
    options: { merge: 'shallow' },
  ): void;
  protected override patch(
    partial: DeepPartial<S> | Partial<S>,
    options?: PatchOptions,
  ): void {
    if (this._disposed) {
      this._warnDisposedMutation('patch');
      return;
    }
    if (options?.merge === 'shallow') {
      this.shallowPatch(partial as Partial<S>);
      return;
    }
    super.patch(partial as DeepPartial<S>);
  }

  private shallowPatch(partial: Partial<S>): void {
    const prev = super.state;
    if (Array.isArray(prev)) {
      throw new TypeError(
        `[blac] ${this._name}: patch(..., { merge: 'shallow' }) needs object state, got an array. Use emit().`,
      );
    }
    const keys = Object.keys(partial) as Array<keyof S>;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!Object.is(partial[key], prev[key])) {
        this.emit({ ...prev, ...partial });
        return;
      }
    }
  }

  private applyState(next: S, source: 'default' | 'hydration'): void {
    if (this._disposed) {
      this._warnDisposedMutation('emit');
      return;
    }

    const prev = super.state;
    if (prev === next) return;
    if (this._equalityFn(prev, next)) return;

    this._recordChange(prev, next, source);
    super.emit(next);
  }

  /** Bookkeeping shared by every real state change (`emit`, `patch`, hydration). */
  private _recordChange(
    prev: S,
    next: S,
    source: 'default' | 'hydration',
  ): void {
    stateChangeCount++;
    if (IS_DEV && !this._emitRateWarned) {
      this._checkEmitRate();
    }

    if (source !== 'hydration') this._hydration?.noteChange();

    // Coalesce: keep the first prev seen this tick, take the latest next.
    // Only tracked when the bridge is attached; nothing reads it otherwise.
    if (this._bridgeUnsub !== null) {
      if (this._pendingChange) {
        this._pendingChange.next = next;
      } else {
        this._pendingChange = { prev, next };
      }
    }
  }

  /**
   * Called by the channel-bridge subscriber on each flush. Drains the
   * pending change (if any) into the 'stateChanged' system event.
   * No pending change == flush from a no-op patch == skip.
   */
  private _drainPending(): void {
    const pending = this._pendingChange;
    if (!pending) return;
    this._pendingChange = null;
    // Emits that cancelled out within the tick (A → B → A) are not a change.
    if (pending.prev === pending.next) return;
    this.emitSystemEvent('stateChanged', {
      state: pending.next,
      previousState: pending.prev,
    });
  }

  private _warnDisposedMutation(op: 'emit' | 'patch'): void {
    if (IS_DEV) {
      console.warn(
        `[blac] ${this._name}: ${op}() after dispose ignored. This usually ` +
          `means an async method resolved after the last consumer unmounted. ` +
          `Guard with \`if (this.$blac.disposed) return\` after each \`await\`, ` +
          `or abort the work from \`onSystemEvent('dispose', ...)\`.`,
      );
    }
  }

  /** @internal Called by `BlacHydration.apply`. */
  private _applyHydratedState(next: S): void {
    this.applyState(next, 'hydration');
  }

  /** @internal Called by `BlacHydration` on every status transition. */
  private _notifyHydration(
    status: HydrationStatus,
    previousStatus: HydrationStatus,
    error: Error | undefined,
    changedWhileHydrating: boolean,
  ): void {
    this.emitSystemEvent('hydrationChanged', {
      status,
      previousStatus,
      error,
      changedWhileHydrating,
    });
    this._registry.emit('hydrationChanged', this, status, previousStatus);
  }

  protected onSystemEvent<E extends SystemEvent>(
    event: E,
    handler: SystemEventHandler<S, E>,
  ): () => void {
    if (this._disposed) return () => {};
    const all = (this._systemEventHandlers ??= new Map());
    let handlers = all.get(event);
    if (!handlers) {
      handlers = new Set();
      all.set(event, handlers);
    }
    handlers.add(handler as SystemEventHandler<S, any>);

    // The channel bridge only exists to feed 'stateChanged'. Subscribe on the
    // first such handler so instances nobody observes stay off the channel.
    if (event === 'stateChanged' && this._bridgeUnsub === null) {
      this._bridgeUnsub = this.subscribe(() => this._drainPending());
    }

    return () => {
      handlers?.delete(handler as SystemEventHandler<S, any>);
      if (event === 'stateChanged' && handlers?.size === 0) {
        this._bridgeUnsub?.();
        this._bridgeUnsub = null;
        this._pendingChange = null;
      }
    };
  }

  private emitSystemEvent<E extends SystemEvent>(
    event: E,
    payload: SystemEventPayloads<S>[E],
  ): void {
    const handlers = this._systemEventHandlers?.get(event);
    if (!handlers) return;

    // Stop at the current size so a handler added mid-dispatch is not called
    // for this event.
    let remaining = handlers.size;
    for (const handler of handlers) {
      if (remaining-- === 0) break;
      try {
        handler(payload);
      } catch (error) {
        console.error(`[${this._name}] Error in system event handler:`, error);
      }
    }
  }

  /**
   * Dev-only soft circuit breaker. Counts real state changes in a rolling 1s
   * window and warns once if the rate exceeds `maxEmitsPerSecond` — the
   * signature of a runaway loop (RAF/animation or emit-on-every-commit) pushing
   * high-frequency data through state, which freezes subscribers/plugins.
   */
  private _checkEmitRate(): void {
    const limit = getBlacConfig().maxEmitsPerSecond;
    if (!(limit > 0) || !Number.isFinite(limit)) return;

    const now = Date.now();
    if (now - this._emitWindowStart >= 1000) {
      this._emitWindowStart = now;
      this._emitCount = 1;
      return;
    }

    this._emitCount++;
    if (this._emitCount > limit) {
      this._emitRateWarned = true;
      console.warn(
        `[${this._name}] emitted more than ${limit} state changes in under a second. ` +
          `This is usually a runaway loop pushing high-frequency data through state ` +
          `(e.g. \`emit\`/\`patch\` inside a requestAnimationFrame loop, or an effect ` +
          `that emits on every render). It can freeze the app by saturating ` +
          `subscribers and plugins (logging/devtools). Keep high-frequency work ` +
          `imperative and emit only coarse/throttled state, or raise ` +
          `\`configureBlac({ maxEmitsPerSecond })\`. (This warning fires once.)`,
      );
    }
  }
}
