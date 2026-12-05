# Handoff: starting a new app from Fairweather

Read this first, then ask the owner what the new app should do before writing any code.

## What Fairweather is
- A free iPhone web app (PWA): plain HTML/CSS/JS ES modules, **no build step**, installed from Safari to the Home Screen.
- Source: github.com/aarnrssll/Fairweather. Live: https://aarnrssll.github.io/Fairweather/ (GitHub Pages, deployed by Actions on every merge to `main`).
- MIT licensed, © 2026 Aaron Russell. Bundled `vendor/` keeps its own licenses (Barlow fonts: SIL OFL; Leaflet: BSD).
- Tests: Playwright against an iPhone emulation with mocked network (`node tests/smoke.mjs`); CI runs them on every branch and gates the deploy.

The new app should look and feel the same: same colors, fonts, bottom sheets, Settings and About.

## Reusable pieces (copy from the Fairweather repo, then rename)
| Piece | Where | Notes |
|---|---|---|
| Colors and Light/Dark/Automatic theming | top of `styles.css` (`:root` tokens + `prefers-color-scheme` block), `js/theme.js`, `js/themes.js`, early `<script>` in `index.html` | The early script applies the saved theme before first paint (no flash). Light = "Ocean", dark = "Midnight". |
| Fonts | `vendor/fonts/` (Barlow, Barlow Condensed) + `@font-face` in `styles.css` + preloads in `index.html` | Keep the two `OFL-*.txt` files. |
| Bottom sheet | `#settings` markup in `index.html`; open/close/Escape/focus-return in `js/settings-sheet.js`; `.sheet*` rules in `styles.css` | Backdrop, panel, Done button, `hidden` + `is-open` for the slide. |
| Settings storage and versioning | `js/settings.js` | Raise `SETTINGS_VERSION` and add a `MIGRATIONS` step whenever saved settings change shape. Keys are `wx.*`. |
| Settings UI | `js/settings-sheet.js` | Units with presets, show/hide + reorder lists, and the chevron-fold row (`.conn-toggle` / `.install-toggle`, closed each time Settings opens). |
| About block | `index.html` (`#about`), `js/version.js`, `js/connection-log.js` | Version is the commit id stamped at deploy (`__BUILD__`); shows © + MIT link. The connection log is optional (only useful if the app calls web APIs). |
| Install help | `js/install.js` | Detects iPhone/Android/desktop and whether already installed; steps shown as a dialog (welcome screen) and as a folded section in Settings (hidden once installed). |
| Storage helpers | `js/storage.js` | Every localStorage call is wrapped, so the app survives full or blocked storage. |
| Icons | `js/icons.js` | Inline SVG icon set; `ICON.chevronDown` etc. Icons for the app itself come from `tools/make-icons.mjs`. |
| Gestures | `js/gestures.js` | Swipe and pull-to-refresh. |
| Formatting | `js/format.js` | Unit conversion/formatting, `escapeHtml`, time helpers. Drop the weather-specific parts. |
| Offline + auto-update | `sw.js`, `js/updates.js` | Network-first with a 5 s fallback to cache; `SHELL` lists every file to keep offline; cache name `wx-__BUILD__`; the page reloads itself when a new worker takes over; checks on every return to the app and hourly. |
| Web API plumbing (optional) | `js/sources/openmeteo.js` (`fetchJson`, `isUnavailable`, `getForecast`) | Timeout, error `kind`s (`timeout`/`network`/`http`), one retry after 1.5 s. |
| Deploy + CI | `.github/workflows/pages.yml`, `.github/workflows/tests.yml`, `package.json`, `package-lock.json` | Pages deploy only if tests pass; stamps the build id into `sw.js` and `js/version.js`; retries the deploy once. |
| Tests | `tests/smoke.mjs` | Local static server, Playwright iPhone emulation, mocked routes, fake clock. Reuse the harness and helpers, not the weather checks. |

## Leave behind (weather-specific)
`js/meteogram.js`, `radar.js`, `ensemble.js`, `nowcast.js`, `nws-backup.js`, `weather.js`, `moon.js`, `sun.js`, `places.js`, `locations-sheet.js`, `js/sections/`, `js/sources/nws.js`, `js/cache.js`, `tests/fixtures/`, `vendor/leaflet/`, and the README feature list.

## New-repo checklist
1. New GitHub repo; Settings › Pages › Source: **GitHub Actions**.
2. Copy the reusable pieces; rename the app everywhere (`index.html` title and `apple-mobile-web-app-title`, `manifest.webmanifest` name/short_name/colors, `LICENSE`, README).
3. **Change the storage key prefix** (`wx.` in `js/settings.js` and elsewhere) and the **cache prefix** (`wx-` in `sw.js`) to something unique to the new app (see the same-origin trap below).
4. New icons: edit and run `tools/make-icons.mjs` for `icons/`.
5. Keep `sw.js` `SHELL` and the `cp -r …` list in `pages.yml` in sync with the files you actually have.
6. Run `npm ci && npx playwright install chromium && npm test` before the first push.

## Traps we already hit
- **All `<user>.github.io/*` project sites share one origin.** They share localStorage, and Fairweather's `sw.js` deletes every cache that isn't its own. A second app on the same account would wipe, or be wiped by, the first unless the prefixes differ (or it is hosted under a different owner or host). Two apps with the same `wx-` prefix will break each other.
- iPhone specifics: `viewport-fit=cover` with `env(safe-area-inset-*)` padding; 44 px minimum touch targets; web apps can't rotate themselves; an installed app picks up an update only after being closed and reopened (the service-worker swap plus self-reload handles the rest).
- Tests: `innerText` of an element that isn't rendered returns its full text, so "is hidden" checks pass vacuously. Use `textContent` or the `hidden` attribute instead. A handler that changes layout on `pointerdown` can swallow the first click on a nearby control.
- CI flakes that are not test failures: slow apt mirror during "Install the test browser", and GitHub Pages "No artifacts named github-pages were found" right after upload. Re-run the workflow; the deploy already retries once.
- Free web APIs: always set a timeout and retry once, cache what you fetch, and don't poll them in the background.

## How the owner likes to work
- Plan first, then wait for approval (the owner approves or sends feedback on the plan) before building a feature.
- One branch per change, started fresh from the latest `main`; don't open a pull request unless asked (an approved plan that mentions a PR counts).
- GitHub access is **`gh api` REST only** (no GraphQL, so no `gh pr`/`gh issue`). Wait on `commits/{sha}/check-runs` for CI.
- Commits end with the Co-Authored-By and Claude-Session lines the environment provides. Don't name the model in commits, PRs or code.
- Keep secrets (tokens, keys) out of the repo. Don't put personal details in requests to outside services.
- Keep the README accurate and add a test for each visible change.
- Feedback tends to be short ("hide this behind a chevron", "remember last state"); do the small thing asked, then show it.

## First questions to ask
1. What does the app do, and who is it for?
2. Which data sources or APIs, if any? Does it need to work offline?
3. Name, icon and colors: keep Ocean/Midnight or change them?
4. Does it need Settings beyond units, appearance and layout?
