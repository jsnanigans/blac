# @blac/migrate

A local TypeScript and JavaScript migration checker for BlaC. Run from a clean working tree so you can review each change. Install as a development dependency. It never imports or executes application code.

```sh
pnpm add -D @blac/migrate
pnpm exec blac-migrate --project tsconfig.json src
pnpm exec blac-migrate --write --project tsconfig.json src
pnpm exec blac-migrate --check --json --project tsconfig.json src
```

The first command that scans source is a dry run. Paths determine the files scanned. The optional project supplies compiler settings for identifying object-valued updates. Without it, assume more values can be objects.

| Finding                           | Action                                                                                                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `legacy-import`                   | Plain `blac-next` Cubit imports and simple `Blac.getBloc(Type)` lookups can move to `@blac/core` and `ensure`. Review constructor inputs, inheritance and keyed access manually. |
| `legacy-hook`, `legacy-options`   | Simple `useBlocNext` calls and `dependencySelector` become `useBloc` and `select`. Split identity from live deps by hand.                                                        |
| `patch-merge`                     | Eligible direct v1 `this.patch` calls gain `{ merge: 'shallow' }`. For v2 code, decide which values are complete snapshots and which are deltas.                                 |
| `partial-selector`                | Check destructured fields omitted or narrowed by a simple array selector. Exercise same-key updates.                                                                             |
| `private-import`, `registry-swap` | Use public testing helpers and a scope with explicit teardown.                                                                                                                   |
| `syntax`                          | Fix parsing before applying edits. A syntax error in the input blocks the write pass.                                                                                            |

Files with indirect patch access or a local subclass of a legacy cubit require manual review. Edits are local to each file. Check for subclasses, aliases and imperative state changes in other files before accepting a converted base class.

The JSON report includes `scanned`, `action`, `changes` and `findings`. Locations are one-based. A finding marked `fixable` describes a mechanical edit. Review the diff, run your compiler and app tests, then scan again. The checker cannot prove that a dynamic key is stable or infer the business meaning of a field.

`--check` exits 1 on findings left for review. With `--write` it counts only unresolved findings. A parsing or invocation error exits 2. Directory scans skip hidden entries, symlinks, declaration files, vendor, generated, dependency and build trees.
