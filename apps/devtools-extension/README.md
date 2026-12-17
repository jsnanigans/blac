# BlaC DevTools extension

## Releasing to the Chrome Web Store

The extension version follows `@blac/devtools-ui` with its major one ahead (devtools-ui `2.0.28` → extension `3.0.28`). `pnpm release:version` syncs `manifest.json` after `changeset version`, so the bump lands in the version commit.

- **CI:** pushing a `@blac/devtools-ui@*` tag (created by `changeset publish`) runs `.github/workflows/devtools-extension.yml`, which builds, uploads and submits the extension for review. It can also be run by hand from the Actions tab.
- **Local:** option 9 in `pnpm release` (loads `~/.config/42-dog-automation-oauth.env`, or `$CWS_ENV_FILE`), or `pnpm release:extension` with the env vars exported.

The store and extension IDs are in the `publish:webstore` script. Uploading needs three OAuth credentials from the [chrome-webstore-upload keys guide](https://github.com/fregante/chrome-webstore-upload-keys):

| Local env var   | GitHub secret (`chrome-web-store` environment) |
| --------------- | ---------------------------------------------- |
| `CLIENT_ID`     | `CHROME_CLIENT_ID`                             |
| `CLIENT_SECRET` | `CHROME_CLIENT_SECRET`                         |
| `REFRESH_TOKEN` | `CHROME_REFRESH_TOKEN`                         |
