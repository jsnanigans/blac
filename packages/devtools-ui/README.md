# @blac/devtools-ui

DevTools UI for BlaC: a `Panel` that renders any `DevToolsClient`, and an in-app overlay (`BlacDevtoolsUi`) that hosts it.

> [!WARNING]
> **BlaC v2 is in pre-release (beta).** While in beta, **breaking API changes may
> ship in patch releases** without a major version bump. Pin an exact version and
> check the changelog before upgrading. Strict semver resumes once v2 is officially
> out of beta.

## Installation

```bash
pnpm add @blac/devtools-ui @blac/devtools-connect
```

## In-app overlay

Install the [agent](../devtools-connect/README.md) before the first render. Load the overlay in development alongside the app.

```tsx
let overlay;
if (import.meta.env.DEV) {
  const { BlacDevtoolsUi } = await import('@blac/devtools-ui');
  overlay = <BlacDevtoolsUi />;
}

root.render(
  <>
    <App />
    {overlay}
  </>,
);
```

Toggle with `Alt+D` or `window.dispatchEvent(new CustomEvent('blac-devtools-toggle'))`. Drag or resize the panel to set its preferred position and size. Where the browser supports Document Picture-in-Picture, **Pop out** moves the panel into a separate window. Closing the window returns it to the page with the same selection.

The overlay connects only while open, picks up an agent installed after it opened, and renders inside a Shadow DOM root. It renders nothing when `process.env.NODE_ENV` is `'production'`. The development-only import keeps its code out of the production bundle.

## Inspect an update

Use **Instances** to search and pin state paths. Open **History** to step back, compare two versions in **Changes**, then choose **Back to latest** to follow live updates. **Timeline** groups bursts and can pause the display while the agent keeps recording.

**Consumers** explains traced React notifications and lists live layout commits. Enable `traceConsumers` on the development agent before mounting React. **Deps** and **Info** explain subscriptions and ownership. **Issues** links findings to their evidence. Press **?** for shortcuts, recording settings and code text size.

The [DevTools guide](https://blac.42.dog/docs/plugins/devtools) covers setup, data visibility and the example workflows.

## Custom host

```tsx
import { Panel } from '@blac/devtools-ui';

<Panel client={client} theme="auto" />;
```

`client` is a `DevToolsClient` from `@blac/devtools-connect/client`.
