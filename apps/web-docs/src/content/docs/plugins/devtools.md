---
title: DevTools
description: Inspect BlaC state history, trace React notifications, and see why a bloc stays alive in the overlay or Chrome extension.
---

The same panel runs in your app and in Chrome DevTools. Use **Instances** to inspect a bloc, **Timeline** to find a change, and **Issues** to investigate unusual activity. Browsing history never applies a snapshot to your app.

## Setup

Install the agent and, if you want the in-app overlay, the UI.

```bash
pnpm add @blac/devtools-connect @blac/devtools-ui
```

Load the [plugin](/docs/plugins/overview) in development before rendering the app. This Vite entry point waits for installation so the first render and subscriptions are observable.

```tsx
import { createRoot } from 'react-dom/client';
import { App } from './App';

let overlay;
if (import.meta.env.DEV) {
  const [{ getPluginManager }, { createDevToolsAgent }, { BlacDevtoolsUi }] =
    await Promise.all([
      import('@blac/core/plugins'),
      import('@blac/devtools-connect'),
      import('@blac/devtools-ui'),
    ]);

  getPluginManager().install(
    createDevToolsAgent({
      traceConsumers: true,
      redact: ['password', 'accessToken'],
    }),
    { environment: 'development' },
  );
  overlay = <BlacDevtoolsUi />;
}

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    {overlay}
  </>,
);
```

Use your bundler's development flag if you use a different toolchain. A static import can still put debugging code in the production bundle. Installing the agent late picks up live instances, but earlier changes and React commits cannot be recovered.

- **Overlay** — Press **Alt+D** or dispatch `window.dispatchEvent(new Event('blac-devtools-toggle'))`. Drag the header to move it and the corner to resize it. The overlay remembers its size and position, connects while open and renders inside a Shadow DOM. Where Document Picture-in-Picture is available, **Pop out** moves the panel into a separate window. Closing that window brings the same selection back.
- **Chrome extension** — Open the **BlaC** tab in Chrome DevTools. The extension inspects the tab's top frame. For an extension-only setup, omit the UI package, its import and the overlay element. Both hosts can connect to the same agent and inspect different instances.

## Find a previous value

1. Filter **Instances** by class, key or name. The terms `keepalive`, `isolated` and `idle` also work. Expand a class to see its keys. Use **Show more** beyond the first 200 results per class.
2. Select a row and search **State** for a key or value. Pin a property to keep its path visible while stepping through versions. Copy a path or a serialized value from the row actions. A quoted segment such as `user["first.name"]` is one key.
3. Open **History**, select a version or move the slider. The inspected version stays fixed while **Latest** advances. Choose **Changes** to compare with the previous version or pick a specific baseline. Expand a row to read or copy both recorded values. The change filter in **State** uses the same comparison.
4. Choose **Back to latest** to follow new updates. If the selected version expired, the panel reports the available range. If the instance was disposed, its snapshots are gone. **Inspect replacement** opens a new instance with the same key explicitly.

A page reload starts a new session. The client can reselect the same key, but it resets the old history and version pin. The download includes metadata and the versions loaded for the current instance. Use **Load earlier versions** to retrieve retained snapshots before exporting.

:::note[Reading partial results]
The inspector shows up to 100 differences and flags incomplete comparisons. Redacted fields, accessors, cycles, unsupported values and truncation can hide changes. **No visible differences** means the available data cannot prove equality.
:::

## Follow a burst of changes

The **Timeline** begins with instances already present on connection. Filter lifecycle events and changes by class, key or changed path. **Pause** freezes the display and counts new events while recording continues. **Clear timeline** clears the list and leaves history and activity measurements intact.

The core coalesces synchronous writes into a plugin flush. Each flush produces one recorded version. The agent batches notifications per instance over roughly 16 ms. The timeline groups consecutive updates to the same instance less than a second apart. A row can cover many versions. Choose **Versions** to browse the retained part of that range.

The client keeps the latest 1,000 timeline events by default. A sequence gap triggers a fresh snapshot and a notice that events may be missing. Changes while disconnected do not count toward the panel’s observed activity rate.

## Understand a React update

Opt in with `traceConsumers: true` and a development build of `@blac/react`. Select an instance **before** triggering the update. A [`useBloc`](/docs/react/use-bloc) label makes each reader easier to identify.

```tsx
const [cart] = useBloc(CartBloc, { debugName: 'Cart total' });
```

**Consumers** shows the recorded version's notifications and live subscription totals separately. For long lists, filter by reader name or state path. Tracked readers list their interests. A manual selector can skip a notification when its selected values remain equal. **Unconfirmed** means there was insufficient evidence to explain delivery. Layout commits include parent updates and StrictMode replays, so their count can differ from notifications.

The core reports precise paths when path tracking is active. Otherwise the agent compares top-level fields. The **Changes** view compares the actual serialized snapshots independently of those path hints.

## Explain why a bloc stays alive

**Info** shows active references, the last release, lifetime policy, observed activity and hydration. **Deps** links the other live instances involved.

- A component that reads `depend().track()` through a tracked getter can subscribe to another bloc. The React link disappears when a later committed render drops that read.
- A resolved `depend()` owner can retain the instance even after a React reader leaves. Use **Refresh** to query the current registry without acquiring any instances. Injected dependencies show key names and the most recent changed keys.
- `keepAlive` can preserve a bloc with no active owners.

In the examples app, open **Tracking Lab**, select `TrackingBloc` and click **cycle city** to see a single matching reader. In **Cross-Bloc Tracking**, inspect `FxRateBloc` and click **Freeze FX rate**. The receipt stops listening and `CheckoutBloc` retains a registry link.

## Investigate issues

**Issues** links each finding to its evidence and an inspector view when a matching instance is live. It highlights hydration failures, writes during hydration, short-lived instances, high update rates and long manual holds. For the selected instance it also checks whole-state subscriptions, large loaded histories and repeated visible snapshots. Treat these as leads. StrictMode, live feeds and intentional ownership can all explain a finding.

## Recording and privacy

Open **Settings and shortcuts** to change the State and Changes text size and see active recording options. Set capture policy in the app when installing the agent.

| Agent option      | Default                                             | Effect                                                                                                                                                                        |
| ----------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `historySize`     | `50`                                                | Versions retained per live instance, including the initial state until evicted                                                                                                |
| `maxHistoryBytes` | `1048576`                                           | UTF-8 bytes per history message, with a 1 KiB minimum. Older versions load on demand. A snapshot too large for one page becomes a marked omission.                            |
| `limits`          | depth 20, breadth 100, strings 10,000, nodes 10,000 | Override `maxDepth`, `maxBreadth`, `maxString` and `maxNodes` for serialized state and arguments                                                                              |
| `traceConsumers`  | `false`                                             | Enable development reader diagnostics. Per-version notifications are recorded only while a client watches the instance.                                                       |
| `redact`          | empty                                               | Mask exact, case-sensitive field names in nested state and arguments, including string Map keys' values. Instances with arguments receive opaque IDs when masking is enabled. |
| `exposeToConsole` | `false`                                             | Publish the last selected live instance as `$bloc` in the page console. This grants unredacted access to the actual instance.                                                 |

:::caution[Development data]
Scripts running on the inspected page can access the bridge. Use synthetic data. Field masking cannot protect values embedded in strings, keys, labels, owner IDs or error messages. Review exports before sharing them. **Upgrading from an earlier agent?** Console access now requires `exposeToConsole: true`.
:::

With no client attached the agent keeps references to recent states without serializing them. It announces availability when installed. Large state graphs can stay in memory until they leave the ring or the instance is disposed. Lower `historySize` to reduce retention. The history message limit controls transfer size.

## Keyboard shortcuts

Except for **Alt+D**, shortcuts apply while focus is in the panel and outside text inputs.

| Key                         | Action                                                        |
| --------------------------- | ------------------------------------------------------------- |
| `Alt+D`                     | Toggle the overlay                                            |
| `1` / `2` / `3`             | Instances / Timeline / Issues                                 |
| `/`                         | Focus a filter                                                |
| `j` / `k` or ↓ / ↑          | Move in a focused list                                        |
| `s` / `c` / `u` / `d` / `i` | State / Changes / Consumers / Deps / Info                     |
| `h`                         | Toggle history                                                |
| `[` / `]`                   | Previous / next version                                       |
| `l`                         | Back to latest                                                |
| `?`                         | Settings and shortcuts                                        |
| `Esc`                       | Leave a field, go back or close history before clearing a pin |

## Excluding instances from DevTools

High-frequency or internal state containers can be hidden:

```ts twoslash
import { blac, Cubit } from '@blac/core';

@blac({ excludeFromDevTools: true })
class AnimationCubit extends Cubit<{ frame: number }> {
  constructor() {
    super({ frame: 0 });
  }
}
```

The agent skips these instances entirely. `excludeFromDevTools` is one of the [`blac()` configuration options](/docs/core/configuration).

## Writing your own host

The panel is a React component driven by a `DevToolsClient`. Supply a client transport and close the client when the host unmounts.

```tsx
import { DevToolsClient } from '@blac/devtools-connect/client';
import { Panel } from '@blac/devtools-ui';

const client = new DevToolsClient(transport);
render(<Panel client={client} />);
```

The [protocol](https://github.com/jsnanigans/blac/tree/main/packages/devtools-connect) identifies sessions and sequences updates. The panel reports incompatible protocol versions. Optional diagnostics depend on the capabilities advertised by the connected agent.

## See also

- [Plugin Overview](/docs/plugins/overview) — the plugin catalog and the install API
- [Logging Plugin](/docs/plugins/logging) — passive console/CI logging; complements DevTools
- [Configuration](/docs/core/configuration) — `excludeFromDevTools` and the other `blac()` options
