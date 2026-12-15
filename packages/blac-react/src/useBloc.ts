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
  emptyPathSet,
  pathSetEquals,
  trackRender,
  ProxyCache,
  type Consumer as PathConsumer,
  type PathSet,
} from '@dirtytalk/structural';
import { ON_DISPOSE } from '@blac/core/internal';
import { useProvidedArgs } from './BlocProvider';
import { useRegistry } from './RegistryProvider';
import { buildTrackedProxy } from './buildTrackedProxy';
import { deferRelease } from './deferRelease';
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
 *   recorded path changes.
 * - **Manual select**: pass `options.select` to opt out of auto-tracking.
 *   The hook re-renders only when the returned array's elements change
 *   (per-index `Object.is`).
 *
 * Lifecycle:
 * - The bloc is acquired from the registry on mount and released at the end
 *   of the tick in which the component unmounts, so a consumer mounting in
 *   the same commit takes over the instance instead of getting a new one.
 *   The instance key is derived from `options.args` (own args), then the
 *   surrounding {@link BlocProvider} context args for this bloc, then the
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
  const sharedKey = resolveInstanceKey(
    BlocClass,
    effectiveArgs as ExtractArgs<T>,
  );
  const instanceKey = isIsolatedClass(BlocClass)
    ? `${sharedKey}#${consumer.id}`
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
    consumer.ownedClass === BlocClass &&
    consumer.ownedKey === instanceKey &&
    consumer.ownedRegistry === registry;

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
  const isSelectMode = select !== undefined;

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
    binding.trackedRef.current = tracked.value;
    renderDeps = new RenderDepCapture(
      container,
      rawState,
      tracked.value,
      binding.trackedBloc,
      tracked.paths,
      binding.trackedRef,
      tracked.disarm,
    );
    binding.activeSession.current = renderDeps;
  }

  const plan: RenderPlan = {
    BlocClass,
    instanceKey,
    registry,
    effectiveArgs,
    container,
    binding,
    renderedState: rawState,
    isSelectMode,
    select: select as ((state: any, bloc: any) => unknown[]) | undefined,
    selection,
    renderDeps,
    onMount: options?.onMount,
    onUnmount: options?.onUnmount,
  };

  // Register teardown before claim can invoke a throwing onMount.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(consumer.mount, NO_DEPS);
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    commit(consumer, plan);
  });

  return [state, binding.trackedBloc] as UseBlocReturn<T, ExtractState<T>>;
}

const noop = (): void => {};

// Initial `interest`; never mutated in place.
const NO_PATHS: PathSet = emptyPathSet();
const NO_DEPS: [] = [];

interface PrimaryBinding {
  container: StateContainer;
  proxyCache: ProxyCache | null;
  trackedRef: { current: unknown };
  activeSession: { current: RenderDepCapture | null };
  trackedBloc: StateContainer;
}

interface RenderPlan {
  BlocClass: StateContainerConstructor;
  instanceKey: string;
  registry: StateContainerRegistry;
  effectiveArgs: unknown;
  container: StateContainer;
  binding: PrimaryBinding;
  renderedState: unknown;
  isSelectMode: boolean;
  select: ((state: any, bloc: any) => unknown[]) | undefined;
  selection: unknown[] | null;
  renderDeps: RenderDepCapture | null;
  onMount: ((bloc: any) => void) | undefined;
  onUnmount: ((bloc: any) => void) | undefined;
}

/**
 * Committed state and stable callbacks for one `useBloc` call.
 * Render attempts never mutate committed subscription or ownership fields here.
 */
interface Consumer {
  id: string;
  primaryRefId: string;
  bindings: PrimaryBinding | WeakMap<StateContainer, PrimaryBinding> | null;
  committedRegistry: StateContainerRegistry | null;
  committedBinding: PrimaryBinding | null;
  committedIsSelectMode: boolean;
  committedSelect: ((state: any, bloc: any) => unknown[]) | undefined;
  committedSelection: unknown[] | null;
  subscribe: (onStoreChange: () => void) => () => void;
  version: number;
  /** `noop` until uSES subscribes. */
  notify: () => void;
  unlisten: () => void;
  bump: () => void;
  getSnapshot: () => number;
  onChange: () => void;
  onDisposed: () => void;
  offDispose: (() => void) | null;
  mount: () => () => void;
  /** The committed `paths`, or `ALL_PATHS` in select mode. */
  interest: PathSet;
  /** `null` until the first commit and after unmount. */
  subscription: PathConsumer | null;
  subscribedTo: StateContainer | null;
  deps: DepSession | null;
  // The instance the consumer holds a ref on, claimed at commit so acquire
  // and release pair exactly.
  ownedClass: StateContainerConstructor | null;
  ownedKey: string;
  ownedRegistry: StateContainerRegistry | null;
  ownedBloc: StateContainer | null;
  ownedOnUnmount: ((bloc: any) => void) | undefined;
}

function createConsumer(): Consumer {
  const id = `useBloc-${nextConsumerId++}`;
  const consumer: Consumer = {
    id,
    primaryRefId: `useBloc@${id}`,
    bindings: null,
    committedRegistry: null,
    committedBinding: null,
    committedIsSelectMode: false,
    committedSelect: undefined,
    committedSelection: null,
    subscribe: (onStoreChange) => {
      consumer.notify = onStoreChange;
      return consumer.unlisten;
    },
    version: 0,
    notify: noop,
    unlisten: () => {
      consumer.notify = noop;
    },
    bump: () => {
      consumer.version++;
      consumer.notify();
    },
    getSnapshot: () => consumer.version,
    onChange: () => onChange(consumer),
    onDisposed: () => {
      // Nothing to rebind to once the whole registry is gone.
      if (consumer.committedRegistry?.destroyed) return;
      consumer.bump();
    },
    offDispose: null,
    mount: () => teardown,
    interest: NO_PATHS,
    subscription: null,
    subscribedTo: null,
    deps: null,
    ownedClass: null,
    ownedKey: '',
    ownedRegistry: null,
    ownedBloc: null,
    ownedOnUnmount: undefined,
  };
  const teardown = (): void => {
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
  };
  return consumer;
}

function finishTracking(
  binding: PrimaryBinding | null,
  capture = binding?.activeSession.current,
): void {
  if (!binding || !capture) return;
  capture.finishRender();
  if (binding.activeSession.current === capture) {
    binding.activeSession.current = null;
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

  const trackedRef = { current: null as unknown };
  const activeSession = { current: null as RenderDepCapture | null };
  let depProxies: WeakMap<StateContainer, DepProxyEntry> | undefined;
  let depWrappers: WeakMap<object, unknown> | undefined;

  const getDepProxy = (dep: StateContainer): DepProxyEntry => {
    depProxies ??= new WeakMap();
    const cached = depProxies.get(dep);
    if (cached !== undefined) return cached;
    const entryRef = { current: null as unknown };
    const entry: DepProxyEntry = {
      trackedRef: entryRef,
      proxy: buildTrackedProxy(dep, entryRef, onDepHandle),
    };
    depProxies.set(dep, entry);
    return entry;
  };

  // Dep proxies get `onDepHandle` too, so nested `.track()` calls (A→B→C)
  // record into the active render session.
  const onDepHandle = (handle: object): unknown => {
    depWrappers ??= new WeakMap();
    const cached = depWrappers.get(handle);
    if (cached !== undefined) return cached;
    const wrapper = makeDepWrapper(
      handle as DepHandleLike,
      registry,
      (consumer.deps ??= new DepSession(consumer.id, consumer.bump)),
      activeSession,
      getDepProxy,
    );
    depWrappers.set(handle, wrapper);
    return wrapper;
  };

  const binding: PrimaryBinding = {
    container,
    proxyCache: null,
    trackedRef,
    activeSession,
    trackedBloc: buildTrackedProxy(container, trackedRef, onDepHandle),
  };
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

/** Subscribe to the bound container. @returns true if it was not already. */
function attach(
  consumer: Consumer,
  container: StateContainer,
  interest: PathSet,
): boolean {
  if (consumer.subscribedTo === container) return false;
  detach(consumer);
  const subscription = container.consume(consumer.onChange);
  subscription.setPaths(interest);
  consumer.interest = interest;
  consumer.subscription = subscription;
  consumer.subscribedTo = container;
  consumer.offDispose = container[ON_DISPOSE](consumer.onDisposed);
  return true;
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

function onChange(consumer: Consumer): void {
  if (consumer.committedIsSelectMode) {
    const select = consumer.committedSelect;
    const container = consumer.subscribedTo;
    if (select && container !== null) {
      const next = select(container.state, container);
      const prev = consumer.committedSelection;
      if (prev !== null && shallowArrayEqual(prev, next)) return;
      consumer.committedSelection = next;
    }
  }
  consumer.bump();
}

function claim(consumer: Consumer, plan: RenderPlan): StateContainer {
  const { BlocClass, instanceKey, registry } = plan;
  // The instance too: after an outside dispose the same key holds a new one.
  if (
    consumer.ownedBloc === plan.container &&
    consumer.ownedClass === BlocClass &&
    consumer.ownedKey === instanceKey &&
    consumer.ownedRegistry === registry
  ) {
    consumer.ownedOnUnmount = plan.onUnmount;
    return plan.container;
  }
  release(consumer);
  const live = registry.acquire(BlocClass, instanceKey, {
    canCreate: true,
    countRef: true,
    refId: consumer.primaryRefId,
    args: plan.effectiveArgs as ExtractArgs<StateContainerConstructor>,
  });
  consumer.ownedClass = BlocClass;
  consumer.ownedKey = instanceKey;
  consumer.ownedRegistry = registry;
  consumer.ownedBloc = live;
  consumer.ownedOnUnmount = plan.onUnmount;
  plan.onMount?.(live);
  return live;
}

function release(consumer: Consumer): void {
  const { ownedClass, ownedKey, ownedRegistry, ownedBloc, ownedOnUnmount } =
    consumer;
  if (ownedClass === null || ownedRegistry === null || ownedBloc === null) {
    return;
  }
  consumer.ownedClass = null;
  consumer.ownedKey = '';
  consumer.ownedRegistry = null;
  consumer.ownedBloc = null;
  consumer.ownedOnUnmount = undefined;
  // Before release, so the bloc is still alive in the callback; always defer
  // release even if `onUnmount` throws.
  try {
    ownedOnUnmount?.(ownedBloc);
  } finally {
    deferRelease(
      ownedRegistry,
      ownedClass,
      ownedKey,
      consumer.primaryRefId,
      ownedBloc,
    );
  }
}

function commit(consumer: Consumer, plan: RenderPlan): void {
  finishTracking(plan.binding, plan.renderDeps ?? undefined);

  const live = claim(consumer, plan);

  consumer.committedRegistry = plan.registry;
  consumer.committedBinding = plan.binding;
  consumer.committedIsSelectMode = plan.isSelectMode;
  consumer.committedSelect = plan.select;
  consumer.committedSelection = plan.selection;

  // Never apply paths or activate dependencies captured from a stale instance.
  if (live !== plan.container || live.$blac.disposed) {
    detach(consumer);
    consumer.deps?.clear();
    consumer.onDisposed();
    return;
  }

  if (plan.isSelectMode) {
    const attached = attach(consumer, live, ALL_PATHS);
    if (!attached && consumer.interest !== ALL_PATHS) {
      setInterest(consumer, ALL_PATHS);
    }
    // Drop any obsolete auto-tracked dep subscriptions and read-memory caches.
    consumer.deps?.clear();
    plan.binding.proxyCache = null;

    if (live.state !== plan.renderedState) {
      onChange(consumer);
    }
    return;
  }

  const renderDeps = plan.renderDeps;
  if (renderDeps === null) return;

  const primaryPaths = renderDeps.settle();
  const attached = attach(consumer, live, primaryPaths);
  let needsRetry = live.state !== plan.renderedState;

  if (consumer.deps === null) {
    if (!attached && !pathSetEquals(consumer.interest, primaryPaths)) {
      setInterest(consumer, primaryPaths);
    }
    if (needsRetry) consumer.bump();
    return;
  }

  if (!attached && consumer.deps.isUnchanged(renderDeps)) {
    if (consumer.deps.hasStaleSnapshots(renderDeps)) {
      needsRetry = true;
    }
    if (needsRetry) consumer.bump();
    return;
  }

  if (!attached) {
    setInterest(consumer, primaryPaths);
  }
  if (consumer.deps.reconcile(plan.registry, renderDeps)) {
    needsRetry = true;
  }
  if (needsRetry) {
    consumer.bump();
  }
}

const setInterest = (consumer: Consumer, interest: PathSet): void => {
  consumer.interest = interest;
  consumer.subscription?.setPaths(interest);
};

const shallowArrayEqual = (a: unknown[], b: unknown[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
};
