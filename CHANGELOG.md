# Changelog

All notable changes to TweAI are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the project loosely follows [SemVer](https://semver.org/).

## [1.9.1] - 2026-12-04

### Security
- MCP gateway: CORS answers only `chrome-extension://` origins (was `*`) and rejects requests from web-page origins; `MCP_TOKEN` is now mandatory — if unset, a random one-time token is generated and printed at startup; token compared in constant time
- `TTA_GET_PREFS` no longer sends API keys / MCP token to the content script on x.com

### Fixed
- MCP gateway: `/tweets/:handle/recent` always returned `[]` (`userId` was never extracted from the profile)
- AI Reply tone defaulted to **flirt** for everyone; now defaults to `formal` and remembers the last choice (`replyStyle`)
- Translation made a second AI call (language detection) on every tweet and its result was unused; language is now detected locally via `chrome.i18n.detectLanguage`, and tweets already in the target language are not sent for translation
- Each tweet added a document-level click listener that was never removed; replaced with a single shared listener
- Translation cache in `storage.local` grew without limit until it hit the quota; now capped at 2000 entries with oldest-first pruning
- Health check: "OpenAI key configured ❌" for users on Grok/Gemini — keys are checked only for providers selected in settings; X tab is found even when the options page is the active tab (#16)
- Daily token budget resets at local midnight instead of UTC
- "без цензуры" label is localized (`cs_nocensor`); ad-blocker debug logging off by default

## [1.9.0] - 2026-05-19

Code-review series PR-1..PR-8: security hardening, i18n, architecture refactor, tooling, docs.

### Tooling
- `package.json` + `eslint.config.js` + `.prettierrc.json`
- `tools/build.mjs` packages `dist/` and `tweai-v<version>.zip` without `tweai-mcp-server/` or `docs/`
- `.github/workflows/checks.yml` runs lint + format + build on every PR
- `.github/workflows/release.yml` builds and publishes a GitHub release with the zip when a `v*` tag is pushed

### Architecture
- `selectors.js` introduces `window.TTASelectors` with multi-strategy DOM lookups (testid → semantic → structural) and a ring-buffer health counter in `chrome.storage.local.tta_selector_health`
- Provider abstraction: `callOpenAI` / `callGrok` / `callGemini` merged into a `PROVIDERS` registry + `aiFetch()` with `AbortController` timeout and 429/5xx retry with exponential backoff
- Service worker keep-alive via `chrome.alarms` while AI requests are in-flight; MCP responses cached in-memory for 5 min
- Gemini API key is now sent via `x-goog-api-key` header instead of `?key=` URL param

### Internationalization
- `_locales/en/messages.json` and `_locales/ru/messages.json` cover ~110 UI keys; `manifest.default_locale: "en"`
- `options.html` strings bound via `data-i18n` / `data-i18n-placeholder` / `data-i18n-html` / `data-i18n-aria-label`
- Built-in personas now ship with English `label` / `hint` (fallback if `chrome.i18n` is unavailable)

### Security
- `chrome.runtime.onMessage` validates `sender`: only own extension pages and `*.x.com` / `*.twitter.com` frames are allowed
- `http://localhost/*` / `http://127.0.0.1/*` moved from `host_permissions` to `optional_host_permissions`
- Dev-logger no longer reads `?tta_debug=1` or `localStorage 'tta_debug'` (both forgeable from x.com)
- `boot()` runs only in the top frame
- `document.execCommand('insertText')` consolidated into a single helper with InputEvent → execCommand → direct-assignment fallback chain
- Persona hint renders via DOM API (`replaceChildren`, `textContent`) instead of `innerHTML`

### Documentation
- `docs/ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`, `docs/CWS_REVIEW.md`, `CONTRIBUTING.md` added
- README rewritten to use `npm run package` for builds

## [1.8.1] - 2026-05-19

Security & CWS hygiene patch (see [release notes](https://github.com/froggychips/tweai/releases/tag/v1.8.1)).

## [1.8] - 2026-05-17

Open-source launch.
