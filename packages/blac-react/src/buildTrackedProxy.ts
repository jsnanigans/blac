import { DEP_BRAND, WITH_TRACKED_STATE } from '@blac/core/internal';
import { raw } from '@dirtytalk/structural';

interface TrackedRef {
  readonly current: unknown;
  readonly onDepHandle?: (handle: object) => unknown;
  onMethodCall?(): void;
}

interface TrackedStateTarget {
  state: unknown;
  [WITH_TRACKED_STATE]<R>(
    tracked: unknown,
    fn: () => R,
    onDepHandle?: (handle: object) => unknown,
  ): R;
}

function supportsTrackedState(value: object): value is TrackedStateTarget {
  return (
    typeof (value as TrackedStateTarget)[WITH_TRACKED_STATE] === 'function'
  );
}

type Getter = (this: object) => unknown;
type Method = (...args: unknown[]) => unknown;

// Prototype getters per class prototype. The chain is static, so walking it
// once per class (not once per mounted component) keeps the get trap O(1).
const gettersByProto = new WeakMap<object, Map<string | symbol, Getter>>();

function collectGetters(proto: object): Map<string | symbol, Getter> {
  const cached = gettersByProto.get(proto);
  if (cached !== undefined) return cached;
  const getters = new Map<string | symbol, Getter>();
  let p: object | null = proto;
  while (p !== null && p !== Object.prototype) {
    for (const key of Reflect.ownKeys(p)) {
      const desc = Object.getOwnPropertyDescriptor(p, key);
      // A descriptor getter, always `.call`ed with an explicit receiver.
      // oxlint-disable-next-line typescript/unbound-method
      if (desc?.get && !getters.has(key)) getters.set(key, desc.get);
    }
    p = Object.getPrototypeOf(p);
  }
  gettersByProto.set(proto, getters);
  return getters;
}

// Methods on the prototype, so a mount allocates the handler and the proxy
// only, not a set of closures.
class BlocHandler implements ProxyHandler<object> {
  // Bound methods are cached so `bloc.method` keeps a stable identity across
  // reads — an unstable one would defeat memoisation in consumers. Keyed by
  // the underlying function too, so a reassigned method is re-bound.
  private boundMethods:
    | Map<string | symbol, { fn: Method; bound: Method }>
    | undefined = undefined;

  constructor(
    private readonly getters: Map<string | symbol, Getter>,
    private readonly tracksState: boolean,
    private readonly trackedStateRef: TrackedRef,
  ) {}

  get(target: object, key: string | symbol): unknown {
    const getter = this.getters.get(key);
    if (getter !== undefined) {
      const tracked = this.trackedStateRef.current;
      // `[WITH_TRACKED_STATE]` invokes the getter with `this` = the real
      // instance, so no per-read thunk is needed. Guard against stale snapshots
      // from abandoned or suspended renders shadowing live container state.
      return this.wrapDepHandle(
        tracked == null ||
          !this.tracksState ||
          !Object.is(raw(tracked), raw((target as TrackedStateTarget).state))
          ? getter.call(target)
          : (target as TrackedStateTarget)[WITH_TRACKED_STATE](
              tracked,
              getter,
              this.trackedStateRef.onDepHandle,
            ),
      );
    }

    // Receiver is the real instance, so own fields keep their `#private`
    // brand. Methods are bound to it too, otherwise `bloc.method()` would
    // call with `this` = proxy and fail the same brand check.
    const value = Reflect.get(target, key, target);
    if (typeof value === 'function') {
      const fn = value as Method;
      this.boundMethods ??= new Map();
      let cached = this.boundMethods.get(key);
      if (cached === undefined || cached.fn !== fn) {
        const ref = this.trackedStateRef;
        const bound: Method = ref.onMethodCall
          ? (...args) => {
              ref.onMethodCall?.();
              return fn.apply(target, args);
            }
          : fn.bind(target);
        cached = { fn, bound };
        this.boundMethods.set(key, cached);
      }
      return this.wrapDepHandle(cached.bound);
    }
    return this.wrapDepHandle(value);
  }

  set(target: object, key: string | symbol, value: unknown): boolean {
    return Reflect.set(target, key, value, target);
  }

  private wrapDepHandle(value: unknown): unknown {
    if (
      (typeof value === 'function' || typeof value === 'object') &&
      value !== null &&
      (value as Record<symbol, unknown>)[DEP_BRAND] !== undefined &&
      this.trackedStateRef.onDepHandle !== undefined
    ) {
      return this.trackedStateRef.onDepHandle(value as object);
    }
    return value;
  }
}

/**
 * Build a per-consumer proxy for a bloc instance.
 *
 * Getters run with `this` bound to the real instance, not the proxy, so ES
 * `#private` fields and methods work in user blocs. Path recording is done by
 * `[WITH_TRACKED_STATE]`, which makes the instance's own `state` getter
 * report the render's tracking proxy for the call's duration; nested getter
 * chains stay tracked because the override remains set.
 *
 * A binding keeps the proxy and its method identities stable across renders.
 */
export function buildTrackedProxy<T extends object>(
  instance: T,
  trackedStateRef: TrackedRef,
): T {
  // Both string- and symbol-keyed prototype getters (excluding
  // Object.prototype). Arrow-function class properties are own values, not
  // getters, and pass through unmodified.
  const handler = new BlocHandler(
    collectGetters(Object.getPrototypeOf(instance) as object),
    supportsTrackedState(instance),
    trackedStateRef,
  );
  return new Proxy(instance, handler as ProxyHandler<T>);
}
