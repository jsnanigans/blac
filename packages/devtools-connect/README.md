# @blac/devtools-connect

The BlaC DevTools agent and client. The agent is a plugin that records every state container and serves a typed protocol to DevTools UIs (the in-app overlay or the Chrome extension).

**[Documentation](https://blac.42.dog/docs/plugins/devtools)** · **[npm](https://www.npmjs.com/package/@blac/devtools-connect)**

> [!WARNING]
> **BlaC v2 is in pre-release (beta).** While in beta, **breaking API changes may
> ship in patch releases** without a major version bump. Pin an exact version and
> check the changelog before upgrading. Strict semver resumes once v2 is officially
> out of beta.

## Installation

```bash
pnpm add @blac/devtools-connect
```

## Setup

Install before the first render. For Vite, load the agent only in development.

```ts
if (import.meta.env.DEV) {
  const { getPluginManager } = await import('@blac/core/plugins');
  const { createDevToolsAgent } = await import('@blac/devtools-connect');
  getPluginManager().install(createDevToolsAgent(), {
    environment: 'development',
  });
}
```

Then add the UI from [`@blac/devtools-ui`](../devtools-ui/README.md) or install the Chrome extension.

## Options

```ts
createDevToolsAgent({
  historySize: 50,
  maxHistoryBytes: 1024 * 1024,
  traceConsumers: true,
  redact: ['password', 'accessToken'],
  exposeToConsole: false,
  limits: { maxDepth: 20, maxBreadth: 100, maxString: 10000, maxNodes: 10000 },
});
```

The example enables React tracing and field masking. Both are off by default. Give `useBloc` a `debugName` to identify the reader. A watched instance records notification outcomes separately from layout commits.

## How it works

- The agent announces its availability and keeps recent state references for each live instance. It serializes state on demand. Lower `historySize` to reduce retention.
- One recorded version corresponds to a plugin flush. The agent batches notifications per instance and includes the version range. Each history message fits the configured UTF-8 byte budget, with a 1 KiB minimum. Earlier retained versions load on demand.
- Sequenced messages identify the session. A gap prompts the client to resynchronize. A generation distinguishes replacements with the same key.

## Entry points

| Import                            | Contents                                                            |
| --------------------------------- | ------------------------------------------------------------------- |
| `@blac/devtools-connect`          | `createDevToolsAgent`, `serialize`, transports (needs `@blac/core`) |
| `@blac/devtools-connect/client`   | `DevToolsClient` store, `connectInPage()` (no `@blac/core`)         |
| `@blac/devtools-connect/protocol` | Message types and `PROTOCOL_VERSION`                                |

## Writing a host

```ts
import { DevToolsClient } from '@blac/devtools-connect/client';

const client = new DevToolsClient(transport); // any ClientTransport
const unsubscribe = client.subscribe(() => render(client.getSnapshot()));
client.select(id); // Watch one instance. History arrives on the subscription.
// In the handler for the "Load earlier" button
if (client.getSnapshot().canLoadEarlier) client.loadEarlier();
// When disposing the host
unsubscribe();
client.close();
```

## Security

Use synthetic data in development. Other scripts in the inspected page can read the bridge. `redact` masks exact field names in serialized state and arguments and makes argument-based IDs opaque. It cannot remove secrets embedded in strings, labels or errors. Console access is now opt-in. `exposeToConsole: true` exposes the live, unredacted instance as `$bloc`.

## License

MIT
