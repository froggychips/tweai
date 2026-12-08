# Contributing to TweAI

Thanks for considering a contribution! TweAI is a single-developer side-project that turned out useful enough to open up. PRs are welcome but I review at a hobby cadence.

## Project layout

```
.
├── manifest.json          # MV3 manifest
├── background.js          # service worker — AI calls, MCP, message dispatch
├── content_script.js      # UI injection on x.com / twitter.com
├── selectors.js           # window.TTASelectors with fallback DOM strategies
├── dev-logger.js          # opt-in floating log overlay (dev/debug)
├── ad-blocker.js          # promoted-post hider (separate content_scripts entry)
├── profile-scraper.js     # author profile sniffer
├── options.html / .js / .css
├── styles.css             # shared CSS injected into x.com
├── _locales/{en,ru}/messages.json
├── tools/build.mjs        # dist/ + zip packager
├── tweai-mcp-server/      # Node MCP gateway (separate package; not bundled)
└── docs/
    ├── ARCHITECTURE.md
    ├── TROUBLESHOOTING.md
    ├── CWS_REVIEW.md
    └── ...
```

`tweai-mcp-server/` is a separate Node project for an optional local gateway. It has its own `package.json` and is excluded from the extension zip.

## Local development

```bash
git clone https://github.com/froggychips/tweai.git
cd tweai
npm install
npm run lint
npm run format
npm test           # unit tests (node:test + jsdom), ~2 s
npm run package    # produces dist/ + tweai-v<version>.zip
```

Load `dist/` (or the repo root) via `chrome://extensions` → Developer mode → Load unpacked.

After every file change in the extension, click the reload icon on the TweAI card in `chrome://extensions`. Content scripts also need a tab reload on x.com to re-inject.

## Style

- Prettier handles formatting (`npm run format:fix` to apply). 100-col, single quotes, trailing commas, LF.
- ESLint is intentionally light: it catches typos and unused vars but doesn't enforce style.
- Comments: explain _why_ something is non-obvious, not _what_ the code does. Skip comments for code that reads cleanly on its own.
- Language: code comments, commit messages and PR descriptions are in **English**. Some older files still have Russian comments; they will be translated in a separate follow-up PR. Don't add new Russian comments, and don't mix a translation pass into an unrelated change.
- Files listed at the bottom of `.prettierignore` are not formatted yet. When you format one, do it in its own PR (no logic changes) and remove it from the list.

## Tests

`npm test` runs `tests/*.test.mjs` with Node's built-in test runner. No browser needed:

- `tests/helpers/background.mjs` loads `background.js` into a `vm` context with a fake `chrome.*` and `fetch`; tests drive it through `send({ type: 'TTA_…' }, sender)` and inspect the recorded provider requests (URL, headers, body). Covers provider wire formats, retries, temperature fallback, model migration, key stripping, sender allowlist, settings area, budget, health check.
- `tests/helpers/dom.mjs` loads `selectors.js` + `content_script.js` into jsdom with an HTML fixture (`tweet({ handle, text, extra, social })`); call top-level functions with `run('extractTweetPayload(...)')`. Covers payload extraction (original / quote / repost / thread), incremental scanning, translation queue, cache pruning, error display.
- `loadScripts(files, { body | html, url, local, sync, onMessage, getMessage })` in the same helper loads any list of scripts into jsdom with a fake `chrome.*` (storage answers both callbacks and promises; `dispatch(msg)` delivers a message to `runtime.onMessage` listeners). Used by `selectors.test.mjs` (every lookup at level 1 and its fallbacks), `ad-blocker.test.mjs`, `profile-scraper.test.mjs` and `options.test.mjs` (loads `options.html`, drives it through the DOM). Call `close()` at the end of a test: the scripts start intervals.

The fixtures mimic X's markup only as far as `selectors.js` needs it — they catch regressions in _our_ code, not X redesigns (use the health check for those). When you change behaviour, add or update a test; CI runs them on every PR.

`npm run test:e2e` is the selector canary (Playwright, Chromium only; first run `npx playwright install chromium`). It builds `dist/`, loads it as an unpacked extension in headless Chromium and serves saved X pages from `tests/fixtures/x/` (timeline with a quote post, status thread, profile, DM) for `https://x.com/*`; AI providers are stubbed, everything else is blocked. Each page is checked as is (selectors resolve at level 1), with `data-testid` stripped (level 2) and with `data-testid` + `lang` stripped (level 3). `HEADED=1 npm run test:e2e` shows the browser. When X changes its markup, update the snapshots together with `selectors.js`. See [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#selector-canary) for the nightly live run.

Since CI may not run (Actions can be unavailable on the account), run `npm run check` (lint + format + test) locally before pushing.

## DOM selectors

If you touch DOM lookups on x.com, **add or update a strategy in `selectors.js`** rather than embedding `data-testid="…"` in `content_script.js`, `ad-blocker.js` or `profile-scraper.js` directly. The selector module:

1. tries `data-testid` (level 1),
2. falls back to ARIA/semantic attributes (level 2),
3. then to structural selectors (level 3),
4. records every call into a ring buffer in `chrome.storage.local.tta_selector_health`.

This lets us tell _which_ lookup broke after an X redesign without staring at silent failures.

## i18n

Strings that the user sees go through `_locales/{en,ru}/messages.json`. In HTML, use `data-i18n="key"` (or `data-i18n-placeholder` / `data-i18n-html` / `data-i18n-aria-label`). In JS, use the `i18n('key')` helper in `options.js` or `tta_i18n('key')` in `content_script.js` — both have an English fallback if the message is missing.

New strings: add the key to both `en/messages.json` and `ru/messages.json`. Don't ship hardcoded Russian text in default-locale UI — that's a Chrome Web Store blocker.

## Provider additions

To add a new AI provider:

1. **`background.js`** — register it in `PROVIDERS`. If it speaks OpenAI chat-completions, one line is enough: `openAICompatible(URL, 'fooApiKey', 'Foo')`; otherwise provide `keyField`, `label`, `buildRequest(apiKey, model, messages, temperature)` and `parseResponse(j)`. Add `fooApiKey` / `fooModel` to `baseDefaults`, a default model to `DEFAULT_MODELS`, a `case` in `modelFor()`, and the key to `SECRET_PREF_KEYS`. `callAI()`, `TTA_TEST_KEY` and the health check pick it up automatically.
2. **`manifest.json`** — add the API host to `optional_host_permissions`, not `host_permissions`: a new required host makes Chrome disable the extension for existing users until they accept it. Then add it to `OPTIONAL_PROVIDER_ORIGINS` in `options.js` so access is requested when the user types a key.
3. **`options.html` / `options.js`** — a provider tab (key + model select + result div), an `<option>` in the three routing selects, defaults/load/save fields, `wireAutoTest(...)`, and the `updateProviderDisplay` maps.
4. **Docs** — README (providers, Configure table, permissions), PRIVACY (endpoint), CWS_REVIEW (permission justification), CHANGELOG.

## Model ids

Providers retire models regularly. When changing defaults, check the provider's deprecations page, update `DEFAULT_MODELS` (background) and `baseDefaults` (options.js) plus the `<select>` options, and add shut-down ids to `RETIRED_MODELS` so existing users are migrated on update.

## Commits & PRs

- One logical change per PR. If something feels like two PRs, it is.
- Title imperative: "Add X" / "Fix Y" / "Refactor Z". Body explains _why_, not _what_.
- For DOM changes, paste a screenshot of x.com before/after.
- For provider/API changes, describe how you verified the wire format (DevTools Network screenshot is fine).
- CI must be green (lint, format, test, build). Don't `--no-verify` past it; ask if the hook is wrong.

## Reporting bugs

[GitHub Issues](https://github.com/froggychips/tweai/issues). Include:

- Chrome version
- TweAI version (`manifest.json` or `chrome://extensions`)
- Reproduction steps
- DevTools console output if there's a JS error
- Output of "Run health check" in TweAI options
- For DOM-breakage reports: also dump `chrome.storage.local.get('tta_selector_health', console.log)` so we see which selector level fell over

## Security issues

See [SECURITY.md](SECURITY.md). Don't open public issues for vulnerabilities.
