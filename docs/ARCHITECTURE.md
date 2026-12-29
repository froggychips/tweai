# Architecture

A bird's-eye view of how TweAI's moving parts fit together. The goal here is to give a maintainer enough mental model to find the right file when something breaks.

## Top-level flow

```
                ┌────────────────────┐
   user on x.com│  content_script.js │ (per-tab, isolated world)
                │  + selectors.js    │
                │  + dev-logger.js   │
                │  + ad-blocker.js   │
                │  + profile-scraper │
                └────────┬───────────┘
                         │ chrome.runtime.sendMessage + port "tta-stream"
                         ▼
                ┌────────────────────┐
                │   background.js    │  service worker
                │   (MV3 SW)         │
                └────┬───────────┬───┘
                     │           │
       AI providers  │           │  MCP gateway (optional)
   ┌─────────────────┴┐         ┌┴──────────────────────┐
   │ api.openai.com   │         │ 127.0.0.1:<port>/...  │
   │ api.x.ai (Grok)  │         │ tweai-mcp-server/     │
   │ generativelang…  │         │ (bearer token,        │
   │ (Gemini)         │         │  extension-only CORS) │
   │ api.deepseek.com │         └───────────────────────┘
   │ api.anthropic.com│
   │ custom base URL  │
   └──────────────────┘
```

## Components

### Service worker (`background.js`)

- **Settings store** (`baseDefaults`, `getPrefs` / `setPrefs`, `setStorageMode`). Each key is routed to its area: secrets (`SECRET_PREF_KEYS`) always go to `chrome.storage.local` and are mirrored to sync only with the `syncSecrets` opt-in; other settings live in `chrome.storage.sync` by default or in `chrome.storage.local` when `chrome.storage.local.settingsArea === 'local'`; `customPersonas` / `accountPreferences` over the 8 KB sync item limit overflow to local. `migrateSecretsStorage` runs once (on install/update and lazily from `getPrefs`). See [ADR 0001](adr/0001-secrets-storage.md). Default model ids live in `DEFAULT_MODELS`.
- **Model migration** — on `runtime.onInstalled` with `reason: 'update'`, stored model ids listed in `RETIRED_MODELS` (shut down by the provider) are replaced with the documented successor. Custom model ids are left alone.
- **Persona prompts** (`PERSONAS` constant, 8 built-in + `customPersonas` from settings).
- **Persona from my posts** — `TTA_VOICE_COLLECT` (extension pages only) finds an awake X tab with the signed-in user's own profile (`probeOwnProfile`), brings it to the front because Chrome doesn't render hidden tabs, and injects `collectOwnPosts`: it scrolls, accumulates the owner's posts by status id (30 posts or 15 s), then the scroll position and the previous tab are restored. `TTA_VOICE_BUILD` (extension pages only) sends up to 40 posts / 12,000 characters through `callAIStream` with the reply provider and model; Options puts the draft into the "Create a persona" form.
- **Provider registry** — `PROVIDERS = { openai, grok, deepseek, custom, anthropic, gemini }`. Each entry has `keyField`, `label`, `buildRequest(apiKey, model, messages, temperature, prefs)`, `parseResponse`, and optionally `isConfigured(prefs)` (default: key present). OpenAI, Grok, DeepSeek and Custom share the chat-completions wire format and are built by `openAICompatible(url, keyField, label)` (`url` may be a function of prefs; no `Authorization` header without a key). Custom builds `<customBaseUrl>/chat/completions`, its key is optional and it counts as configured once base URL + model are set. Anthropic uses the Messages API (`system` messages → top-level `system`, required `max_tokens`, no `temperature`, text taken from `content[].text`, `usage.input_tokens/output_tokens` fed into `addUsage`). Gemini has its own `generateContent` mapping. The dispatcher `callAI(provider, model, messages, temperature)` picks the entry by name; `modelFor(provider, feature, prefs)` picks the model (OpenAI has one per feature: translate / explain / reply; the others one per provider).
- **Model lists** — `TTA_LIST_MODELS` (extension pages only) fetches the provider's model list (`GET /v1/models` for OpenAI / Grok / DeepSeek / Custom / Anthropic, `v1beta/models` for Gemini, key in a header) via `MODEL_LIST_SOURCES`, and caches `{ models, at }` in `chrome.storage.local` under `tta:models:<provider>`. `DEFAULT_MODELS` / `RETIRED_MODELS` and the static `<option>`s stay as the fallback.
- **Model quirks** — `isReasoningModel()` (o-series, gpt-5+) drops `temperature`. If a provider still answers HTTP 400 mentioning `temperature`, `callAI` retries once without it. 400/404 about the model becomes a "model unavailable — pick another in options" error.
- **`aiFetch()`** — POST wrapper with an `AbortController` timeout (60 s by default, covers the body) and exponential backoff on 429, 5xx and network failures before a response. A timeout is never retried: the provider may already be billing the request. `raw: true` returns the `Response` (for streamed bodies); `signal` cancels the request and the body read, without retries.
- **Streaming** — optional provider hook: `buildRequest(apiKey, model, messages, temperature, { stream, prefs })` returns the request (`stream: true` → SSE response; `prefs` lets Custom build its URL), `parseStreamEvent(data) → { delta?, usage?, done? }` parses one SSE `data:` payload (throw on a provider error event). Implemented for the OpenAI-compatible family (`stream: true`, `stream_options.include_usage`, `[DONE]`) Gemini (`:streamGenerateContent?alt=sse`, cumulative `usageMetadata`, `thought` parts skipped) and Claude (Messages API events; input usage from `message_start`, output from `message_delta`, `thinking_delta` skipped). Usage from successive events is merged. `callAIStream()` reads the body with `readSse()` (`createSseParser()` handles chunk boundaries, CRLF split across chunks, multi-line `data`, UTF-8 split via `TextDecoder({stream})`), keeps the budget check / `addUsage` / keep-alive of `callAI`, aborts after 120 s without the first text or 30 s of silence after it, stops at the provider's last event even if the connection stays open, accepts a plain JSON response as a whole, and falls back to the non-streaming `callAI` (one chunk) when the provider has no hook or the streaming request gets HTTP 400/404 (temperature retry, model-unavailable error). `addUsage` calls are serialized so parallel drafts don't lose counts. Explain and Persona from my posts use `callAIStream` without `onDelta`: silence limits suit slow reasoning models better than one total timeout.
- **Language detection** — `detectLanguageLocal()` uses `chrome.i18n.detectLanguage` (local, free); the AI is asked only when Chrome isn't confident. `TTA_TRANSLATE_TWEET` returns `skipped: true` without an AI call when the tweet is already in the target language: Chrome says so and X's own tag (`payload.lang`), if there is one, agrees.
- **Usage and cost** (`checkBudget` / `addUsage` / `spendingReport`) — one record per local day, `usage:YYYY-MM-DD` in `chrome.storage.local`: `{ input, output, calls, models: { 'provider:model': { input, output, calls, exact? } } }`. `exact: { input, output, usd }` is the part whose cost the provider reported (0 for a local Custom server); the cost of the rest is worked out on display from `modelPrices` (user) or `MODEL_PRICES` (list prices, checked on `PRICES_CHECKED`). Records older than 90 days are deleted.
- **MCP client** — `mcpFetch` with 5-min in-memory cache; `mcpGetProfile`, `mcpGetRecentTweets`.
- **SW keep-alive** (`withKeepAlive`) — `chrome.runtime.getPlatformInfo` every 20 s while AI requests run.
- **Message handlers** (`handlers` object) — `TTA_GET_PREFS`, `TTA_DETECT_LANGUAGE`, `TTA_TRANSLATE_TWEET`, `TTA_EXPLAIN`, `TTA_GENERATE_REPLY`, `TTA_LIST_PERSONAS`, `TTA_VOICE_COLLECT` / `TTA_VOICE_BUILD`, `TTA_GET_USAGE` / `TTA_RESET_USAGE`, `TTA_TEST_KEY`, `TTA_HEALTH_CHECK`, `TTA_DIAG_REPORT`, `TTA_OPEN_SETTINGS`, `TTA_MCP_*`. Each handler is `async (msg, sender) => result`; the listener validates `sender` origin before dispatch. `TTA_GET_PREFS` strips API keys and the MCP token (`SECRET_PREF_KEYS`) unless the sender is an extension page. `TTA_PREFS_GET` / `TTA_PREFS_SET` / `TTA_STORAGE_STATUS` / `TTA_STORAGE_MODE` / `TTA_STORAGE_NOTICE_SEEN` serve the options page only.
- **Streaming port** (`chrome.runtime.onConnect`, port name `tta-stream`) — the in-page reply UI generates replies over a long-lived port instead of `sendMessage`. The sender is checked with the same `isAllowedSender` (rejected → `{ type: 'error', error: 'sender_not_allowed' }` + disconnect). One request per port: content posts `{ type: 'TTA_GENERATE_REPLY', payload, variants? }`; background answers `start { variants: N }`, then per draft `delta { index, text }` … `done { index, text }` or `error { index, error }`, then `end`. `N` = `variants` from the message or `prefs.replyVariants` (clamped 1–3); every draft is a separate parallel `callAIStream` call with its own budget check and usage. Disconnecting the port (Stop button, tab closed) aborts all provider requests. `TTA_GENERATE_REPLY` via `sendMessage` still works and returns the whole text.
- **Health check** — key + reachability only for providers selected in settings (plus reachability for any other configured key); X DOM probe runs on the active tab if it's X, otherwise on the most recently used x.com tab that Chrome hasn't put to sleep (`awakeXTabs()`: a script sent to a sleeping tab doesn't return until it wakes up); no such tab → warning, not failure.
  The DOM probe is `xDomProbe()` (also used by the nightly live selector canary); it counts articles resolved by level-1 selectors. The last result is kept in `chrome.storage.local.tta_last_health`.
- **Diagnostics report** (`TTA_DIAG_REPORT`, Options → Diagnostics → Export report) — versions, UA, locale, provider names, last health check, selector-health summary. Built from an allowlist of fields; error strings pass through `redact()` (known key values, key-like tokens, URLs). Never contains keys, MCP token/URL, page URLs or post text (`tests/diag-report.test.mjs`).

### Content script (`content_script.js`)

Injected on `x.com` / `twitter.com` at `document_start`. Runs only in the top frame (nested iframes skip `boot()`).

- **`boot()`** runs one full `scan()` and wires a `MutationObserver`. Mutations queue only the **added nodes**; `flushScan()` (debounced 200 ms) attaches UI to articles inside or around them. A full `scan()` runs on `popstate` / `navigatesuccess` / `visibilitychange`, or when more than 60 roots were added in one tick.
- **`scan()`** finds every `<article>` and DM composer and attaches UI (translate label, AI explain/reply submenu, compose box, etc). DM composer lookup in incremental mode runs only on message pages or when an input was added, so `selector health` isn't flooded with misses.
- **DOM lookups go through `window.TTASelectors`** — see `selectors.js`. Never embed `data-testid="…"` directly in this file.
- **AI calls** go to `background.js` via `chrome.runtime.sendMessage({ type: 'TTA_…' })`. The content script never talks to AI providers directly and never sees API keys.
- **Reply streaming** — AI Reply and the ✍️ custom prompt use `streamGenerateReply()` (port `tta-stream`, see above). Deltas are appended with `textContent` (never `innerHTML`) to the draft (`[data-tta-section="suggested-reply"]`); the ✍️ prompt always gives 1 draft, Esc stops it. A Stop button closes the port and keeps the partial text. With `N > 1` drafts, `buildVariantCards()` renders N cards streamed independently; clicking a finished card makes its text the draft that the Tweet button inserts. A port closed without `end` (service worker restart) shows an error.
- **Reply drafts** — `createDraft()` runs one draft area (under a tweet or in the DM prompt line). The draft, its earlier versions and the payload it came from live in a closure and are never read back from the DOM. Edits resend that payload with `refine: { kind: 'shorter' | 'sharper' | 'angle', draft }`; an error or an empty answer keeps the previous draft.
- **Inserting** — `openReplyBox()` creates `TTASelectors.replyBoxLookup(article)`, presses X's reply button and polls for ~3 s: a dialog that was not there before → the field X moved the cursor to → after ~1.5 s the inline box, only for the post the status page is about. `ttaInsertText()` pastes into contenteditable editors (Draft.js and Lexical own their DOM and break on `execCommand`) and uses `execCommand` for plain fields; on failure the text goes to the clipboard.
- **Reply payload** — `tweetPayload` (`type`: `original` | `quote` | `thread_reply` | `dm`), `instruction` (✍️ prompt, ≤ 2000 chars, its own system message; the user message in a DM), `tweetLang` (X's `lang`), `replyLanguage`, `refine`.
- **Translation cache** — `tta:tr:<target>:<text>` entries (`translationKey()`: the real target language, the first 512 characters, plus a hash of the rest for longer posts) `{ v, at }` in `chrome.storage.local`, pruned to the newest 2000 every 100 writes.
- **Reply tone** — the style select defaults to `prefs.replyStyle` (`formal`) and saves the user's choice via `TTA_SET_REPLY_STYLE` (background writes it to the active settings area).
- **Translation queue** — `requestTranslation()` runs at most `TRANSLATE_CONCURRENCY` (3) translations at once and shares one request between identical texts.
- **Auto-translate filter** — `attachToTweet()` takes the post language from `tweetLang(article)` (X's three-letter "no language" codes count as unknown) and asks `wantsAutoTranslate(lang, target, prefs)`. A skipped post gets 🌐 and no IntersectionObserver. If the language is unknown, `detectLangLocal()` decides when the post scrolls into view; if Chrome isn't confident, the post is translated.
- **Orphaned tabs** — after an extension update, reload or removal the old content script loses `chrome.runtime.id` and `chrome.*` calls throw. `orphaned()` checks for that in `flushScan()`, before translating and, via capture listeners on `document` (`OWN_CONTROLS`), on click / keydown / change in our controls (except Tweet / Insert: a finished draft needs nothing from the extension). It disconnects the page observer and shows the reload notice, whose texts are read at startup because `chrome.i18n` is gone by then.
- **Strings** — every user-visible string goes through `t(key, fallback)` (`_locales`); errors from background are shown with their reason (`failText`).
- **Emoji panels** — one shared capture-phase `click` listener on `document` closes open panels (no per-tweet listeners).

### `selectors.js`

`window.TTASelectors` is the only place that knows X's DOM. Each function tries:

1. `data-testid` (level 1 — precise, fragile),
2. ARIA / `lang` / `dir` attributes (level 2 — semantic),
3. structural CSS path (level 3 — last resort).

Every call records success level into a local ring buffer, persisted to `chrome.storage.local.tta_selector_health` for diagnostics. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md#dom-selectors-have-degraded) for how to read it.

### Options page (`options.html` + `options.js`)

Single page, no modules. Reads/writes settings via `storageGet` / `storageSet`, which call the background (`TTA_PREFS_GET` / `TTA_PREFS_SET`) so that routing to sync/local lives in one place; sync quota errors are shown as readable text. Key fields auto-test via `TTA_TEST_KEY` (`wireAutoTest`); for providers in `OPTIONAL_PROVIDER_ORIGINS` (DeepSeek, Anthropic) the first keystroke calls `chrome.permissions.request`. Custom requests exactly the origin of the typed base URL (`https://host/*`, or `http://localhost|127.0.0.1/*`) on **Test connection** / ↻. `setModelSelect()` keeps a saved model id that isn't in the dropdown instead of overwriting it. The ↻ buttons (`refreshModelList`) call `TTA_LIST_MODELS` and add fetched ids in a separate `<optgroup>`; cached lists are shown on load without network. UI text comes from `_locales/<lang>/messages.json` via `data-i18n*` attributes and `applyI18n()` on `DOMContentLoaded`.

Onboarding wizard (`#tta-onboarding`) overlays on first run if `onboardingDone` is unset.

### Dev tooling

- `dev-logger.js` — floating log overlay; opt-in via `chrome.storage.local.ttaDebugLogs` or unpacked dev build (no `update_url`).
- `profile-scraper.js` — follows the user between profiles through the Navigation API (`currententrychange`; fallback: `popstate` plus a URL check once a second), because a content script cannot see the page's own `history.pushState`. X changes the URL before it redraws the page, so data is stored in `chrome.storage.local.profileData` only once `TTASelectors.isProfileHeaderReady(handle)` confirms whose header it is. Missing fields are requested from the MCP gateway once per visit. Follower counts are parsed with the units `Intl` uses for the page language. Header lookups go through `TTASelectors.findProfileHeader` / `findFollowersLink` / `findFollowingLink` / `findProfileAvatar` / `findProfileBio`.
- `ad-blocker.js` — separate content script entry (after `selectors.js`); reads `chrome.storage.local.adBlockerEnabled` and removes promoted posts found by `TTASelectors.isPromotedPost` / `findPromotedContainers`. The whole page is checked on enable, mode change and navigation; in between, only the posts that changed, once per frame. Switched off, it keeps no observers, listeners or timers. X's own nodes are never removed, only hidden by styles: React breaks on missing nodes, and the label has to stay readable for the next check. "Chill mode" adds a cat picture from `i.pinimg.com` next to them. Debug logging is off (`DEBUG = false`).

### MCP gateway (optional, separate repo folder)

`tweai-mcp-server/` is a small Node service that wraps X's GraphQL endpoints with the user's X cookies. One X client (`x-client.js`) is shared by two front ends:

- `http.js` — Express HTTP gateway on `127.0.0.1` (default mode). The extension talks to it via `mcpFetch` when `prefs.mcpUrl` is set, using only `GET /profiles/:handle` and `GET /tweets/:handle/recent`. It requires a bearer token and answers CORS only for `chrome-extension://` origins.
- `mcp.js` — MCP server over stdio (`node server.js --stdio`, `@modelcontextprotocol/sdk`) with read-only tools `get_profile`, `get_recent_tweets`, `search_tweets` for agents such as Claude Desktop / Claude Code.

GraphQL query ids rotate, so `x-client.js` resolves them at startup (and again after a 400/404) from x.com's `main.<hash>.js` bundle, with built-in fallbacks and `X_QID_*` env overrides — see [its README](../tweai-mcp-server/README.md).

Deep context (`collectDeepContext` in `content_script.js`) gathers author tweets in this order: **author's replies in the current thread (status page) → MCP recent tweets (background-side cached) → DOM scan of the timeline**, plus the profile bio/followers cached by `profile-scraper.js` in `chrome.storage.local.profileData`.

The MCP server is excluded from the Chrome Web Store package — users who want it install it themselves.

## Data persistence

| Where | What |
|---|---|
| `chrome.storage.local` (always) + `chrome.storage.sync` (only with opt-in `syncSecrets`) | Secrets: every key in `SECRET_PREF_KEYS` (provider API keys, MCP token). With the opt-in, a sync value wins over local so key changes propagate between devices |
| `chrome.storage.sync` (default) or `chrome.storage.local` | Other user settings: models, providers per task, persona, reply tone (`replyStyle`), reply drafts per click (`replyVariants`), reply language (`replyLanguage`), custom personas, per-account rules, language, auto-translate languages (`autoTranslateMode`, `autoTranslateLangs`), budget, own model prices (`modelPrices`), MCP URL. Flag `settingsArea` (always in local) says which. `customPersonas` / `accountPreferences` larger than 8 KB are kept in local even in sync mode |
| `chrome.storage.local` (flags) | `settingsArea`, `syncSecrets` (unset = migration pending), `secretsStorageNotice` (one-time options notice) |
| `chrome.storage.local` | Translation cache (`tta:tr:*`, max 2000), token usage and cost per day (`usage:YYYY-MM-DD`, 90 days), profile cache, ad-blocker stats, dev-logger toggle, selector-health ring buffer |
| In-memory (SW) | MCP response cache (5 min TTL), active request counter |

## What lives off-disk

Nothing. There is no backend server, no telemetry, no analytics. The extension's only outbound calls are:

- The AI provider you chose (OpenAI / Grok / Gemini / DeepSeek / Anthropic, or the base URL you set for Custom),
- Google Translate (only if you enabled that path with a key),
- Your own MCP server (only if you configured `mcpUrl`),
- `i.pinimg.com` cat pictures (only if you enabled the ad blocker's chill mode).

If you see TweAI calling anything else in DevTools Network, that's a bug — please [file an issue](https://github.com/froggychips/tweai/issues).
