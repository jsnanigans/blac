---
'@blac/core': patch
'@blac/react': patch
---

Reduce memory used by active blocs and mounted React consumers. Allocate activation signals, dependency tracking caches, and multi-instance bindings only when needed.
