# DevTools extension: automated Chrome Web Store release

Status: **local publish works; CI configured, not yet run** (2026-12-17)

- [x] `version:sync`: extension version = devtools-ui with major + 1 (3.0.0 shipped while ui was 2.x); refuses prereleases and downgrades. Runs as part of `release:version`.
- [x] `package:webstore` builds workspace deps first (`build:deps`).
- [x] `publish:webstore` via `chrome-webstore-upload-cli` 4 (Web Store API v2).
- [x] `pnpm release:extension` + option 9 in `scripts/release.sh`.
- [x] `.github/workflows/devtools-extension.yml` on `@blac/devtools-ui@*` tags (and manual dispatch), in a `chrome-web-store` environment.
- [x] Publisher and extension IDs set in `publish:webstore` (not secret).
- [x] OAuth credentials created (local: `~/.config/42-dog-automation-oauth.env`; Chrome Web Store API enabled in the Cloud project).
- [x] GitHub `chrome-web-store` environment created with `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` (see `apps/devtools-extension/README.md`).
- [x] First real publish: 3.0.27 uploaded locally, pending Chrome review (2026-12-17).

Open: Edge and Firefox are not covered. Firefox needs `background.scripts` and a `gecko.id`.
