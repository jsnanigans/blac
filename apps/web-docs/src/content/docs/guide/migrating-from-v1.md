---
title: Migrating from v1
description: Move one flow at a time, keeping instance identity, state replacement and cleanup observable.
---

Start with one screen and its tests. Capture the visible state before a change, after an update to the same record, and after leaving and reopening the screen. Include a late response from the previous record.

## Scan before changing code

```sh
pnpm add -D @blac/migrate
pnpm exec blac-migrate --project tsconfig.json src
pnpm exec blac-migrate --write --project tsconfig.json src
pnpm exec blac-migrate --check --project tsconfig.json src
```

The scanner reports locations. Only `--write` edits files. Review constructor inputs, keys, selectors, nested patches and ownership manually. Run the compiler and tests between batches. The CLI stays out of application bundles.

### Verify nested resets after writing

An aliased base class (`const Base = Parent` followed by `class Child extends Base`) or a computed call (`this[op]` where `op` is `'patch'`) can escape detection. A successful `--check` only means the scanner found no remaining issues it recognizes.

Seed `filters` with `{ status: 'open' }`, run the reset and assert that `filters` is empty. A deep patch with an empty object can leave the old status in place. For a v1 replacement, use `this.patch({ filters: {} }, { merge: 'shallow' })`.

## Separate identity from live inputs

Move `Cubit` imports to `@blac/core` and hooks to `@blac/react`. Replace simple `getBloc` lookups with `ensure`. Use a no-argument constructor, initialize from `args` once, and pass changing callbacks or DOM handles through `useBlocDeps`.

```tsx
import { Cubit } from '@blac/core';
import { BlocProvider, useBloc, useBlocDeps } from '@blac/react';

type Args = { id: string };
type Deps = { onSave: (id: string) => void };

class Editor extends Cubit<{ title: string }, Args, Deps> {
  static requiresArgs = true;
  static key = ({ id }: Args) => id;

  constructor() {
    super({ title: '' });
  }

  save = () => this.deps.onSave?.(this.args.id);
}

function Save({ onSave }: Deps) {
  const [, editor] = useBloc(Editor);
  useBlocDeps(editor, { onSave });
  return <button onClick={editor.save}>Save</button>;
}

function RecordEditor({ id, onSave }: Args & Deps) {
  return (
    <BlocProvider bloc={Editor} args={{ id }}>
      <Save onSave={onSave} />
    </BlocProvider>
  );
}
```

The nearest provider supplies args. An explicit `useBloc(Editor, { args })` wins. `static requiresArgs = true` or `@blac({ requiresArgs: true })` gives an early error if args are absent. It does not validate their shape. A subclass that shares its base's key function must declare `static key = Base.key` itself. Without a custom key, the registry derives one from the full args.

`static isolated = true` gives each hook mount a separate instance. Imperative lookups still resolve by class and key. `ensure` creates no active owner. Pair imperative `acquire` calls with `release` using the same args and ref ID.

## Check state replacement and rendering

- `emit(next)` replaces the state. The default equality check is shallow per field. Replace changed objects instead of mutating them in place.
- `patch({ profile }, { merge: 'shallow' })` replaces a complete field, preserving the v1 behavior. Use this when a missing nested value must disappear. `patch({ profile: { name } })` merges a nested delta by default.
- Begin with automatic tracking. `select: s => [s.profile.id]` misses a name change for the same ID. Select the full value or every field the view needs.
- Reads of `state` see changes immediately. Notifications coalesce in a microtask. Use `flush()` or `waitForState` in [tests](/docs/testing/core/).
- `DeepReadonly` preserves tuple shape and classes with private or protected members. For an opaque field-only type, augment `ReadonlyAtoms` in `@blac/core` with a property whose type is the value class. Matching is structural, so use a distinct shape.

## Give work an owner

Use `onActivate(signal)` for work tied to active consumers, such as a view's keyboard shortcuts. Use `this.$blac.signal` for listeners that must survive deactivation and stop on disposal. A keep-alive instance can activate many times.

A default [`watch`](/docs/core/watch/) owns the watched instance until you stop it. Pass `{ create: false }` to observe an existing instance passively. A resolved [dependency](/docs/core/bloc-communication/) can also keep an instance active with zero direct references.

Define each cross-container event once. A signal delivers synchronously in subscription order, has no replay and belongs to a registry. A failing listener is logged and the remaining listeners still run.

```ts
import { defineSignal } from '@blac/core';

export const signedOut = defineSignal<{ account: string }>('signed-out');

// Inside a cubit constructor, after super()
signedOut.on(this, ({ account }) => this.dropCache(account));

// Inside the sender
signedOut.emit({ account }, this.$blac.registry);
```

For external subscribers, `signedOut.subscribe(handler, { registry, signal })` returns an unsubscribe function. An explicit registry keeps provider-scoped events separate from global ones.

For background work, see [async resources and tasks](/docs/guide/async-resources/). A cancelled request can still complete on the server. Guard the local result and verify the actual write count.

## Isolate tests

Use `blacTestSetup()` or `withTestScope`. If a module exports an already registered singleton, keep it by identity in the new scope. Unmount views, drain pending work, and close the scope before resetting storage. See the [core](/docs/testing/core/) and [React](/docs/testing/react/) testing helpers.
