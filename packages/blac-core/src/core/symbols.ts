/**
 * @internal Apply one owner's (consumer's) deps slice to an instance.
 * Called by framework adapters (e.g. `@blac/react` useBloc) — not public API.
 */
export const APPLY_DEPS = Symbol('blac.applyDeps');

/**
 * @internal Withdraw one owner's entire deps slice (consumer unmounted).
 * Called by framework adapters — not public API.
 */
export const REMOVE_DEPS_OWNER = Symbol('blac.removeDepsOwner');

/**
 * @internal Subscribe to this specific instance's own disposal, bypassing
 * the global registry `'disposed'` event. Called by `watch()` — not public
 * API.
 */
export const ON_DISPOSE = Symbol('blac.onDispose');

/**
 * @internal Register a callback that runs on each activation with that
 * activation's signal. Called by `onActivated()` — not public API.
 */
export const ON_ACTIVATED = Symbol('blac.onActivated');

/**
 * @internal Symbol-keyed configuration entry point on `StateContainer`.
 * Writes the instance's identity fields (`_name`/`_debug`/`_instanceId`),
 * resolves per-class equality, emits the registry `created` event, and runs
 * `init()` once.
 *
 * Framework-only — the registry (`StateContainerRegistry.ensure`) and testing
 * helpers are the sole callers, mirroring the `APPLY_DEPS` precedent.
 */
export const INIT_CONFIG = Symbol('blac.initConfig');

/**
 * @internal Run `fn` with `state` temporarily reporting a render's tracking
 * proxy, so getters record the paths they read. Called by `@blac/react`'s
 * `buildTrackedProxy` — not public API. Getters run with `this` bound to the
 * real instance, so ES `#private` works in user blocs.
 */
export const WITH_TRACKED_STATE = Symbol('blac.withTrackedState');

/**
 * @internal Drive the activation lifecycle from the registry's 0↔1 ownership
 * transition. Owns the per-instance AbortController so `onActivate`'s signal
 * aborts on the matching deactivation and on dispose.
 *
 * Framework-only — `StateContainerRegistry` is the sole caller.
 */
export const SET_ACTIVE = Symbol('blac.setActive');

/**
 * @internal Insert an instance entry directly, bypassing acquire/release.
 * Called by the testing helpers — not public API.
 */
export const INSERT_INSTANCE = Symbol('blac.insertInstance');

/** @internal Transfer a kept singleton into or out of a temporary test registry. */
export const SET_REGISTRY = Symbol('blac.setRegistry');
