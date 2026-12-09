---
'@blac/core': minor
---

Add `setStubDeps(instance, deps)` to `@blac/core/testing`. It changes a stub's deps after creation so `onDepsChanged` fires, without importing `APPLY_DEPS` from the internal entry point. It replaces the slice written by `createCubitStub({ deps })`.
