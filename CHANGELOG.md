# Changelog

All notable changes to TweAI are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the project loosely follows [SemVer](https://semver.org/).

## [1.13.0] - 2026-12-29

### Added

- Draft edits: **Shorter**, **Sharper**, **Another angle** under a finished draft, **↩** brings the previous one back. Each edit is one AI call
- Options → AI Assistant → **Reply language**: _Same as the tweet_ (default) or _Mine, translated on insert_. With the default, drafts in a language other than yours get a **show translation** link
- DMs: type a prompt and press Enter for a draft, **Insert** puts it into the message box. The conversation is neither read nor sent
- Options → Translate tweets → **Translate from**: auto-translate every language except the ticked ones, or only the ticked ones. Nothing ticked = every foreign language, as before
- Options → My personas → **Persona from my posts**: paste your posts or collect up to 30 from your own X profile tab, edit the list, and the provider you use for replies drafts a persona in your voice. The draft lands in the "Create a persona" form; nothing is saved until you press Add. Other people's profiles are refused
- Options → Spending limit shows spending for today, 7 and 30 days in tokens and US dollars, with a breakdown by model. Amounts come from the provider's response (Grok, OpenRouter) or are estimated from list prices; you can enter your own price for other models (0 on Gemini's free tier). Local Custom servers cost 0; models without a known price are marked "price unknown"
- An x.com tab left open while TweAI is updated or turned off shows one "Reload this tab" notice instead of buttons that fail or do nothing

### Changed

- Drafts are written in the tweet's language right away instead of being translated on insert (the old way is _Mine_ in **Reply language**)
- ✍️ prompt: the reply appears in the draft area and the prompt stays in its field; **AI Reply** uses the prompt too
- **Tweet** is disabled until there is a draft
- The model is no longer told to hide that it is an AI; it is only asked for the bare reply text
- The install prompt no longer says "Read your browsing history": the `tabs`, `webNavigation`, `activeTab` and `alarms` permissions are gone, nothing needed them
- Explain uses the streaming transport: up to 120 s until the first text, then up to 30 s between chunks
- The post language is read from the `lang` attribute X sets, then from Chrome's local detector; posts already in the target language are no longer sent for auto-translation
- The service worker is kept alive with a `runtime.getPlatformInfo` call every 20 s while requests run, as Chrome's docs suggest
- Reset counter resets only the daily limit, the spending history stays. Usage records are deleted after 90 days
- The ad blocker re-checks only the posts that changed, once per frame; the whole page is checked when it is turned on, on a mode change and on navigation. Switched off, it keeps no observers or timers

### Fixed

- **Tweet** put the draft, or an error message, into TweAI's own hidden prompt field. It now waits for X's reply box and never writes into "What's happening"; if the box doesn't open, the reply is copied to the clipboard
- Inserting text crashed X's editor: rich editors now get a paste event instead of `execCommand`
- The ✍️ prompt was ignored without Deep and sent as untrusted data with it
- DMs: Enter in the prompt did nothing; without `data-testid`, prompt lines kept nesting into each other
- Diagnostics: every new post added false `dmComposer` misses to the selector statistics
- A timed-out AI request is no longer sent again (it could be billed up to three times). The limit is 60 s and covers the response body
- A finished answer no longer turns into a timeout error when the server keeps the connection open after its last event
- Gemini: reasoning could be shown instead of the answer; reasoning tokens now count toward usage (also for Grok)
- Google Translate: quotes and ampersands came back as `&#39;` / `&amp;`; requests now have a 15 s limit
- Posts that auto-translate skipped or failed on show 🌐, so they can be translated or retried by hand
- Translation cache: after a change of the browser language old translations came back in the previous one, and long posts with the same first 512 characters shared one translation
- A post in a language close to yours (Ukrainian for a Russian reader) could be skipped as already translated; a Filipino browser got translations into Finnish
- The health check no longer hangs on an X tab that Chrome has put to sleep
- Photos and videos without a caption: the author's name and the date were taken for the text of the post, shown "translated" under it and paid for as an AI request
- X's new web client: the reply button is found by its icon, so another button is never pressed instead
- Ad blocker: ads are recognised in every X interface language (X's own markup first, then the label in the post header), including the markup of X's new web client. Posts that merely contain the word "Ad" are no longer hidden
- Ad blocker: a mode change redraws ads already handled, each ad is counted once, and an element X reuses for an ordinary post is shown again
- Ad blocker: the placeholder and cat modes hide X's own nodes instead of deleting them, which could break X; switching the blocker off gives the post back
- Author profile (used by Deep): collected on in-app navigation too, not only when x.com was opened on the profile, and never stored under another person's handle
- Follower counts were misread outside English ("12,4 тыс." as 124, "1 234" as 1)

### Tooling

- e2e: the way of a reply (home, status page, DM) on a miniature of X's editor that breaks when its DOM is changed from outside
- e2e: ad blocker and author profile on in-app navigation; the canary workflow runs on changes to any extension file
- Dependabot also watches the root `package.json`; jsdom 26 → 29 (clears the `parse5` advisory, dev only)

## [1.12.0] - 2026-12-08

### Added

- MCP server 0.2.0: `node tweai-mcp-server/server.js --stdio` is now a real MCP server (`@modelcontextprotocol/sdk`) with read-only tools `get_profile`, `get_recent_tweets`, `search_tweets` (X SearchTimeline, "Latest") for Claude Desktop, Claude Code and other MCP clients; the HTTP gateway for the extension stays the default mode with the same API
- MCP server: GraphQL query ids are resolved from x.com's `main.<hash>.js` at startup and again after a 400/404 (one retry), with built-in fallbacks and `X_QID_*` env overrides
- MCP server: unit tests (`npm test` in `tweai-mcp-server/`, mocked `fetch`) and a `mcp-server` CI job
- Anthropic Claude provider (Messages API; default model `claude-haiku-5-5`). Selectable per task in **Who does what**, covered by key auto-test and health check; Chrome asks for access to `api.anthropic.com` when you add a key
- Claude replies stream too: Messages API SSE (`message_start` / `content_block_delta` / `message_delta`), thinking deltas skipped, input and output usage merged for the token budget
- **Custom (OpenAI-compatible)** provider: base URL + optional key + model id — OpenRouter, Ollama, LM Studio and the like. Only the origin you type is requested at runtime (`optional_host_permissions` gains `https://*/*` as the pattern that covers it; nothing is granted at install)
- **↻** next to each model list loads the provider's current models (`TTA_LIST_MODELS`, cached in `chrome.storage.local`); built-in defaults remain the fallback
- Streaming replies: AI Reply and the ✍️ custom prompt show the text as the model writes it (OpenAI, Grok, DeepSeek, Gemini, Claude and Custom via SSE), with a Stop button (Esc in the prompt box) that cancels the provider request. Providers without a streaming hook answer in one chunk
- Options → AI Assistant → **Reply drafts at once** (1–3): several drafts are generated in parallel and shown as cards; click one to use it with the Tweet button. Each draft is a separate AI call and counts toward the daily token limit
- Options → Diagnostics → **Export report for an issue**: copies to the clipboard and downloads a report (version, browser, locale, settings storage, provider names, last health check, selector statistics) — without API keys, MCP token/URL, page URLs or post text. New bug report issue template asks for it
- Health check: the X DOM probe also counts posts resolved by level-1 selectors; the last result is kept for the report

### Changed

- MCP server split into `x-client.js` (shared X client), `http.js` (gateway) and `mcp.js` (stdio); handles are validated against X's format (`400 MCP_BAD_HANDLE` in HTTP mode); `UserTweets` now sends a features set and reads both `timeline_v2` and `timeline` responses
- `ad-blocker.js` and `profile-scraper.js` no longer carry their own X selectors: promoted-post detection and the profile header lookups (name, followers / following links, avatar, bio) moved into `selectors.js` with the usual fallback levels and selector-health counters, so a broken ad or profile lookup now shows up in diagnostics. Both files build their UI with DOM nodes instead of `innerHTML` and follow the repo's Prettier / ESLint config
- `selectors.js` is listed before `ad-blocker.js` / `profile-scraper.js` in the manifest and loads only once per page
- API keys and tokens (`SECRET_PREF_KEYS`) are no longer synced by default: they always live in `chrome.storage.local`. New opt-in Options → **Where settings are stored** → _Sync API keys across my Chrome profiles_. Existing users whose keys were in Chrome sync get them copied to local with the opt-in turned on (nothing is deleted from other devices) and a one-time notice. See `docs/adr/0001-secrets-storage.md`
- Custom personas / per-account rules larger than Chrome's 8 KB sync item limit are kept in local storage instead of failing to save
- Options reads and writes settings through the background, so sync quota errors (per item, total, write rate) show a readable message (en + ru), also when adding personas and per-account rules

### Fixed

- Token usage written by parallel AI calls could overwrite each other (read-modify-write race in `addUsage`)
- Selector fallbacks: level-3 tweet text took the first block under the post even when it was empty (avatar column), so posts lost their buttons once `data-testid` and `lang` were gone
- Reply composer: `data-testid="tweetTextarea_0"` on the text box itself now counts as level 1 (previously only a text box nested inside it)
- Options page opened as a tab (`chrome-extension://…/options.html`) got `sender_not_allowed` from the background, so health check and other diagnostics didn't work there

### Removed

- MCP server: `GET /dm/inbox` (read private DMs, unused by the extension)

### Tooling

- Unit tests for `selectors.js`, the ad blocker, the profile scraper and the options page (39 new, 68 total); `loadScripts()` helper in `tests/helpers/dom.mjs`
- CONTRIBUTING: code comments are in English from now on
- Selector canary: `npm run test:e2e` (Playwright, Chromium) loads the built extension headless on saved X pages (timeline with a quote post, status thread, profile, DM) as is, without `data-testid` and without `data-testid` + `lang`, and checks that buttons attach and selectors resolve at level 1 / 2 / 3. AI providers are stubbed, no network
- `.github/workflows/canary.yml`: runs it on PRs touching selectors and nightly; an optional nightly live run on real x.com (throwaway account via the `X_STORAGE_STATE` secret) opens a `selectors-broken` issue when the level-1 hit rate drops. Setup in `docs/TROUBLESHOOTING.md`

## [1.11.0] - 2026-12-04

### Added

- Options → **Where settings are stored**: turn off Chrome sync to keep settings and API keys on this device only (moved to `chrome.storage.local`, removed from sync). Also lifts the sync size limit (8 KB per item) that long custom personas could hit
- Save errors from Chrome (e.g. sync quota) are shown instead of being silently ignored

### Changed

- Timeline scanning processes only added DOM nodes instead of re-walking every `<article>` and `<span>` on each mutation; full scan on navigation only. Scroll no longer triggers scans
- Auto-translation runs at most 3 requests at a time and shares one request between identical texts (no burst of parallel API calls on fast scroll)
- In-page UI fully localized (buttons, statuses, tone names, persona names were partly hard-coded English/Russian); errors now show the reason (missing key, unavailable model, budget)
- DM button renamed from "Tweet" to "Insert" (it only inserts text into the message box)

### Fixed

- `aiFetch` retried non-retriable errors: a wrong API key or HTTP 400 was sent 3 times with backoff instead of failing immediately (the `throw` was caught by its own `catch`)
- Translation cache pruning mis-sorted legacy string entries

### Removed

- Unused `clipboardWrite` permission

### Tooling

- Unit tests: `npm test` (Node test runner + jsdom, 29 tests) for background (providers, retries, migration, key stripping, settings area, budget, health check) and content script (payload extraction, incremental scan, translation queue, cache); added to CI and `npm run check`
- `npm run lint` passes with 0 errors (missing `alert` / `HTMLImageElement` globals, `eslint.config.js` parsed as a module)

## [1.10.0] - 2026-12-04

### Added

- **DeepSeek** provider (OpenAI-compatible, `https://api.deepseek.com`): key + model (`deepseek-flash`, `deepseek-v4-pro`) in options, selectable for translate / explain / reply. Host access is requested on demand (`optional_host_permissions`) so existing installs are not disabled by a new permission prompt

### Changed

- Default models updated to currently supported ones (checked against provider docs 2026-12-04): OpenAI `gpt-6-luna` (translate) / `gpt-6.2-sol` (explain, reply), Grok `grok-4.3`, Gemini `gemini-3.5-flash-lite`. `gemini-2.0-flash` (old default) was shut down on 2026-06-01; `gpt-5` / `gpt-5-mini` shut down 2026-12-11; `gpt-4o` snapshots 2027-01-14
- On update, stored retired models (gpt-5*, gpt-4o*, gemini-1.5/2.0/2.5, grok-3*) are migrated to their documented replacements
- Requests that fail because a model rejects `temperature` are retried without it; "model not found" errors now say which model to change in options
- Saved model not in the dropdown is preserved (added as an option) instead of being silently overwritten on Save

### Documentation

- README: four providers, Configure table, current default models, full permissions list (incl. `tabs`, `alarms`, optional DeepSeek), MCP section
- New `tweai-mcp-server/README.md` (setup, token, endpoints, security)
- PRIVACY / SECURITY / ARCHITECTURE / TROUBLESHOOTING / CONTRIBUTING / CWS_REVIEW / LAUNCH brought in line with the code (all endpoints incl. `i.pinimg.com` chill mode, key stripping, MCP hardening, health-check reading, provider-adding checklist)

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
