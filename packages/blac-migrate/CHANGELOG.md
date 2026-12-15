# @blac/migrate

## 0.1.0

### Minor Changes

- 212c8a46: Introduce the `blac-migrate` CLI to check JavaScript and TypeScript projects for v1 migration risks. It previews edits by default. Review `--write` changes manually because aliased base classes and computed `patch` calls can lose shallow replacement behavior even when `--check` passes.
