---
title: React Testing
description: Render React components with controlled bloc state in an isolated registry — renderWithBloc, renderWithBlocs, withBlocs, and renderWithRegistry, built on the core testing primitives.
---

The React testing utilities build on top of [`@blac/core/testing`](/docs/testing/core) and `@testing-library/react` to provide a simple way to render components with controlled bloc state. They follow the same principle as the core helpers: render the component into a fresh, isolated [registry](/docs/core/instance-management) so each test starts from a known set of bloc instances.

```ts
import {
  renderWithBloc,
  renderWithBlocs,
  renderWithRegistry,
} from '@blac/react/testing';
```

:::tip[Which one do I use?]

- **One bloc to control?** Reach for `renderWithBloc` — it stubs and registers a single bloc in one call.
- **Several blocs to seed?** Use `renderWithBlocs`: one `[BlocClass, options]` entry per bloc.
- **Fine-grained setup?** Use `renderWithRegistry` and configure the registry yourself in a callback.

Both render into their own registry through a `RegistryProvider` and never change the global registry, so they compose freely with `blacTestSetup()`.
:::

:::note[Test globals]
These examples use Vitest and `@testing-library/user-event`. Follow the [testing setup](/docs/testing/overview#installation) for jsdom and cleanup. For `toBeInTheDocument()`, install `@testing-library/jest-dom` and import `@testing-library/jest-dom/vitest` in your setup file.
:::

:::tip
`@testing-library/react` is an optional peer dependency of `@blac/react`. Install it alongside your test runner to use these utilities.
:::

## `renderWithBloc(ui, options)`

```ts
function renderWithBloc<T extends StateContainerConstructor>(
  ui: ReactElement,
  options: {
    bloc: T;
    state?: Partial<ExtractState<T>>;
    methods?: Partial<Record<MethodKeys<InstanceType<T>>, Function>>;
    args?: ExtractArgs<T>;
    deps?: Partial<ExtractDeps<T>>;
  },
): RenderResult & { bloc: InstanceType<T> };
```

Renders a React component with a single bloc pre-configured in an isolated registry. Under the hood it:

1. Creates a fresh test registry
2. Creates a cubit stub with the provided options (`state`, `methods`, `args`, `deps`)
3. Registers it as an override keyed by the resolved `args` value
4. Renders the component via `@testing-library/react`, wrapped in a `RegistryProvider` for that registry

The returned object is the standard `RenderResult` from Testing Library, plus a `bloc` property containing the stub instance.

Aside from `bloc`, the options are exactly the [`createCubitStub`](/docs/testing/core#createcubitstubblocclass-options) options — including `args` (to run `init()`) and `deps` (to fire `onDepsChanged`). See [Inputs](/docs/guide/inputs) for what those lanes mean.

### Basic usage

```tsx
import { it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithBloc } from '@blac/react/testing';

it('displays the count', () => {
  renderWithBloc(<Counter />, {
    bloc: CounterCubit,
    state: { count: 7 },
  });
  expect(screen.getByText('7')).toBeInTheDocument();
});
```

### Interacting with the bloc

The returned `bloc` is the live stub instance. Mutate it to test how your component responds to state changes:

```tsx
import { act } from '@testing-library/react';

it('updates when count changes', () => {
  const { bloc } = renderWithBloc(<Counter />, {
    bloc: CounterCubit,
    state: { count: 0 },
  });

  act(() => bloc.increment());
  expect(screen.getByText('1')).toBeInTheDocument();
});
```

:::tip[`act()` vs `userEvent`]
Wrap **direct bloc mutations** (`bloc.increment()`) in `act()` so React processes the resulting re-render before you assert. For **user-driven interactions** (typing, clicking), prefer `userEvent` — it already wraps its actions in `act()`, so you do not need to add your own. As a rule: reach into the bloc → `act()`; drive the UI → `userEvent`.
:::

### Mocking methods

Pass `methods` to replace specific methods on the stub. This is useful for intercepting side effects like API calls or navigation:

```tsx
import { it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

it('calls save on form submit', async () => {
  const mockSave = vi.fn();
  renderWithBloc(<SettingsForm />, {
    bloc: SettingsCubit,
    state: { theme: 'dark', locale: 'en' },
    methods: { save: mockSave },
  });

  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(mockSave).toHaveBeenCalled();
});
```

### Named instances

If your component keys a bloc by `args` (e.g. `useBloc(EditorCubit, { args: { docId } })`), pass the same `args` so the stub registers under the matching instance key:

```tsx
it('renders the correct editor', () => {
  renderWithBloc(<Editor docId="doc-42" />, {
    bloc: EditorCubit,
    state: { content: 'Hello world' },
    args: { docId: 'doc-42' },
  });
  expect(screen.getByText('Hello world')).toBeInTheDocument();
});
```

:::caution[Match the resolved instance key]
The `args` you pass must resolve to the same key your component's `useBloc` resolves to — `renderWithBloc` runs them through the same `static key`/structural-hash resolution. There is no separate string-key option; identity always flows through `args`. See [Inputs](/docs/guide/inputs) for how identity is resolved.
:::

### `args`- and `deps`-based blocs

When a component renders a bloc that takes `args` or `deps`, you can pre-build the stub with those lanes so the component sees fully-initialized state. Pass `args` (runs `init()`) and `deps` (fires `onDepsChanged`) right alongside `state`:

```tsx
it('renders a profile seeded from args and deps', () => {
  // function Profile() {
  //   const [s] = useBloc(ProfileCubit, { args: { name: 'Alice' } });
  //   // deps are wired from a mount effect in app code; the test seeds them below.
  //   ...
  // }
  const { bloc } = renderWithBloc(<Profile />, {
    bloc: ProfileCubit,
    args: { name: 'Alice' },
    deps: { token: 'secret' },
  });

  expect(bloc.state.displayName).toBe('Alice');
  expect(screen.getByText('Alice')).toBeInTheDocument();
});
```

Because the stub is seeded before render, the component reads the initialized state on its very first paint — no `flush()` needed for the initial values.

## `renderWithRegistry(ui, setup)`

```ts
function renderWithRegistry(
  ui: ReactElement,
  setup: (registry: StateContainerRegistry) => void,
): RenderResult;
```

Renders a component with a fresh registry that you configure via a callback. Use this when a component depends on multiple blocs, or when you need more control than `renderWithBloc` provides.

### Multi-bloc components

```tsx
import { it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithRegistry } from '@blac/react/testing';
import { createCubitStub, registerOverride } from '@blac/core/testing';

it('shows dashboard with user and cart data', () => {
  renderWithRegistry(<Dashboard />, () => {
    registerOverride(
      AuthCubit,
      createCubitStub(AuthCubit, {
        state: { loggedIn: true, name: 'Alice' },
      }),
    );
    registerOverride(
      CartCubit,
      createCubitStub(CartCubit, {
        state: { items: [{ id: '1', name: 'Widget', price: 9.99 }] },
      }),
    );
  });

  expect(screen.getByText('Alice')).toBeInTheDocument();
  expect(screen.getByText('$9.99')).toBeInTheDocument();
});
```

### Mixing with core helpers

The setup callback runs with the test registry active, so all `@blac/core/testing` helpers work inside it:

```tsx
import { withBlocState, withBlocMethod } from '@blac/core/testing';

it('renders notification list', () => {
  renderWithRegistry(<NotificationPanel />, () => {
    withBlocState(AuthCubit, { loggedIn: true, userId: 'u1' });
    withBlocState(NotificationCubit, {
      items: [
        { id: '1', message: 'Welcome!', read: false },
        { id: '2', message: 'New feature', read: true },
      ],
    });
  });

  expect(screen.getByText('Welcome!')).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
});
```

## `renderWithBlocs(ui, seeds)`

```ts
function renderWithBlocs(
  ui: ReactElement,
  seeds: Array<[BlocClass, { args?; state?; methods?; deps? }?]>,
): RenderResult;
```

Renders a component in a fresh registry holding a stub of every seeded bloc. Each seed takes the same options as `renderWithBloc` (minus `bloc`), checked against that class's state and args. Prefer it over `renderWithRegistry` when you only need to seed stubs:

```tsx
import { renderWithBlocs } from '@blac/react/testing';

renderWithBlocs(<Dashboard />, [
  [AuthCubit, { state: { loggedIn: true, name: 'Alice' } }],
  [CartCubit, { state: { items: [] }, methods: { checkout: vi.fn() } }],
  [UserCubit, { args: { id: 'u1' }, state: { name: 'Ada' } }],
]);
```

### Replacing a hand-written `useBloc` mock

Mocking `useBloc` per class bypasses the registry and the real hook, and every class needs its own copy:

```tsx title="Before"
vi.mock('@blac/react', () => ({
  useBloc: (Class) =>
    Class === AuthCubit
      ? [{ loggedIn: true, name: 'Alice' }, { logout: vi.fn() }]
      : [{ items: [] }, {}],
}));
```

```tsx title="After"
const logout = vi.fn();

renderWithBlocs(<Dashboard />, [
  [
    AuthCubit,
    { state: { loggedIn: true, name: 'Alice' }, methods: { logout } },
  ],
  [CartCubit, { state: { items: [] } }],
]);
```

Seeding stubs keeps the real `useBloc` and swaps only the instance: set `state` for what the component reads and `methods` for the actions it calls, then assert on the `vi.fn()` directly. Stubs are not real instances; a test that needs real behavior uses `withBlocState` or a real instance.

## `withBlocs(seeds)` for Storybook

```ts
function withBlocs(
  seeds: Array<[BlocClass, { args?; state?; methods?; deps? }?]>,
): (Story: ComponentType) => ReactElement;
```

A Storybook decorator that renders each story in its own registry, seeded like `renderWithBlocs`. It replaces per-app `mockBloc` and `withSeededBloc` helpers.

```tsx
import { withBlocs } from '@blac/react/testing';

export default {
  component: Dashboard,
  decorators: [
    withBlocs([
      [AuthCubit, { state: { loggedIn: true, name: 'Alice' } }],
      [CartCubit, { state: { items: [] } }],
    ]),
  ],
};
```

The registry is created once per story mount, so state changes made while interacting with the story persist across re-renders.

## Cleanup

The helpers install a temporary registry for setup and restore the previous one before rendering. The component reads its own registry through `RegistryProvider`. Explicit overrides also apply to `static isolated` hooks. Omit the override when testing per-mount identity.

On unmount, a microtask destroys the owned registry, including stubs and keep-alive instances. React StrictMode can remount the same tree during that turn. Await `flush()` after `unmount()` before checking disposal. Failed setup or rendering also closes the registry.

Core helpers called from the test body (`acquire`, `borrow`, `watch`) use the global registry, not the one the component renders into. Use the returned `bloc`, or the registry passed to the `renderWithRegistry` callback, to reach the test instances.

## Common patterns

### Testing loading states

```tsx
it('shows a spinner while loading', () => {
  renderWithBloc(<ArticleList />, {
    bloc: ArticleCubit,
    state: { articles: [], status: 'loading', error: null },
  });
  expect(screen.getByRole('progressbar')).toBeInTheDocument();
});

it('shows articles after load', () => {
  renderWithBloc(<ArticleList />, {
    bloc: ArticleCubit,
    state: {
      articles: [{ id: '1', title: 'Hello' }],
      status: 'success',
      error: null,
    },
  });
  expect(screen.getByText('Hello')).toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
});

it('shows error message on failure', () => {
  renderWithBloc(<ArticleList />, {
    bloc: ArticleCubit,
    state: { articles: [], status: 'error', error: 'Network error' },
  });
  expect(screen.getByText('Network error')).toBeInTheDocument();
});
```

### Testing user interactions

```tsx
import { it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

it('adds a todo item', async () => {
  const { bloc } = renderWithBloc(<TodoApp />, {
    bloc: TodoCubit,
    state: { items: [], filter: 'all' },
  });

  await userEvent.type(screen.getByRole('textbox'), 'Buy milk');
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));

  expect(bloc.state.items).toContainEqual(
    expect.objectContaining({ text: 'Buy milk' }),
  );
});
```

### Testing components with `onMount`

Components that use `onMount` to trigger data loading can have that method mocked:

```tsx
import { it, expect, vi } from 'vitest';

it('calls fetchData on mount', () => {
  const mockFetch = vi.fn();
  renderWithBloc(<DataView />, {
    bloc: DataCubit,
    state: { items: [], status: 'idle' },
    methods: { fetchData: mockFetch },
  });

  expect(mockFetch).toHaveBeenCalledOnce();
});
```

### Testing components that read getters

Components using `bloc.total` or similar getters work naturally since the stub is a real instance:

```tsx
it('displays computed total', () => {
  renderWithBloc(<CartSummary />, {
    bloc: CartCubit,
    state: {
      items: [
        { id: '1', price: 10 },
        { id: '2', price: 20 },
      ],
    },
  });
  expect(screen.getByText('$30')).toBeInTheDocument();
});
```

The getter runs against real state, so you test real logic — not a mocked return value.

:::danger[Common mistakes]

- **Mismatched args key.** If the component resolves a named or args-keyed instance but you register the stub under different args (or no args), the component will spin up its own real instance and ignore your stub. Pass the same `args` to `renderWithBloc` that the component passes to `useBloc` so the resolved keys match.
- **Asserting before React commits.** Direct bloc mutations need `act()`; user-driven flows need `await userEvent...`; async data needs `await screen.findBy*` (or `await flush()` then a sync query). A missing `await` is the usual cause of "the test sees the old UI."
- **Asserting disposal in the same tick as unmount.** `useBloc` releases its ref at the end of the tick. After `unmount()`, `await flush()` before checking `hasInstance` or `getRefCount`.
  :::

## See also

- [Core Testing API](/docs/testing/core) — the stub/override/seeding primitives these helpers wrap
- [Testing Overview](/docs/testing/overview) — registry isolation and the import convention
- [useBloc](/docs/react/use-bloc) — the hook your components use, and how it resolves instance identity
- [Inputs](/docs/guide/inputs) — the `args` / `deps` lanes you seed in tests
