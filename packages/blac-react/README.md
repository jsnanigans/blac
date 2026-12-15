# @blac/react

React bindings for BlaC — `useBloc` hook with proxy-based automatic re-render optimization.

**[Documentation](https://blac.42.dog/react/getting-started)** · **[npm](https://www.npmjs.com/package/@blac/react)**

> [!WARNING]
> **BlaC v2 is in pre-release (beta).** While in beta, **breaking API changes may
> ship in patch releases** without a major version bump. Pin an exact version and
> check the changelog before upgrading. Strict semver resumes once v2 is officially
> out of beta.

## Installation

```bash
pnpm add @blac/react @blac/core
```

Requires React 18+.

## Quick Start

```tsx
import { Cubit } from '@blac/core';
import { useBloc } from '@blac/react';

class CounterCubit extends Cubit<{ count: number }> {
  constructor() {
    super({ count: 0 });
  }
  increment = () => this.emit({ count: this.state.count + 1 });
  decrement = () => this.emit({ count: this.state.count - 1 });
}

function Counter() {
  const [state, counter] = useBloc(CounterCubit);
  return (
    <div>
      <p>Count: {state.count}</p>
      <button onClick={counter.increment}>+</button>
      <button onClick={counter.decrement}>-</button>
    </div>
  );
}
```

## Reactivity model

BlaC follows one rule:

> **A component becomes reactive only to the paths it reads during its own render.**

`useBloc` returns a proxy that records which paths you read; the component
re-renders only when one of _those_ paths changes. Reads outside render — effects,
event handlers, `setTimeout`, `await` — record nothing.

### Props are snapshots — `untracked()`

A tracking proxy stays bound to the component that _created_ it. If a parent passes
a proxied value to a child and the child reads from it, that read is attributed to
the **parent** — so the parent over-subscribes and re-renders for paths only the
child uses.

Pass the value through `untracked()` to hand the child a detached snapshot instead:

```tsx
import { useBloc, untracked } from '@blac/react';

function List() {
  const [state] = useBloc(TodoBloc);
  // The parent reads each id (for keys). Rows read `.label` etc. off the
  // snapshot, which is detached — those reads are NOT attributed to List.
  return (
    <ul>
      {state.items.map((item) => (
        <Row key={item.id} item={untracked(item)} />
      ))}
    </ul>
  );
}
```

The trade-off is intentional and React-like: a component that receives an
`untracked()` value is **not** reactive to it — a change triggers nothing, memo or
not. If no component reads a path during its _own_ render, a change to that path
re-renders nothing. To react to data, a component must be a consumer itself (call
its own `useBloc`). Nobody up the tree re-renders for a path unless they read it
themselves.

> Making this automatic — per-component read scoping so `untracked()` isn't needed
> by hand — is a planned compiler/Babel plugin.

## useBloc

```tsx
const [state, bloc, ref] = useBloc(MyBloc, options?);
```

**Returns:** `[state, bloc, ref]`

- `state` — current state snapshot (proxied for auto-tracking)
- `bloc` — bloc instance for calling methods
- `ref` — internal component ref (advanced usage)

### The Three Input Lanes

BlaC blocs receive external data through three distinct channels:

| Lane       | Purpose                                        | Keying                                    | Lifetime                  | Example                                   |
| ---------- | ---------------------------------------------- | ----------------------------------------- | ------------------------- | ----------------------------------------- |
| **`args`** | Typed creation data; derives instance identity | **Yes** (structural hash or `static key`) | Once at `init()`          | `userId`, `endpoint`                      |
| **`deps`** | Non-serializable refs, callbacks, handles      | **Never**                                 | Live, per-consumer merged | `ref`, `onComplete` callback, `emblaApi`  |
| **events** | Values that change over time or are late-bound | N/A                                       | Called from effects       | `cubit.slidesChanged(v)` from `useEffect` |

### `args`: Typed Construction Data

When a bloc declares `Args`, you must pass them at the call site. Args are fed to the bloc's `init(args)` method before the first state snapshot, and they derive the instance identity by default.

```tsx
import { Cubit } from '@blac/core';
import { useBloc } from '@blac/react';

class UserCardCubit extends Cubit<UserCardState, { userId: string }> {
  // Constructor is zero-arg; framework calls init(args) before first snapshot
  protected init(args: { userId: string }) {
    this.userId = args.userId;
  }

  // Side effects (fetch/subscribe/timer) belong in onActivate, not init —
  // see "Activation: onActivate / onDeactivate" below.
  protected onActivate(signal: AbortSignal) {
    void this.loadUser(this.userId);
  }
}

function UserCard({ userId }: { userId: string }) {
  const [state, cubit] = useBloc(UserCardCubit, { args: { userId } });
  return <div>{state.user?.name}</div>;
}
```

**Key properties:**

- **Typed inputs** come from the hook or a matching `BlocProvider`. Use `static requiresArgs = true` to catch a missing value at runtime.
- **Identity** comes from the resolved key. An existing instance keeps its original initialization values.
- **Serialization** requires data such as IDs in `args`. Put callbacks and refs in `deps`.
- **Per-mount instances** use `static isolated = true`.

### `deps`: Non-Serializable Refs and Callbacks

Use `deps` to inject refs, stable callbacks, and long-lived controller handles. Unlike `args`, `deps` are:

- **Never keying** — different refs don't fork the instance
- **Per-consumer merged** — each component contributes its own slice
- **Read lazily** — accessed via `this.deps.x` when needed, may be undefined
- **Live** — can change over time

`deps` is **not** a `useBloc` option. A component contributes its slice by calling `useBlocDeps`:

```tsx
import { useRef } from 'react';
import { useBloc, useBlocDeps } from '@blac/react';

const inputRef = useRef<HTMLInputElement>(null);
const [state, cubit] = useBloc(FileUploadCubit, { args: { endpoint } });

useBlocDeps(cubit, { inputRef });
```

The bloc reads them lazily and guards for absence:

```ts
class FileUploadCubit extends Cubit<
  UploadState,
  { endpoint: string },
  {
    inputRef?: RefObject<HTMLInputElement>;
    onComplete?: () => void;
  }
> {
  async upload() {
    this.deps.inputRef?.current?.click?.();
    // ... perform upload ...
    this.deps.onComplete?.();
  }
}
```

**Multi-consumer merge:** when multiple components provide the same cubit with different `deps`, their keys are shallow-merged:

```tsx
// Component A owns inputRef
useBlocDeps(cubit, { inputRef });

// Component B owns onSubmit
useBlocDeps(cubit, { onSubmit });

// cubit.deps === { inputRef, onSubmit } (merged from both consumers)
```

Each calling component is its own owner; unmounting one withdraws only its own keys — dropped keys reconcile to `undefined` rather than being deleted from the object. No dependency array is needed: `useBlocDeps` applies on every commit and the core shallow-compares, so an unchanged slice is a no-op. Still pass identity-stable values (`useMemo` / `useCallback`), since a new function identity counts as a change.

**Avoid raw callbacks** — the callback staleness gotcha. Prefer:

1. **Don't inject callbacks — invert** (best): expose state and let React call the fresh callback in its own effect.
2. **Stabilize at source** — wrap in `useCallback`.
3. **As an event** — push the callback via a bloc method called from your effect.

### events: Methods Called from Effects

For data that changes over the instance's life (a `slides` array, a `theme` selection), call an ordinary bloc method from an effect — not a provider-owned input. This keeps ownership explicit and eliminates render-time mutation.

```ts
class CarouselCubit extends Cubit<CarouselState> {
  slidesChanged(slides: Slide[]) {
    this.patch({ slides, total: slides.length });
  }
}
```

```tsx
function Carousel({ slides }: { slides: Slide[] }) {
  const [state, cubit] = useBloc(CarouselCubit, { args: { id } });

  // ONE component owns syncing this live value
  useEffect(() => {
    cubit.slidesChanged(slides);
  }, [cubit, slides]);

  return /* ... */;
}
```

**Convention:** _one component owns syncing any given live value._ Two components calling the same event from both their effects on the same shared instance is a design smell (and rare, because keyed `args` usually route multi-consumer cases to distinct instances).

### Tracking Modes

**Auto-tracking (default):** Only re-renders when accessed properties change.

```tsx
const [state] = useBloc(UserBloc);
return <h1>{state.name}</h1>; // only re-renders when name changes
```

**Manual dependencies (select):** Explicit dependency array (disables auto-tracking).

```tsx
const [state] = useBloc(CounterCubit, {
  select: (state) => [state.count],
});
```

### Options

| Option      | Type                         | Description                                                                      |
| ----------- | ---------------------------- | -------------------------------------------------------------------------------- |
| `args`      | `Args` type                  | Optional with typed args, forbidden when `void`                                  |
| `select`    | `(state, bloc) => unknown[]` | Manual dependency selector (renamed from `dependencies`); disables auto-tracking |
| `onMount`   | `(bloc) => void`             | Called when component mounts                                                     |
| `onUnmount` | `(bloc) => void`             | Called when component unmounts                                                   |

> Omit `select` to use automatic tracking. Supply live values with `useBlocDeps(bloc, slice)`.

### Identity and Keying

An explicit `useBloc(Type, { args })` takes precedence over the nearest matching `BlocProvider`. The provider supplies args. It creates no instance of its own.

The concrete class's own `static key(args)` takes precedence over the structural hash of the args. With neither a custom key nor args, BlaC uses `'default'`. A class with `static requiresArgs = true` reports a missing value before calling its key function.

Blocs declare explicit identity via a static class property:

```ts
class DocumentCubit extends Cubit<
  DocState,
  { docId: string; readonly: boolean }
> {
  static key = (args) => args.docId;
  // Identity is docId; readonly config rides along but doesn't fork instances
}
```

### Instance Sharing and Lifecycle

Consumers in the same registry share an instance for the same class and key. To give each hook mount a private instance, set `static isolated = true` on the class. Imperative lookups still resolve by class and key.

### Activation: `onActivate` / `onDeactivate`

Seed synchronous state in `init(args)`. Use `onActivate(signal)` for work that should start with the first owner. Calling `ensure` alone leaves a new instance inactive. When the last owner leaves, the activation signal aborts. A surviving `keepAlive` instance runs `onDeactivate()`. A regular instance goes straight to disposal.

```ts
class UserCardCubit extends Cubit<UserCardState, { userId: string }> {
  protected init(args: { userId: string }) {
    this.userId = args.userId;
  }

  protected onActivate(signal: AbortSignal) {
    fetch(`/api/users/${this.userId}`, { signal })
      .then((r) => r.json())
      .then((user) => this.patch({ user }));
  }
}
```

> **Ordering with `useBlocDeps`** — The slice arrives in a layout effect after the hook claims its instance. Use `onDepsChanged` for work that requires these values. The first render, `init` and initial activation can run before the slice arrives.

### Breaking Changes (v2)

- **`dependencies` option renamed to `select`** — avoids confusion with the `deps` (non-serializable handles) lane.
- **Hook options** no longer include `autoTrack`, `autoInstance`, `instanceId` or `deps`. Use `select` for manual tracking, `static isolated = true` for private mounts and `useBlocDeps` for live values.
- **Zero-arg constructor + `init(args)` lifecycle** — all blocs now use `new Type()` with no constructor args. Blocs that declare `Args` receive them via `init(args)` called by the framework before the first state snapshot.
- **Typed args** can come from the hook or a provider. Set `static requiresArgs = true` on classes that require a value. A class with `void` args rejects an explicit value at compile time.

## Testing

```tsx
import { renderWithBloc } from '@blac/react/testing';
```

See the [testing docs](https://blac.42.dog/testing/react) for details.

## License

MIT
