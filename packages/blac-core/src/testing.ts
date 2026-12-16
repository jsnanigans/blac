import { assertArgs } from './core/resolveInstanceKey';
import type { Cubit } from './core/Cubit';
import type { StateContainer } from './core/StateContainer';
import { getStateChangeCount } from './core/StateContainer';
import {
  StateContainerRegistry,
  type InstanceEntry,
} from './core/StateContainerRegistry';
import {
  APPLY_DEPS,
  INIT_CONFIG,
  INSERT_INSTANCE,
  ON_DISPOSE,
  REMOVE_DEPS_OWNER,
} from './core/symbols';
import { ensure, getRegistry, setRegistry } from './registry';
import { resolveInstanceKey } from './registry/acquire';
import type {
  ExtractArgs,
  ExtractDeps,
  ExtractState,
  StateContainerConstructor,
  StateContainerInstance,
} from './types/utilities';

/** Synthetic owner id used by test helpers for pre-wired deps. */
const TESTING_DEPS_OWNER = 'testing-deps';
const TESTING_OVERRIDE_OWNER = 'testing-override';

declare const beforeEach: (fn: () => void) => void;
declare const afterEach: (fn: () => void) => void;

export function createTestRegistry(): StateContainerRegistry {
  return new StateContainerRegistry();
}

export function withTestRegistry<T>(
  fn: (registry: StateContainerRegistry) => T,
): T {
  const previous = getRegistry();
  const testRegistry = createTestRegistry();
  setRegistry(testRegistry);
  try {
    const result = fn(testRegistry);
    if (result instanceof Promise) {
      return result.then(
        (value) => {
          setRegistry(previous);
          return value;
        },
        (error) => {
          setRegistry(previous);
          return rethrowAfter(error, () => testRegistry.destroy());
        },
      ) as T;
    }
    setRegistry(previous);
    return result;
  } catch (error) {
    setRegistry(previous);
    return rethrowAfter(error, () => testRegistry.destroy());
  }
}

/** Runs teardown after a failure, keeping the original error over teardown errors. */
function rethrowAfter(error: unknown, teardown: () => void): never {
  try {
    teardown();
  } catch {
    // Leaks are expected after a failure; the original error explains them.
  }
  throw error;
}

type TestContainer = StateContainer<any, any, any>;

const scopeStubs = new WeakMap<StateContainerRegistry, Set<TestContainer>>();

export interface TestScopeOptions {
  /** Temporarily share inactive module-level singletons by identity. */
  keep?: readonly StateContainer<any, any, any>[];
  /** Check ownership after unmount. Set true to include subscriptions and dependents on scoped instances. */
  checkLeaks?: boolean | 'owners';
}

export interface RegistryDiagnostic {
  name: string;
  key: string;
  owners: { id: string; count: number }[];
  subscribers: number;
  dependents: string[];
  override: boolean;
}

function entriesOf(
  registry: StateContainerRegistry,
): InstanceEntry<TestContainer>[] {
  return registry
    .getTypes()
    .flatMap((Type) => Array.from(registry.getInstancesMap(Type).values()));
}

function describeEntry(
  entry: InstanceEntry<TestContainer>,
): RegistryDiagnostic {
  return {
    name: entry.instance.$blac.name,
    key: entry.key,
    owners: Array.from(entry.refs, ([id, count]) => ({ id, count })),
    subscribers: entry.instance.consumerCount,
    dependents: Array.from(entry.dependents ?? [], (owner) => owner.$blac.name),
    override: !!entry.override,
  };
}

/** Does not expose state, args or deps. Keys and owner IDs may include application data. */
export function inspectRegistry(
  registry = getRegistry(),
): RegistryDiagnostic[] {
  return entriesOf(registry).map(describeEntry);
}

function findLeaks(
  registry: StateContainerRegistry,
  stubs: Set<TestContainer>,
  kept: ReadonlyMap<TestContainer, unknown>,
  strict: boolean,
) {
  const entries = entriesOf(registry);
  if (strict && stubs.size) {
    const unregistered = new Set(stubs);
    for (const { instance } of entries) unregistered.delete(instance);
    for (const instance of unregistered) {
      if (!instance.$blac.disposed)
        entries.push({ instance, key: '', refs: new Map() });
    }
  }
  return entries
    .filter(
      (entry) =>
        Array.from(entry.refs.keys()).some(
          (id) => !entry.override || id !== TESTING_OVERRIDE_OWNER,
        ) ||
        (strict &&
          (entry.dependents?.size ||
            (!kept.has(entry.instance) && entry.instance.consumerCount))),
    )
    .map(describeEntry);
}

export interface TestScope {
  registry: StateContainerRegistry;
  dispose(this: void): void;
}

/** Install a fresh global registry. Close nested scopes in reverse order. */
export function startTestScope(options: TestScopeOptions = {}): TestScope {
  const previous = getRegistry();
  const registry = createTestRegistry();
  const kept = new Map<TestContainer, { state: object; subscribers: number }>();
  try {
    for (const instance of options.keep ?? []) {
      if (kept.has(instance)) continue;
      const Type = instance.constructor as StateContainerConstructor;
      // Found by identity: the instance may live under an explicit key.
      const entry = [...previous.getInstancesMap(Type).values()].find(
        (e) => e.instance === instance,
      );
      if (
        !entry ||
        instance.$blac.disposed ||
        instance.$blac.registry !== previous ||
        entry.refs.size ||
        entry.dependents?.size
      ) {
        throw new Error(
          '[blac] keep requires an inactive singleton in the current registry: ' +
            Type.name,
        );
      }
      kept.set(instance, {
        state: instance.state,
        subscribers: instance.consumerCount,
      });
      registry[INSERT_INSTANCE](Type, entry.key, instance, new Map(), true);
    }
  } catch (error) {
    registry.destroy();
    throw error;
  }
  setRegistry(registry);
  const stubs = new Set<TestContainer>();
  scopeStubs.set(registry, stubs);
  let closed = false;
  return {
    registry,
    dispose() {
      if (closed) return;
      if (getRegistry() !== registry)
        throw new Error('[blac] Test scopes must close in reverse order');
      closed = true;
      const leaks = options.checkLeaks
        ? findLeaks(registry, stubs, kept, options.checkLeaks === true)
        : [];
      const errors: unknown[] = [];
      const attempt = (fn: () => void) => {
        try {
          fn();
        } catch (error) {
          errors.push(error);
        }
      };
      scopeStubs.delete(registry);
      for (const stub of stubs) {
        if (!stub.$blac.disposed) attempt(() => stub.dispose());
      }
      stubs.clear();
      attempt(() => registry.destroy());
      setRegistry(previous);
      for (const [instance, initial] of kept) {
        attempt(() => {
          if (instance.$blac.disposed)
            throw new Error(
              '[blac] Kept singleton was disposed: ' + instance.$blac.name,
            );
          if (instance.state !== initial.state)
            (instance as Cubit).emit(initial.state);
          if (
            options.checkLeaks &&
            instance.consumerCount > initial.subscribers
          )
            throw new Error(
              '[blac] Leaked subscriber on ' + instance.$blac.name,
            );
        });
      }
      kept.clear();
      if (leaks.length) {
        const summary = leaks.map(
          (e) =>
            e.name +
            ' (' +
            e.owners.filter(
              ({ id }) => !e.override || id !== TESTING_OVERRIDE_OWNER,
            ).length +
            ' owners, ' +
            e.subscribers +
            ' subscribers, ' +
            e.dependents.length +
            ' dependents)',
        );
        errors.push(
          new Error('[blac] Unreleased test instances: ' + summary.join(', ')),
        );
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1)
        throw new AggregateError(errors, '[blac] Test scope teardown failed');
    },
  };
}

/** Like withTestRegistry, but destroys owned instances on return or rejection. */
export function withTestScope<T>(
  fn: (registry: StateContainerRegistry) => T,
  options?: TestScopeOptions,
): T {
  const scope = startTestScope(options);
  let result: T;
  try {
    result = fn(scope.registry);
    if (result instanceof Promise)
      return result.then(
        (value) => {
          scope.dispose();
          return value;
        },
        (error) => rethrowAfter(error, scope.dispose),
      ) as T;
  } catch (error) {
    rethrowAfter(error, scope.dispose);
  }
  scope.dispose();
  return result;
}

export function blacTestSetup(options?: TestScopeOptions): void {
  let scope: TestScope;
  beforeEach(() => {
    scope = startTestScope(options);
  });
  afterEach(() => scope.dispose());
}

export function registerOverride<T extends StateContainerConstructor>(
  BlocClass: T,
  instance: InstanceType<T>,
  args?: ExtractArgs<T>,
): void {
  const registry = getRegistry();
  assertArgs(BlocClass, args, 'registerOverride');
  const key = resolveInstanceKey(BlocClass, args);
  const source = instance.$blac.registry;
  const borrow = source !== registry;
  if (instance.$blac.disposed || source.destroyed)
    throw new Error('[blac] Cannot register a disposed override.');
  if (
    borrow &&
    entriesOf(source).some(
      (entry) =>
        entry.instance === instance &&
        (entry.refs.size || entry.dependents?.size),
    )
  )
    throw new Error('[blac] External overrides must be inactive.');
  registry[INSERT_INSTANCE](
    BlocClass,
    key,
    instance,
    new Map([[TESTING_OVERRIDE_OWNER, 1]]),
    borrow,
  );
}

export function overrideEnsure<T extends StateContainerConstructor, R>(
  BlocClass: T,
  instance: InstanceType<T>,
  fn: () => R,
  args?: ExtractArgs<T>,
): R {
  return withTestScope(() => {
    registerOverride(BlocClass, instance, args);
    return fn();
  });
}

type MethodKeys<T> = {
  [K in keyof T]: T[K] extends (...args: any[]) => any ? K : never;
}[keyof T];

export interface CubitStubOptions<T extends StateContainerConstructor> {
  state?: ExtractState<T> extends Record<string, any>
    ? Partial<ExtractState<T>>
    : ExtractState<T>;
  methods?: Partial<
    Record<MethodKeys<InstanceType<T>>, (...args: any[]) => any>
  >;
  /** Args passed to init(). */
  args?: ExtractArgs<T> extends void ? never : ExtractArgs<T>;
  /**
   * Deps slice to pre-wire via the core [APPLY_DEPS] path (synthetic owner
   * "testing-deps"), so onDepsChanged fires during tests.
   */
  deps?: Partial<ExtractDeps<T>>;
}

export function createCubitStub<T extends StateContainerConstructor>(
  BlocClass: T,
  options?: CubitStubOptions<T>,
): InstanceType<T> {
  assertArgs(BlocClass, options?.args, 'createCubitStub');
  const instance = new BlocClass() as InstanceType<T>;
  scopeStubs.get(getRegistry())?.add(instance);
  try {
    instance[INIT_CONFIG]({ args: options?.args });

    if (options?.state != null) {
      applyState(instance, options.state);
    }
    if (options?.methods) {
      for (const [key, impl] of Object.entries(options.methods)) {
        if (typeof impl === 'function') {
          (instance as any)[key] = impl;
        }
      }
    }

    // Pre-wire deps via the core merge path so onDepsChanged fires in tests.
    if (options?.deps != null) {
      setStubDeps(instance, options.deps);
    }

    return instance;
  } catch (error) {
    instance.dispose();
    throw error;
  }
}

/**
 * Changes the deps of a stub after creation, firing `onDepsChanged` (e.g. to
 * simulate a component re-rendering with new props). Uses the same owner as
 * `createCubitStub({ deps })`, so it replaces that slice: keys left out are
 * dropped and read back as `undefined`. Pass every key to keep. An identical
 * slice is a no-op.
 */
export function setStubDeps<B extends StateContainerInstance>(
  instance: B,
  deps: Partial<B['deps']>,
): void {
  (instance as any)[APPLY_DEPS](TESTING_DEPS_OWNER, deps);
}

/**
 * Withdraws the deps written by `createCubitStub({ deps })` / `setStubDeps`
 * (e.g. to simulate the consumer unmounting). Those keys read back as
 * `undefined` and `onDepsChanged` fires. No-op if no deps were set.
 */
export function clearStubDeps(instance: StateContainerInstance): void {
  (instance as any)[REMOVE_DEPS_OWNER](TESTING_DEPS_OWNER);
}

export function withBlocState<T extends StateContainerConstructor>(
  BlocClass: T,
  state: ExtractState<T> extends Record<string, any>
    ? Partial<ExtractState<T>>
    : ExtractState<T>,
  args?: ExtractArgs<T>,
): InstanceType<T> {
  const instance = ensure(BlocClass, { args });
  applyState(instance, state);
  return instance;
}

// emit/patch are protected on StateContainer; Cubit only makes them public.
function applyState(instance: object, state: unknown): void {
  const target = instance as Cubit<any>;
  if (
    typeof target.state === 'object' &&
    target.state !== null &&
    typeof state === 'object' &&
    state !== null
  ) {
    if (Array.isArray(state)) target.emit(state);
    else target.patch(state, { merge: 'shallow' });
  } else {
    target.emit(state as any);
  }
}

export function withBlocMethod<T extends StateContainerConstructor>(
  BlocClass: T,
  methodName: keyof InstanceType<T>,
  impl: (...args: any[]) => any,
  args?: ExtractArgs<T>,
): InstanceType<T> {
  const instance = ensure(BlocClass, { args });
  (instance as any)[methodName] = impl;
  return instance;
}

/**
 * Drain pending microtasks so channel-flushed effects (subscribers,
 * `onSystemEvent('stateChanged')` handlers, plugin hooks) run before the
 * next assertion. A subscriber can emit again, so this keeps draining until
 * a round passes with no new state change.
 */
export async function flush(): Promise<void> {
  for (let i = 0; i < MAX_FLUSH_ROUNDS; i++) {
    const before = getStateChangeCount();
    // The second tick lets microtasks queued by the drain itself (registry
    // `stateChanged` delivery) run too.
    await Promise.resolve();
    await Promise.resolve();
    if (getStateChangeCount() === before) return;
  }
  throw new Error(
    `[blac] flush(): state was still changing after ${MAX_FLUSH_ROUNDS} rounds`,
  );
}

const MAX_FLUSH_ROUNDS = 100;

/**
 * Resolves with the first state of `bloc` that satisfies `predicate`: the
 * current state if it already does, otherwise the first matching change.
 * Rejects after `timeout` ms (default 1000).
 */
export function waitForState<B extends StateContainerInstance>(
  bloc: B,
  predicate: (state: B['state']) => boolean,
  { timeout = 1000 }: { timeout?: number } = {},
): Promise<B['state']> {
  return new Promise((resolve, reject) => {
    const disposed = () =>
      new Error('[blac] waitForState(): container disposed');
    if (bloc.$blac.disposed) return reject(disposed());
    if (predicate(bloc.state)) return resolve(bloc.state);
    const settle = () => {
      clearTimeout(timer);
      unsubscribe();
      off();
    };
    const unsubscribe = bloc.subscribe(() => {
      try {
        if (!predicate(bloc.state)) return;
        settle();
        resolve(bloc.state);
      } catch (error) {
        settle();
        reject(error);
      }
    });
    const off = bloc[ON_DISPOSE](() => {
      settle();
      reject(disposed());
    });
    const timer = setTimeout(() => {
      settle();
      reject(new Error(`[blac] waitForState(): timed out after ${timeout}ms`));
    }, timeout);
  });
}
