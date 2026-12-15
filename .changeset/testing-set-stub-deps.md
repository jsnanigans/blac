---
'@blac/core': minor
---

Add `setStubDeps(instance, deps)` and `clearStubDeps(instance)` to `@blac/core/testing`. These helpers change a stub's deps after creation so `onDepsChanged` fires, without importing `APPLY_DEPS` from the internal entry point. `setStubDeps` replaces the slice written by `createCubitStub({ deps })`; `clearStubDeps` withdraws it.
