---
title: Persistence Plugin
description: Automatically saves state to IndexedDB and restores it when instances are created, driven by the registry lifecycle and the hydration API.
---

The persistence plugin automatically saves state to IndexedDB and restores it when instances are created. It is a [plugin](/docs/plugins/overview) like any other — installed once at startup — but with one extra step: you tell it _which_ classes to persist by calling `.persist()`. Everything else (saving on change, hydrating on create, status tracking) happens through the registry lifecycle, driving the same [hydration API](/docs/core/system-events#hydrationchanged) that any plugin can use.

## Installation

```bash
pnpm add @blac/plugin-persist
```

## Quick setup

```ts
import { createIndexedDbPersistPlugin } from '@blac/plugin-persist';
import { getPluginManager } from '@blac/core/plugins';

const persist = createIndexedDbPersistPlugin();
persist.persist(UserSettingsCubit);
getPluginManager().install(persist);
```

That's it. `UserSettingsCubit` state is now saved to IndexedDB on every change and restored when the instance is created.

## Plugin options

```ts
createIndexedDbPersistPlugin({
  databaseName: 'my-app', // default: 'blac-persist'
  storeName: 'app-state', // default: 'blac-state'
  pluginName: 'my-persist', // default: 'indexeddb-persist'
  adapter: customAdapter, // custom storage adapter
});
```

## Registering containers

Call `.persist()` for each class you want to persist. The method is chainable.

```ts
persist
  .persist(UserSettingsCubit)
  .persist(CartCubit, { debounceMs: 500 })
  .persist(ThemeCubit);
```

### Registration options

```ts
persist.persist(CartCubit, {
  key: 'cart', // custom storage key (default: ClassName:instanceId)
  debounceMs: 500, // debounce saves (default: 0)
  stateToDb: (state) => state.items, // transform before saving
  dbToState: (payload) => ({ items: payload }), // transform on load
  onHydrated: (state, ctx) => {
    // called after restore
    console.log('Cart restored with', state.items.length, 'items');
  },
  onError: (error, ctx) => {
    // called on save or load error
    console.error('Persist error:', error);
  },
});
```

| Option       | Type                        | Default                | Description                            |
| ------------ | --------------------------- | ---------------------- | -------------------------------------- |
| `key`        | `string \| (ctx) => string` | `ClassName:instanceId` | Storage key                            |
| `debounceMs` | `number`                    | `0`                    | Debounce save operations               |
| `stateToDb`  | `(state, ctx) => TPayload`  | Identity               | Transform state before saving          |
| `dbToState`  | `(payload, ctx) => S`       | Identity               | Transform persisted data back to state |
| `onHydrated` | `(state, ctx) => void`      | —                      | Called after successful hydration      |
| `onError`    | `(error, ctx) => void`      | —                      | Called on error                        |

### Dynamic keys

Use a function for per-instance storage keys:

```ts
persist.persist(EditorCubit, {
  key: (ctx) => `editor:${ctx.instanceId}`,
});
```

## Hydration lifecycle

When a persisted instance is created:

```text
idle → hydrating → hydrated
                 → error (if load fails)
```

After hydration, on state changes:

```text
hydrated → saving → saved
                  → error (if save fails)
```

### Dirty state during hydration

If state changes before hydration completes (e.g., the user interacts with the component immediately), the persisted state is **discarded**. The user's changes take priority — stale data from disk should never clobber something the user just did.

You can detect this via the `changedWhileHydrating` field on the [`hydrationChanged` system event](/docs/core/system-events#hydrationchanged). That event is the other side of this same mechanism: the persistence plugin reads the flag to decide whether to apply the loaded state, and you can observe the same flag to react in your own code.

## Status monitoring

### Per-instance status

```ts
const status = persist.getStatus(myInstance);
// { key, className, instanceId, phase, hydratedFromStorage, savedAt?, error? }
```

Phases: `'idle'` | `'hydrating'` | `'hydrated'` | `'saving'` | `'saved'` | `'error'`

### Subscribe to status changes

```ts
const unsub = persist.subscribe((event) => {
  // event: { instance, status }
  console.log(event.status.phase);
});
```

## Clearing stored data

Clearing a record cancels queued writes for that record. This matters when signing out while a save is waiting to run. Stop producers first, await the clear operation, then check that reopening the account starts from the intended state. Later changes can schedule new writes.

If a stored record is malformed, the persistence plugin finishes hydration with `hydratedFromStorage: false` and leaves the current state intact. Validate application-specific state when migrating schemas.

```ts
await persist.clearRecord('cart'); // clear one record
await persist.clearAll(); // clear everything
```

## `localStorage` / `sessionStorage`

For small state that must be there on first paint (a signed-in user, a theme), use the web storage plugin. It shares the registration API above, but its adapter is synchronous, so hydration finishes inside instance creation and the first render already sees stored state: no flash of default state.

```ts
import { createWebStoragePersistPlugin } from '@blac/plugin-persist';

const persist = createWebStoragePersistPlugin({
  storage: sessionStorage, // default: localStorage
  prefix: 'my-app:', // default: 'blac-persist:'; clearAll() only removes this prefix
});
persist.persist(UserCubit, { debounceMs: 250 });
getPluginManager().install(persist);
```

Writes are debounced per `debounceMs`. Pending writes are flushed on `pagehide`, so a quick tab close does not lose the last change; call `persist.flush()` to do the same on demand (for example before a redirect). Storage errors such as a full quota reach the registration's `onError`.

It replaces the hand-written helper that reads `localStorage` in a constructor and writes on every change:

```ts title="Before — a helper per container"
export function persistCubitState<S>(cubit: Cubit<S>, key: string) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) cubit.emit(JSON.parse(raw));
  } catch {}
  cubit.subscribe((state) => {
    try {
      localStorage.setItem(key, JSON.stringify(state)); // every change, no debounce
    } catch {}
  });
}
```

With the plugin, containers carry no persistence code, writes are debounced and flushed on tab close, and errors are reported. When migrating:

- **Early writes win.** A write that lands before hydration finishes wins over the stored snapshot, so a container that writes in its constructor can hide persisted state. Gate early writes on `$blac.hydration.isHydrated`.
- **Storage keys change.** The plugin uses its own `prefix`. Read the old key once, or accept one reset.

## Custom storage adapter

Implement the `IndexedDbPersistAdapter` interface to use a different storage backend. Methods may return values directly instead of promises; a synchronous `get` hydrates synchronously, as in the web storage plugin:

```ts
import {
  createIndexedDbPersistPlugin,
  type IndexedDbPersistAdapter,
  type PersistedRecord,
} from '@blac/plugin-persist';

// A simple in-memory backend (handy for tests or non-IndexedDB environments).
const store = new Map<string, PersistedRecord>();

const memoryAdapter: IndexedDbPersistAdapter = {
  isAvailable: () => true,
  get: async (key) => store.get(key) ?? null,
  put: async (record) => {
    store.set(record.id, record);
  },
  delete: async (key) => {
    store.delete(key);
  },
  clear: async () => {
    store.clear();
  },
};

const persist = createIndexedDbPersistPlugin({ adapter: memoryAdapter });
```

This is useful for testing or for environments where IndexedDB is not available.

## Waiting for hydration

`$blac.hydration.wait()` is available on every state container, not something this plugin adds — it resolves once hydration settles (or immediately, if the bloc was never set up to hydrate). That makes it safe to call even on blocs you have not registered with `.persist()`. Use it in your Cubit to defer work until restored state is in place:

```ts
class AuthCubit extends Cubit<AuthState> {
  constructor() {
    super({ user: null, token: null });
  }

  async initialize() {
    await this.$blac.hydration.wait();
    if (this.state.token) {
      await this.refreshSession();
    }
  }
}
```

The plugin automatically checks IndexedDB availability on install and disables itself with a warning if unavailable.

## Common mistakes

:::caution[Watch for these]

- **Persisting non-serializable state.** Functions, class instances, `Map`/`Set`, and DOM nodes do not round-trip through IndexedDB. Keep persisted state to plain JSON-compatible data, or use `stateToDb`/`dbToState` to project to and from a serializable shape.
- **Expecting persistence without `.persist()`.** Installing the plugin alone does nothing — a class is only saved and hydrated after you register it. Register before any instance of that class is acquired so hydration runs on first create.
- **Key collisions across instances.** The default key is `ClassName:instanceId`, which keeps multiple instances of the same class separate. If you set a static `key` string, every instance of that class shares one record and overwrites the others. For per-instance persistence, use a [dynamic key](#dynamic-keys) function instead.
  :::

## See also

- [Plugin Overview](/docs/plugins/overview) — the plugin catalog and the install API
- [System Events](/docs/core/system-events#hydrationchanged) — the `hydrationChanged` event behind the dirty-state logic
- [Cubit](/docs/core/cubit#public-properties) — `$blac.hydration.status`, `$blac.hydration.isHydrated`, and `$blac.hydration.wait()` on the container
