---
'@blac/async': patch
'@blac/core': patch
'@blac/plugin-persist': patch
---

Mutations now invalidate tags and roll back optimistic writes even when their host was disposed mid-request. A resource asked to load while deactivated loads on its next activation. Test scopes report the original test failure instead of teardown leak errors, `init()` errors are no longer masked by cleanup errors, and `keep` accepts instances created under an explicit key. Clearing persisted records waits for saves already in flight.
