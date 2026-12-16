---
'@blac/core': patch
---

Reduce the cost of checking for unchanged fields in `patch(partial, { merge: 'shallow' })`. Changed patches still go through `emit` and the configured equality check.
