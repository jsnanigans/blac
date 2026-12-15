---
'@blac/core': minor
'@blac/react': minor
'@blac/async': minor
'@blac/migrate': minor
'@blac/plugin-persist': patch
---

Add registry-scoped signals, a disposal signal, required argument diagnostics and test scopes that retain selected module instances. Preserve nominal value types in readonly state.

React test helpers now release their registries on unmount and can override isolated consumers. Deps are installed after the render commits. Use `@blac/async` for latest-result tasks, task draining and exclusive mutations. The new `blac-migrate` CLI reports migration risks and can apply conservative v1 edits.

Persistence rejects malformed records and cancels queued writes when clearing a record. The packages now ship bundled ESM and CommonJS declarations for NodeNext consumers.
