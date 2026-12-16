# @blac/async

## 0.1.1

### Patch Changes

- 8f1d2e7: Mutations now invalidate tags and roll back optimistic writes even when their host was disposed mid-request. A resource asked to load while deactivated loads on its next activation.
- Updated dependencies [acdfaf0]
- Updated dependencies [8f1d2e7]
  - @blac/core@2.3.1

## 0.1.0

### Minor Changes

- c7383b96: Track and drain pending tasks, keep only the latest result and run mutations exclusively.
- bf0fea1: Bundle ESM and CommonJS declarations for NodeNext consumers.

### Patch Changes

- Updated dependencies [6575d9a]
  - @blac/core@2.3.0

## 0.0.1

### Patch Changes

- 42c17d8: Add `@blac/async` (`resource`, `mutation`, `invalidate`, `configureAsync`) and expose the owning registry as `$blac.registry`.
- Updated dependencies [42c17d8]
  - @blac/core@2.1.2
