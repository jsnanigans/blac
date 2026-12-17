import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import {
  isIsolatedClass,
  resolveInstanceKey,
  type ExtractArgs,
  type ExtractState,
  type InstanceState,
  type StateContainer,
  type StateContainerConstructor,
  type StateContainerRegistry,
} from '@blac/core';
import {
  ALL_PATHS,
  pathSetEquals,
  trackRender,
  ProxyCache,
  type Consumer as PathConsumer,
  type PathSet,
} from '@dirtytalk/structural';
import { assertArgs, ON_DISPOSE } from '@blac/core/internal';
import { useProvidedArgs } from './BlocProvider';
import { useRegistry } from './RegistryProvider';
import { buildTrackedProxy } from './buildTrackedProxy';
import { deferRelease } from './deferRelease';
import { recordCommit, recordNotification } from './devtools';
import {
  DepSession,
  RenderDepCapture,
  makeDepWrapper,
  type DepHandleLike,
  type DepProxyEntry,
} from './depSession';
import type { UseBlocOptions, UseBlocReturn } from './types';

let nextConsumerId = 0;

/**
 * React hook that connects a component to a state container with automatic
 * re-render on state changes.
 *
 * Two tracking modes:
 * - **Auto-tracking** (default): the returned state value is a proxy that
 *   records read paths during render. The component re-renders when any
 *   recorded path changes. Calling a bloc method during render watches
 *   the whole bloc because methods operate on raw state. Passing a method
 *   as an event handler does not subscribe to state.
 * - **Manual select**: pass `options.select` to opt out of auto-tracking.
 *   The hook re-renders only when the returned array's elements change
 *   (per-index `Object.is`).
 *
 * Lifecycle:
 * - The bloc is acquired from the registry on mount and released at the end
 *   of the tick in which the component unmounts, so a consumer mounting in
 *   the same commit takes over the instance instead of getting a new one.
 *   The instance key is derived from `options.args` (own args), then the
 *   surrounding `BlocProvider` context args for this bloc, then the
 *   default key (no args).
 * - If the bloc is disposed from outside while mounted (`clear`,
 *   `clearWhere`, ...), the component re-renders against a new instance.
 * - `options.onMount` fires after the bloc is acquired; `options.onUnmount`
 *   fires *before* the registry releases its ref, so the bloc is still
 *   alive when the callback runs.
 *
 * Per-mount private instance: mark the class `@blac({ isolated: true })`, or
 * pass a unique key arg yourself (e.g. `useId()` in `args`). A per-mount
 * instance does not survive a first render that suspends: React discards that
 * render's hook state, so the retry gets a new instance. Do not `use()` a
 * promise owned by a per-mount bloc in the component that creates it.
 *
 * @typeParam T - The state container constructor type (inferred from BlocClass)
 * @param BlocClass - The state container class to connect to
 * @param options - Configuration options
 * @returns Tuple of `[state, bloc]`
 *
 * @example Basic usage
 * ```ts
 * const [state, bloc] = useBloc(MyBloc);
 * ```
 *
 * @example Manual select
 * ```ts
 * const [state, bloc] = useBloc(MyBloc, {
 *   select: (state) => [state.count],
 * });
 * ```
 *
 * @example Args-based shared instance
 * ```ts
 * const [state, bloc] = useBloc(UserBloc, { args: { userId: 'alice' } });
 * ```
 * @public
 */
export function useBloc<
  T extends StateContainerConstructor = StateContainerConstructor,
>(
  BlocClass: T,
  options?: UseBlocOptions<T>,
): UseBlocReturn<T, ExtractState<T>> {
  const registry = useRegistry();
  const consumerRef = useRef<Consumer | null>(null);
  const consumer = (consumerRef.current ??= createConsumer());

  const ownArgs = (options as { args?: ExtractArgs<T> } | undefined)?.args;
  const providerArgs = useProvidedArgs(BlocClass);
  const effectiveArgs = ownArgs !== undefined ? ownArgs : providerArgs;
  assertArgs(BlocClass, effectiveArgs, 'useBloc');
  const sharedKey = resolveInstanceKey(
    BlocClass,
    effectiveArgs as ExtractArgs<T>,
  );
  const instanceKey =
    isIsolatedClass(BlocClass) &&
    !registry.getInstancesMap(BlocClass).get(sharedKey)?.override
      ? `${sharedKey}#useBloc-${consumer.id}`
      : sharedKey;

  useSyncExternalStore(
    consumer.subscribe,
    consumer.getSnapshot,
    consumer.getSnapshot,
  );

  // Speculative resolution for this render attempt. Committed fields on
  // `consumer` are left untouched until layout commit so suspended or discarded
  // renders never corrupt the live subscription.
  const canReuseOwned =
    consumer.ownedBloc !== null &&
    !consumer.ownedBloc.$blac.disposed &&
    consumer.owned?.BlocClass === BlocClass &&
    consumer.owned.instanceKey === instanceKey &&
    consumer.owned.registry === registry;

  const container = canReuseOwned
    ? (consumer.ownedBloc as StateContainer)
    : (registry.acquire(BlocClass, instanceKey, {
        canCreate: true,
        countRef: false,
        args: effectiveArgs as ExtractArgs<StateContainerConstructor>,
        sweepIfUnowned: true,
      }) as unknown as StateContainer);

  const binding = getOrCreateBinding(consumer, container, registry);

  // If a prior render pass on this same container was discarded before
  // committing (e.g. render-phase retry or cancelled Suspense), finish its
  // tracking before starting the new render pass.
  finishTracking(binding);

  const rawState = container.state as ExtractState<T>;
  const select = options?.select;

  let state: ExtractState<T>;
  let selection: unknown[] | null = null;
  let renderDeps: RenderDepCapture | null = null;

  if (select !== undefined) {
    state = rawState;
    // Recomputed every render into the render-local plan only; committed
    // `committedSelection` updates at commit.
    selection = select(rawState, container as InstanceState<T>);
  } else {
    const tracked = trackRender(
      rawState,
      container.interner,
      (binding.proxyCache ??= new ProxyCache()),
    );
    state = tracked.value as ExtractState<T>;
    binding.current = tracked.value;
    renderDeps = new RenderDepCapture(
      container,
      rawState,
      tracked.value,
      binding.trackedBloc,
      tracked.paths,
      binding,
      tracked.disarm,
    );
    binding.activeSession = renderDeps;
  }

  const plan: RenderPlan = {
    BlocClass,
    instanceKey,
    registry,
    effectiveArgs,
    container,
    binding,
    renderedState: rawState,
    select: select as ((state: any, bloc: any) => unknown[]) | undefined,
    selection,
    paths: ALL_PATHS,
    renderDeps,
    onMount: options?.onMount,
    onUnmount: options?.onUnmount,
  };

  // Register teardown before claim can invoke a throwing onMount.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(consumer.mount, NO_DEPS);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    commit(consumer, plan, options);
  });

  return [state, binding.trackedBloc] as UseBlocReturn<T, ExtractState<T>>;
}

const noop = (): void => {};

const NO_DEPS: [] = [];

class PrimaryBinding {
  current: unknown = null;
  activeSession: RenderDepCapture | null = null;
  proxyCache: ProxyCache | null = null;
  readonly trackedBloc: StateContainer;
  private depProxies?: WeakMap<StateContainer, DepProxyEntry>;
  private depWrappers?: WeakMap<object, DepHandleLike>;

  constructor(
    readonly container: StateContainer,
    private readonly consumer: Consumer,
    private readonly registry: StateContainerRegistry,
  ) {
    this.trackedBloc = buildTrackedProxy(container, this);
  }

  onMethodCall(): void {
    this.activeSession?.watchAll(this.container);
  }

  private depHandler?: (handle: object) => DepHandleLike;

  get onDepHandle(): (handle: object) => DepHandleLike {
    return (this.depHandler ??= this.wrapHandle.bind(this));
  }

  getDepProxy(dep: StateContainer): DepProxyEntry {
    const proxies = (this.depProxies ??= new WeakMap());
    let entry = proxies.get(dep);
    if (!entry) {
      const trackedRef = {
        current: null,
        onDepHandle: this.onDepHandle,
        onMethodCall: () => this.activeSession?.watchAll(dep),
      };
      entry = { trackedRef, proxy: buildTrackedProxy(dep, trackedRef) };
      proxies.set(dep, entry);
    }
    return entry;
  }

  private wrapHandle(handle: object): DepHandleLike {
    const wrappers = (this.depWrappers ??= new WeakMap());
    let wrapper = wrappers.get(handle);
    if (!wrapper) {
      const { consumer } = this;
      wrapper = makeDepWrapper(
        handle as DepHandleLike,
        this.registry,
        (consumer.deps ??= new DepSession(consumer.primaryRefId, () =>
          bump(consumer),
        )),
        this,
      );
      wrappers.set(handle, wrapper);
    }
    return wrapper;
  }
}

interface RenderPlan {
  BlocClass: StateContainerConstructor;
  instanceKey: string;
  registry: StateContainerRegistry;
  effectiveArgs: unknown;
  container: StateContainer;
  binding: PrimaryBinding;
  renderedState: unknown;
  select: ((state: any, bloc: any) => unknown[]) | undefined;
  selection: unknown[] | null;
  paths: PathSet;
  renderDeps: RenderDepCapture | null;
  onMount: ((bloc: any) => void) | undefined;
  onUnmount: ((bloc: any) => void) | undefined;
}

/**
 * Committed state and stable callbacks for one `useBloc` call.
 * Render attempts never mutate committed subscription or ownership fields here.
 */
interface Consumer {
  id: number;
  primaryRefId: string;
  bindings: PrimaryBinding | WeakMap<StateContainer, PrimaryBinding> | null;
  committedRegistry: StateContainerRegistry | null;
  committedBinding: PrimaryBinding | null;
  committedSelect: ((state: any, bloc: any) => unknown[]) | undefined;
  committedSelection: unknown[] | null;
  subscribe: (onStoreChange: () => void) => () => void;
  version: number;
  /** `noop` until uSES subscribes. */
  notify: () => void;
  getSnapshot: () => number;
  onChange: () => void;
  onDisposed: () => void;
  offDispose: (() => void) | null;
  mount: () => () => void;
  /** `null` until the first commit and after unmount. */
  subscription: PathConsumer | null;
  subscribedTo: StateContainer | null;
  deps: DepSession | null;
  // The claimed instance can differ from the one rendered if it was disposed.
  owned: RenderPlan | null;
  ownedBloc: StateContainer | null;
}

function bump(consumer: Consumer): void {
  consumer.version++;
  consumer.notify();
}

function createConsumer(): Consumer {
  const id = nextConsumerId++;
  const consumer: Consumer = {
    id,
    primaryRefId: `useBloc@useBloc-${id}`,
    bindings: null,
    committedRegistry: null,
    committedBinding: null,
    committedSelect: undefined,
    committedSelection: null,
    subscribe: (onStoreChange) => {
      consumer.notify = onStoreChange;
      // Replayed layout effects can bump the snapshot before React resubscribes.
      if (consumer.version !== 0) onStoreChange();
      return () => {
        consumer.notify = noop;
      };
    },
    version: 0,
    notify: noop,
    getSnapshot: () => consumer.version,
    onChange: () => onChange(consumer),
    onDisposed: () => {
      // Nothing to rebind to once the whole registry is gone.
      if (consumer.committedRegistry?.destroyed) return;
      bump(consumer);
    },
    offDispose: null,
    mount: () => () => teardown(consumer),
    subscription: null,
    subscribedTo: null,
    deps: null,
    owned: null,
    ownedBloc: null,
  };
  return consumer;
}

function teardown(consumer: Consumer): void {
  try {
    release(consumer);
  } finally {
    try {
      detach(consumer);
    } finally {
      try {
        consumer.deps?.dispose();
      } finally {
        finishTracking(consumer.committedBinding);
      }
    }
  }
}

function finishTracking(
  binding: PrimaryBinding | null,
  capture = binding?.activeSession,
): void {
  if (!binding || !capture) return;
  capture.finishRender();
  if (binding.activeSession === capture) {
    binding.activeSession = null;
  }
}

function getOrCreateBinding(
  consumer: Consumer,
  container: StateContainer,
  registry: StateContainerRegistry,
): PrimaryBinding {
  // Most hook instances never switch containers.
  const bindings = consumer.bindings;
  if (bindings instanceof WeakMap) {
    const existing = bindings.get(container);
    if (existing !== undefined) return existing;
  } else if (bindings?.container === container) {
    return bindings;
  }

  const binding = new PrimaryBinding(container, consumer, registry);
  if (bindings === null) {
    consumer.bindings = binding;
  } else {
    const cache =
      bindings instanceof WeakMap
        ? bindings
        : new WeakMap([[bindings.container, bindings]]);
    cache.set(container, binding);
    consumer.bindings = cache;
  }
  return binding;
}

/** Update the current subscription or attach to a new container. */
function attach(
  consumer: Consumer,
  container: StateContainer,
  interest: PathSet,
): void {
  const current = consumer.subscription;
  if (current && consumer.subscribedTo === container) {
    if (current.paths !== interest && !pathSetEquals(current.paths, interest)) {
      current.setPaths(interest);
    }
    return;
  }
  detach(consumer);
  const subscription = container.consume(consumer.onChange);
  subscription.setPaths(interest);
  consumer.subscription = subscription;
  consumer.subscribedTo = container;
  consumer.offDispose = container[ON_DISPOSE](consumer.onDisposed);
}

function detach(consumer: Consumer): void {
  const container = consumer.subscribedTo;
  if (container === null) return;
  consumer.subscription?.dispose();
  consumer.subscription = null;
  consumer.offDispose?.();
  consumer.offDispose = null;
  consumer.subscribedTo = null;
}

function onChange(consumer: Consumer, fromStore = true): void {
  const select = consumer.committedSelect;
  const container = consumer.subscribedTo;
  if (select && container !== null) {
    const next = select(container.state, container);
    const prev = consumer.committedSelection;
    if (prev !== null && shallowArrayEqual(prev, next)) {
      if (fromStore) recordNotification(container, consumer.primaryRefId, true);
      return;
    }
    consumer.committedSelection = next;
  }
  if (fromStore && container)
    recordNotification(container, consumer.primaryRefId, false);
  bump(consumer);
}

function claim(consumer: Consumer, plan: RenderPlan): StateContainer {
  const { BlocClass, instanceKey, registry } = plan;
  // The instance too: after an outside dispose the same key holds a new one.
  if (
    consumer.ownedBloc === plan.container &&
    consumer.owned?.BlocClass === BlocClass &&
    consumer.owned.instanceKey === instanceKey &&
    consumer.owned.registry === registry
  ) {
    consumer.owned = plan;
    return plan.container;
  }
  release(consumer);
  const live = registry.acquire(BlocClass, instanceKey, {
    canCreate: true,
    countRef: true,
    refId: consumer.primaryRefId,
    args: plan.effectiveArgs as ExtractArgs<StateContainerConstructor>,
  });
  consumer.owned = plan;
  consumer.ownedBloc = live;
  plan.onMount?.(live);
  return live;
}

function release(consumer: Consumer): void {
  const { owned, ownedBloc } = consumer;
  if (!owned || !ownedBloc) return;
  const { registry, BlocClass, instanceKey, onUnmount } = owned;
  consumer.owned = null;
  consumer.ownedBloc = null;
  // Before release, so the bloc is still alive in the callback; always defer
  // release even if `onUnmount` throws.
  try {
    onUnmount?.(ownedBloc);
  } finally {
    deferRelease(
      registry,
      BlocClass,
      instanceKey,
      consumer.primaryRefId,
      ownedBloc,
    );
  }
}

function commit(
  consumer: Consumer,
  plan: RenderPlan,
  options?: { debugName?: string },
): void {
  const { renderDeps } = plan;
  finishTracking(
    plan.binding,
    plan.select ? plan.binding.activeSession : renderDeps,
  );

  const live = claim(consumer, plan);

  consumer.committedRegistry = plan.registry;
  consumer.committedBinding = plan.binding;
  consumer.committedSelect = plan.select;
  consumer.committedSelection = plan.selection;

  // Never apply paths or activate dependencies captured from a stale instance.
  if (live !== plan.container || live.$blac.disposed) {
    detach(consumer);
    consumer.deps?.clear();
    consumer.onDisposed();
    return;
  }

  if (renderDeps) {
    plan.paths = renderDeps.settle();
    // StrictMode can replay this commit. With no dependencies, paths suffice.
    if (!renderDeps.first) plan.renderDeps = null;
  }
  attach(consumer, live, plan.paths);
  if (consumer.subscription)
    recordCommit(
      live,
      consumer.subscription,
      consumer.primaryRefId,
      plan.select ? 'select' : 'track',
      options,
    );

  if (plan.select) {
    // Drop any obsolete auto-tracked dep subscriptions and read-memory caches.
    consumer.deps?.clear();
    plan.binding.proxyCache = null;

    if (live.state !== plan.renderedState) {
      onChange(consumer, false);
    }
    return;
  }

  const staleDeps =
    renderDeps && consumer.deps?.reconcile(plan.registry, renderDeps, options);
  if (staleDeps || live.state !== plan.renderedState) bump(consumer);
}

const shallowArrayEqual = (a: unknown[], b: unknown[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
};
