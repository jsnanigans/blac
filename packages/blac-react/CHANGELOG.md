# @blac/react

## 2.2.1

### Patch Changes

- 9fd9e34: Refresh `useBloc` when React restores a hidden `Activity` tree after the bloc or a tracked dependency changed while subscriptions were disconnected.
- a447caa: Reduce the memory retained by `useBloc` in automatic tracking and select mode. Hooks reuse subscription and ownership data, create dependency callbacks on demand and release render captures when there are no dependencies to replay.
- Updated dependencies [acdfaf0]
- Updated dependencies [8f1d2e7]
  - @blac/core@2.3.1

## 2.2.0

### Minor Changes

- 1e5138a: Honor required arguments in `useBloc` and install dependencies after React commits the render. Test helpers release registries on unmount and support overrides for isolated consumers.
- bf0fea1: Bundle ESM and CommonJS declarations for NodeNext consumers.

### Patch Changes

- Updated dependencies [6575d9a]
  - @blac/core@2.3.0

## 2.1.6

### Patch Changes

- Upgrade to `@dirtytalk/structural` 0.3.0. Memoized children keep their subscriptions when a parent renders again.
- a3f4e5d: Reduce memory used by mounted React consumers. Allocate dependency tracking caches and multi-instance bindings only when needed.
- bcdb922: Keep `useBloc` subscriptions live during suspended renders, track keyed dependencies independently, and release registry references when lifecycle callbacks throw.
- Track state reads inside bloc methods called during render, including methods on tracked dependencies. Passing a method as an event handler keeps subscriptions narrow.
- Requires `@blac/core` 2.2.0 or later within 2.x.

## 2.1.5

### Patch Changes

- cadb405: Fix stale renders and leaked instances at the edges of the consumer lifecycle.

  `@blac/react`
  - A state change raised between a component's commit and React's passive effects is no longer lost.
  - A component whose bloc is disposed from outside (`clear`, `clearAll`, `clearWhere`, `forceDispose`) re-renders against a new instance instead of staying on the disposed one.
  - `useBloc` releases its ref at the end of the tick in which the component unmounts. A consumer mounting in the same commit keeps the instance and its state, and StrictMode no longer creates the instance twice. Tests that assert disposal right after `unmount()` need `await flush()` first.

  `@blac/core`
  - `depend()` edges are released for an owner the registry did not create, and for one whose `init()` throws.
  - `depend(Type)` no longer throws at construction when `Type` has a `static key` and no default args.
  - An instance recreated under the same key by a `disposed` listener is no longer dropped from the registry.
  - The dev args-mismatch warning fires once per instance and no longer throws for non-plain args.
  - `release()` without a `refId` drops an auto-generated ref before a named one.
  - `borrow()` is a plain lookup and no longer cancels a pending sweep.
  - The per-instance `stateChanged` event is skipped when emits cancel out within a tick.
  - New: `registry.destroy()` for a registry that is going away, used by `blacTestSetup()`; `watch(..., { registry })`.

- 7c082ca: Move to `@dirtytalk/structural` 0.2.
  - core: breaking: the `channel` getter and `subscribe(interest, cb)` are gone. Use `bloc.subscribe(cb)` for every change, or `bloc.consume(cb)` and `consumer.setPaths(paths)` for path-scoped changes. `registerConsumerPaths`, `unregisterConsumer`, `getConsumerPaths` and `subscribePaths` are removed with them.
  - core: `patch` goes through `emit`, so the configured equality applies to patches and a patched array wakes only the readers of the entries that changed.
  - core: frozen state (immer output) is tracked as precisely as mutable state.
  - core: plugins get `ALL_PATHS` in `onStateChange` when the change touched no watched path; otherwise the changed ids among the watched paths, as before.
  - react: `useBloc` registers one consumer per container instead of a subscription plus a path registration.

- ce501c1: Remove unused registry API and fix `BlocProvider` args comparison.
  - core: removed the registry `stateChanged` lifecycle event (and `hasStateChangedListeners`). Use a plugin's `onStateChange` or `onSystemEvent('stateChanged')`.
  - core: removed `register()` and `registry.register()`; types register on first acquire.
  - core: removed `registry.resolveKey()`; use `resolveInstanceKey(BlocClass, args)`.
  - react: `BlocProvider` compares `args` structurally instead of with `JSON.stringify`, so it no longer throws on cyclic or BigInt args or misses a change inside a `Map`, `Set` or class instance.

- Updated dependencies [cadb405]
- Updated dependencies [7c082ca]
- Updated dependencies [ce501c1]
  - @blac/core@2.1.4

## 2.1.4

### Patch Changes

- 1ead9ee: A getter that calls `.track()` on the same dep more than once now keeps the reads made after the second call, so the component re-renders when they change.
- State containers disposed when getter arguments change are no longer kept alive by the dependency wrapper cache, so they can be garbage collected.
- b4dd7ea: Require `@dirtytalk/structural` 0.1.5, which fixes stale renders from dotted, backslash or NUL keys, values changing kind (object, array, `null`), keys added or removed with an `undefined` value, own-property checks (`Object.hasOwn`), and patches to an array root.
- Updated dependencies [b4dd7ea]
  - @blac/core@2.1.3

## 2.1.3

### Patch Changes

- Patch release.
- Updated dependencies [42c17d8]
  - @blac/core@2.1.2

## 2.1.2

### Patch Changes

- 55c9bd3: Faster tracking and mounting. Tracking proxies no longer register in a global `WeakMap` for `raw()`, a child proxy drops its parent path once per render instead of on every read, and own properties are read without `Reflect.get`. A getter defined on a state object itself now runs against the raw object: its path is still tracked, but the reads inside it are not recorded separately. Path subscriptions, skeleton diffs and `useBloc`'s dependency session allocate less per consumer.
- d29adc5: Reading a key the state doesn't have yet (`item.done` before it is set) now tracks that path, so the component re-renders when the key is added. Previously the read was ignored: a component that also read a sibling field never woke for the new key, and one that read nothing else woke on every change to the parent object.
- 34f744c: Faster tracking and diffing: `trackRender` uses a single handler object per
  proxy (no per-proxy closures or path strings), `emit` and array `patch` stop
  diffing a path at the first shared reference, and `patch` builds no path
  strings. `registerConsumerPaths` stores a snapshot, so a tracking set that
  keeps growing after registration no longer corrupts the skeleton for other
  consumers. `patch` now wakes `ALL_PATHS` subscribers when per-path equality
  calls every patched value equal. `useStructural` disarms its tracker at
  commit, reuses proxies across renders and expands its interest with ancestor
  watches. Exports `expandWithAncestors`, which `@blac/react` now imports
  instead of keeping its own copy.
- 5a0f7ad: Faster updates with many row consumers. `emit` and `patch` diff along the consumer skeleton as a path trie, skipping unchanged subtrees by reference, and the new `subscribePaths(cb)` dispatches a flush by looking up the changed paths instead of checking every subscriber. `useStructural` and `useBloc` use it. One changed item of a 1,000-row list now costs ~10 µs in structural (was ~65 µs for `emit`, ~100 µs for `patch`). Removed `PathInterner.ancestorIds`, which nothing uses any more.
- 5a361e5: Fix missed re-renders:
  - The root tracking proxy is no longer reused across renders, so a
    `useMemo(..., [state])` that skips its reads still tracks.
  - `Object.keys(state)`, `for..in` and `'k' in state` on the root now wake
    when a root key is added.
  - `useStructural` and `useBloc` re-render when state changed between render
    and commit.
  - `useBloc` stops dep tracking at commit, so reads in effects and handlers no
    longer add dep paths.

- Updated dependencies [55c9bd3]
- Updated dependencies [d29adc5]
- Updated dependencies [d46c53b]
- Updated dependencies [7d88540]
- Updated dependencies [34f744c]
- Updated dependencies [b15a2bc]
- Updated dependencies [5a0f7ad]
- Updated dependencies [5a361e5]
  - @dirtytalk/structural@0.1.4

## 2.1.1

### Minor Changes

- 7a43433: Add `useRegistry()`, which returns the registry `useBloc` uses: the nearest
  `RegistryProvider`'s, else the global one. The plain `@blac/core` helpers
  always use the global registry (`getRegistry()`).

### Patch Changes

- cec7c48: `BlocProvider` passes on new `args` when a field that `static key` ignores
  changes; `useProvidedArgs` used to keep returning the old object.
- e31ee51: Move the internal framework symbols (`APPLY_DEPS`, `REMOVE_DEPS_OWNER`,
  `INIT_CONFIG`, `ON_DISPOSE`, `WITH_TRACKED_STATE`, `DEP_BRAND`) from the
  main `@blac/core` entry to `@blac/core/internal`, and replace the registry's
  `insertInstance` method with the internal `INSERT_INSTANCE` symbol. These
  were never public API.
- cec7c48: - The bloc proxy re-binds a method that was reassigned on the instance
  (e.g. by `withBlocMethod`) instead of returning the stale bound copy, and
  setters run against the real instance.
  - `useBloc` keys its instance memo on the resolved instance key, so args
    that map to the same instance no longer rebuild the proxy.
  - The first commit that sees a tracked dep re-renders if the dep's key now
    maps to a different instance.
- 0a76d8b: `renderWithBloc` and `renderWithRegistry` no longer swap the global registry.
  They restored it only in an overridden `unmount()`, which Testing Library's
  automatic `cleanup()` bypasses, so the swap leaked into later tests. Setup now
  runs under a temporary registry and the UI renders inside a
  `RegistryProvider`.
- f0987e4: `useBloc` now moves tracked deps to the new registry when a `RegistryProvider` swaps its registry, and releases them from the old one.
- d479173: Re-subscribe `useBloc` when `RegistryProvider` swaps its registry. The
  component previously stayed subscribed to the instance in the old registry
  and ignored emits on the new one.
- d479173: Compare `select` results against the latest render. The selection was only
  computed on the first render, so a selector depending on props could skip a
  needed re-render after the props changed.
- d479173: Dispose cross-bloc `.track()` deps created by a render that never commits
  (SSR or a discarded render). Previously only the primary bloc was swept, and
  the dep stayed registered forever.
- 596d44e: Keep cross-bloc `.track()` subscriptions alive under `<StrictMode>`.

  StrictMode's simulated unmount released the dep, and the remount skipped the
  reconcile, so a `keepAlive` consumer lost its dep subscription and the dep
  could be disposed while still on screen.

- 86c37df: Sweep instances created during a render after a grace period instead of at the
  end of the microtask.

  A time-sliced render (`startTransition`) can yield between render and commit,
  so the microtask sweep disposed the new instance before the commit claimed it.
  `useBloc` then recreated it: the constructor and `init()` ran twice and the
  component rendered an extra time. The delay is configurable with
  `configureBlac({ unownedSweepDelayMs })` (default `5000`); another render that
  reuses the still-unclaimed instance restarts it.

- Updated dependencies [e31ee51]
- Updated dependencies [5a23fc0]
- Updated dependencies [bef2f5b]
- Updated dependencies [5a23fc0]
- Updated dependencies [d0ede99]
- Updated dependencies [5a23fc0]
- Updated dependencies
- Updated dependencies [5a23fc0]
- Updated dependencies [370c225]
- Updated dependencies [bef2f5b]
- Updated dependencies [5a23fc0]
- Updated dependencies [c46ad21]
- Updated dependencies [5a23fc0]
- Updated dependencies [91cae43]
- Updated dependencies [86c37df]
- Updated dependencies [5a23fc0]
- Updated dependencies [24f0293]
- Updated dependencies [697c0e7]
  - @blac/core@2.1.1
  - @dirtytalk/structural@0.1.3

## 2.0.22

### Patch Changes

- Reduce tracked-consumer overhead in the React bindings and pick up the
  registry-scoping fix from `@blac/core`, so containers created under a
  `RegistryProvider` route their lifecycle through the scoped registry.
- Updated dependencies [1b450b5]
- Updated dependencies
  - @blac/core@2.0.22
  - @dirtytalk/structural@0.1.2

## 2.0.21

### Patch Changes

- 80fea0d: Trim the published surface: one barrel per package, minus the dead and
  duplicated entries.

  **Breaking, shipped as a patch deliberately.** The project is pre-1.0 in
  practice and has no known external consumers, so these land on the `2.0.x`
  line rather than waiting for a `3.0`.

  `@blac/core`:
  - `getPluginManager` and `PluginManager` are no longer exported from the
    barrel. Import them from `@blac/core/plugins` instead. This is what makes the
    plugin system tree-shakeable — it cuts **1.10 kB brotli (9.47 → 8.37 kB,
    11.5%)** from every app that never installs a plugin.
  - The `./debug`, `./watch` and `./types` subpath exports are removed. Every
    symbol they exposed was already exported from the barrel, so they were pure
    duplicates; import from `@blac/core` instead. `./plugins` and `./testing`
    remain — they exist to keep the plugin manager and the test harness out of
    the production entry point.
  - `register()` now guards on constructor identity rather than on the resolved
    bloc name, so two distinct classes that share a `blacName` can both be
    registered. Registering the same class twice still throws.

  `@blac/react`:
  - `configureBlacReact` and `BlacReactConfig` are removed. The config object was
    inert: nothing ever read it, so setting it had no effect. Tree-scoped
    configuration is `RegistryProvider`; per-bloc configuration is the `@blac()`
    decorator.

- dc4e95a: Preserve the class type in `InstanceReadonlyState` / `InstanceState` /
  `StateContainerInstance`, and drop `DepsTarget`.

  The three aliases built their narrowed `state` with `Omit<InstanceType<T>,
'state'> & { state: ... }`. `Omit` maps the class into a plain object type,
  which discards `private` members, so the result was no longer assignable to
  `StateContainer`. That is what forced `@blac/react` to introduce the
  structural `DepsTarget` interface for `useBlocDeps`.

  They now use a plain intersection, `InstanceType<T> & { state: ... }`, which
  keeps the nominal class intact. `state` is getter-only on `StateContainer`,
  so assignment through the narrowed type is already a compile error and no
  `readonly` modifier is needed.

  BREAKING (`@blac/react`): `DepsTarget` is removed from the public surface and
  `useBlocDeps` now takes `StateContainer<any, any, D>`. Callers passing a real
  bloc — including the value `useBloc` returns — are unaffected; only code that
  named `DepsTarget` explicitly, or passed a hand-rolled structural object, must
  change.

  A `WithState<I, S>` helper is exported alongside them; it is the shared
  implementation of the three aliases.

  `LifecycleListener`'s `stateChanged` payloads are typed
  `Readonly<Record<string, unknown>>` instead of `any`, matching the
  `depsChanged` branch.

- Updated dependencies [80fea0d]
- Updated dependencies [6c8f484]
- Updated dependencies [dc4e95a]
- Updated dependencies [7fdcfb1]
  - @blac/core@2.0.21
  - @dirtytalk/structural@0.1.1

## 2.0.20

### Patch Changes

- Sync
- Updated dependencies [14702ce]
- Updated dependencies [2059ba9]
- Updated dependencies [9012194]
- Updated dependencies
- Updated dependencies [d4cf1fa]
- Updated dependencies [9012194]
- Updated dependencies [0f40f5a]
  - @blac/core@2.0.20
  - @dirtytalk/structural@0.0.8

## 2.0.19

### Patch Changes

- Fix bloc ownership pairing in effects to close a mount-gap where an owned instance could be released before a re-render reacquired it. Skip unchanged dependency reconciliation and cache the args key to reduce per-render work.
- Updated dependencies
- Updated dependencies
  - @blac/core@2.0.19
  - @dirtytalk/structural@0.0.7

## 2.0.18

### Patch Changes

- Read bloc identity, lifecycle, and hydration state through the `$blac` meta
  namespace and drop references to the removed legacy `StateContainer` members.
  Internal adaptation to the `@blac/core` changes; no public API changes in these
  packages.
- Fix `useBloc` unmount cleanup to depend on the consumer id so the registry ref
  is always released for the correct consumer, preventing a leaked ref that could
  keep a bloc alive past unmount.
- Updated dependencies [9c473ec]
- Updated dependencies [a98329a]
- Updated dependencies
  - @blac/core@2.0.18
  - @dirtytalk/structural@0.0.6

## 2.0.17

### Patch Changes

- Fix per-index array tracking and out-of-render getter reads. Bloc getters are
  proxied so state reads during render subscribe correctly, array iteration tracks
  per-index access (pinning the array path), and array identity-search no longer
  over-tracks. Resolves stale-closure antipatterns in cross-bloc reads.
- de8c31d: `depend()` now returns a `DepHandle` object with `.track()` / `.untracked()` accessors instead of a callable getter, and resolves dependency `args` at call time.

  **Breaking changes**
  - `this.depend(Type)` no longer returns a callable. Replace `handle()` with `handle.untracked()` for plain (non-reactive) reads and method calls:

    ```ts
    // before
    private getAuth = this.depend(AuthCubit);
    this.getAuth().state.user;
    this.getAuth().login();

    // after
    private auth = this.depend(AuthCubit);
    this.auth.untracked().state.user;
    this.auth.untracked().login();
    ```

  - Reactive cross-bloc reads use `handle.track()`, which returns `[state, depProxy]` and subscribes the reading React consumer (no second `useBloc` needed):

    ```ts
    get summary() {
      const [authState] = this.auth.track();
      return authState.user?.name ?? 'Guest';
    }
    ```

  - Dependency `args` resolve at call time. `depend(Type, defaultArgs?)` keeps `defaultArgs` as the fallback; pass `{ args }` to `.track({ args })` / `.untracked({ args })` to resolve a specific keyed instance per call (the args can derive from current state).

  - The `DEP_BRAND` payload changed from `{ Type, key, args }` to `{ Type, defaultArgs }` (internal; only relevant to framework adapters).

- Updated dependencies
- Updated dependencies [de8c31d]
- Updated dependencies
  - @blac/core@2.0.17
  - @dirtytalk/structural@0.0.5

## 2.0.16

### Patch Changes

- 0a3fa8c: Remove the `instanceId` option and all explicit string-key arguments from the public API. Instance identity is now derived entirely from `args` — via a class's `static key(args)`, the structural hash of `args`, or the `'default'` sentinel.

  **Breaking changes**
  - `useBloc` / `BlocProvider`: the `instanceId` prop/option is removed. Key instances with `args` and a `static key`; for a private per-mount instance, pass a synthetic value such as `args: { _id: useId() }`.
  - Registry functions take an options object instead of positional string keys:
    - `acquire(Bloc, { args?, refId? })`
    - `release(Bloc, { args?, refId?, forceDispose? })`
    - `ensure(Bloc, { args? })`
    - `borrow` / `borrowSafe` / `hasInstance` / `getRefCount` / `getRefIds(Bloc, { args? })`
  - `depend(Type, args?)` and `instance(Bloc, args?)` take `args` instead of a string key.
  - Testing helpers (`withBlocState`, `withBlocMethod`, `registerOverride`, `overrideEnsure`) take a trailing `args?` instead of an `instanceKey?`.

  The `instanceId` instance property, the `instanceId()` branded-type helper, and the internal resolved-key tier (`getRegistry()`) are unchanged. The `@9amhealth/blac-compat` v1 surface is unaffected — it maps `id` to the internal key tier.

- Updated dependencies [0a3fa8c]
- Updated dependencies
  - @blac/core@2.0.16
  - @dirtytalk/structural@0.0.4

## 2.0.15

### Patch Changes

- Add dts
- Updated dependencies
  - @blac/core@2.0.15
  - @dirtytalk/structural@0.0.3

## 2.0.14

### Patch Changes

- replace core
- Updated dependencies
  - @blac/core@2.0.14
  - @dirtytalk/structural@0.0.2

## 2.0.13

### Patch Changes

- prepare compat support for v0 and v1
- Updated dependencies
  - @blac/adapter@2.0.14
  - @blac/core@2.0.13

## 2.0.12

### Patch Changes

- Maintainance
- Updated dependencies
  - @blac/adapter@2.0.13
  - @blac/core@2.0.12

## 2.0.11

### Patch Changes

- Update devtools UI and start consumer registeration
- Updated dependencies
  - @blac/adapter@2.0.12
  - @blac/core@2.0.11

## 2.0.10

### Patch Changes

- fix types for testing helpers
- Updated dependencies
  - @blac/adapter@2.0.11
  - @blac/core@2.0.10

## 2.0.9

### Patch Changes

- vite-plus
- Updated dependencies
  - @blac/adapter@2.0.9
  - @blac/core@2.0.9

## 2.0.8

### Patch Changes

- update devtools
- Updated dependencies
  - @blac/adapter@2.0.8
  - @blac/core@2.0.8

## 2.0.7

### Patch Changes

- Use private and symbols for internals
- Updated dependencies
  - @blac/adapter@2.0.7
  - @blac/core@2.0.7

## 2.0.6

### Patch Changes

- Reconfigure release for compatibility
- Updated dependencies
  - @blac/adapter@2.0.6
  - @blac/core@2.0.6

## 2.0.5

### Patch Changes

- Fix build output
- Updated dependencies
  - @blac/adapter@2.0.5

## 2.0.4

### Patch Changes

- add depend system
- Updated dependencies
  - @blac/adapter@2.0.4

## 2.0.3

### Patch Changes

- streamline api
- Updated dependencies
  - @blac/adapter@2.0.3

## 2.0.1

### Patch Changes

- 2.0.0 release
- Updated dependencies
  - @blac/core@2.0.1

## 2.0.0

BlaC React bindings v2 - complete rewrite with improved hooks and performance.

> **Correction (added later):** the `useSyncExternalStore` claim below was not
> accurate for this release — `useBloc` actually used (and, as of this
> correction, still uses) a `useReducer`-driven update path. A future release
> that rewrites `useBloc` on `useSyncExternalStore` will have its own entry
> here; until then this claim does not hold.

### Highlights

- **useBloc hook**: Integrates state containers with React using `useSyncExternalStore` for concurrent mode compatibility
- **Auto-tracking**: Automatic dependency detection via Proxy - only re-renders when accessed properties change
- **Manual dependencies**: Explicit dependency array support like useEffect
- **Isolated & Shared instances**: Per-component or singleton instances with ref counting
- **React 18 & 19 support**: Full compatibility with React 18 and 19

## 2.0.0-rc.17

Initial release candidate for BlaC React bindings v2 - complete rewrite with improved hooks and performance.
