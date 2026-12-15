import type { StateContainer } from '../core/StateContainer';

/** Extra atomic value types, extensible by module augmentation for field-only classes. */
export interface ReadonlyAtoms {
  builtins: Date | RegExp | Promise<unknown>;
}

/**
 * Recursively mark all properties readonly. The mirror of
 * `DeepPartial` in `@dirtytalk/structural`, and carves out the same
 * built-ins for the same reason.
 *
 * - Arrays and tuples retain their shape with readonly elements.
 * - `Map`/`Set` become their `Readonly` counterparts so their contents are
 *   frozen too, rather than only the binding.
 * - Opaque values and classes with private or protected members retain their
 *   identity. A mapped public shape cannot represent those members.
 * - Primitives and functions pass through unchanged.
 *
 * @typeParam T - The type to deeply freeze
 * @public
 */
export type DeepReadonly<T> = T extends
  | ((...args: any[]) => any)
  | (abstract new (...args: any[]) => any)
  ? T
  : T extends readonly unknown[]
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T extends ReadonlyMap<infer K, infer V>
      ? ReadonlyMap<DeepReadonly<K>, DeepReadonly<V>>
      : T extends ReadonlySet<infer U>
        ? ReadonlySet<DeepReadonly<U>>
        : T extends ReadonlyAtoms[keyof ReadonlyAtoms]
          ? T
          : T extends object
            ? { [K in keyof T]: T[K] } extends T
              ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
              : T
            : T;

/**
 * Extract the state type from a StateContainer, deeply readonly.
 *
 * State is owned by the container: consumers read it and mutate only through
 * `emit`/`patch`, so nested writes are a compile error rather than a silent
 * desync from the change-tracking channel.
 *
 * @typeParam T - The StateContainer type
 */
export type ExtractState<T> =
  T extends StateContainerConstructor<infer S> ? DeepReadonly<S> : never;

export type ExtractStateMutable<T> =
  T extends StateContainerConstructor<infer S> ? S : never;

/**
 * Constructor type for StateContainer classes
 * @typeParam S - State type managed by the container
 */
export type StateContainerConstructor<S extends object = any> =
  new () => StateContainer<S, any, any>;

/**
 * Extract the args type (serializable construction/identity data) from a
 * StateContainer subclass.
 * @typeParam T - The StateContainer constructor type
 */
export type ExtractArgs<T> = T extends new () => StateContainer<
  any,
  infer A,
  any
>
  ? A
  : void;

/**
 * Extract the deps type (injected non-serializable handles) from a
 * StateContainer subclass.
 * @typeParam T - The StateContainer constructor type
 */
export type ExtractDeps<T> = T extends new () => StateContainer<
  any,
  any,
  infer D
>
  ? D
  : Record<string, never>;

/**
 * Narrow a container instance's `state` without erasing the class. A plain
 * intersection keeps private members, `this` types and symbol keys, so the
 * result stays assignable to `StateContainer`; `state` is getter-only at the
 * source, so no `readonly` modifier is needed here.
 * @public
 */
export type WithState<I, S> = I & { state: S };

export type InstanceReadonlyState<
  T extends StateContainerConstructor = StateContainerConstructor,
> = WithState<InstanceType<T>, ExtractState<T>>;

export type InstanceState<
  T extends StateContainerConstructor = StateContainerConstructor,
> = WithState<InstanceType<T>, ExtractStateMutable<T>>;

export type StateContainerInstance<S extends object = any> = WithState<
  StateContainer<S, any, any>,
  Readonly<S>
>;
