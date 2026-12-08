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
   └──────────────────┘
```

## Components

### Service worker (`background.js`)

- **Settings store** (`baseDefaults`, `getPrefs` / `setPrefs`). Settings live in `chrome.storage.sync` by default or in `chrome.storage.local` when `chrome.storage.local.settingsArea === 'local'` (a per-device flag set from Options). Default model ids live in `DEFAULT_MODELS`.
- **Model migration** — on `runtime.onInstalled` with `reason: 'update'`, stored model ids listed in `RETIRED_MODELS` (shut down by the provider) are replaced with the documented successor. Custom model ids are left alone.
- **Persona prompts** (`PERSONAS` constant, 8 built-in + `customPersonas` from settings).
- **Provider registry** — `PROVIDERS = { openai, grok, deepseek, gemini }`. Each entry has `keyField`, `label`, `buildRequest`, `parseResponse`. OpenAI, Grok and DeepSeek share the chat-completions wire format and are built by `openAICompatible(url, keyField, label)`; Gemini has its own `generateContent` mapping. The dispatcher `callAI(provider, model, messages, temperature)` picks the entry by name; `modelFor(provider, feature, prefs)` picks the model (OpenAI has one per feature: translate / explain / reply; the others one per provider).
- **Model quirks** — `isReasoningModel()` (o-series, gpt-5+) drops `temperature`. If a provider still answers HTTP 400 mentioning `temperature`, `callAI` retries once without it. 400/404 about the model becomes a "model unavailable — pick another in options" error.
- **`aiFetch()`** — fetch wrapper with `AbortController` timeout (30s default) + exponential backoff retry on 429/5xx. `raw: true` returns the `Response` (for streamed bodies); `signal` cancels the request and the body read, without retries.
- **Streaming** — optional provider hook: `buildRequest(apiKey, model, messages, temperature, { stream: true })` returns the streaming request, `parseStreamEvent(data) → { delta?, usage?, done? }` parses one SSE `data:` payload (throw on a provider error event). Implemented for the OpenAI-compatible family (`stream: true`, `stream_options.include_usage`, `[DONE]`) and Gemini (`:streamGenerateContent?alt=sse`, cumulative `usageMetadata`, `thought` parts skipped). `callAIStream()` reads the body with `readSse()` (`createSseParser()` handles chunk boundaries, CRLF split across chunks, multi-line `data`, UTF-8 split via `TextDecoder({stream})`), keeps the budget check / `addUsage` / in-flight tracking of `callAI`, aborts after 30 s without a chunk, and falls back to the non-streaming `callAI` (one chunk) when the provider has no hook or the streaming request gets HTTP 400/404 (temperature retry, model-unavailable error). `addUsage` calls are serialized so parallel drafts don't lose counts.
- **Language detection** — `detectLanguageLocal()` uses `chrome.i18n.detectLanguage` (local, free); the AI is asked only when Chrome isn't confident. `TTA_TRANSLATE_TWEET` returns `skipped: true` without an AI call when the tweet is already in the target language.
- **Token budgeting** (`checkBudget` / `addUsage`) — daily quota stored under `usage:YYYY-MM-DD` (user's local date) in `chrome.storage.local`.
- **MCP client** — `mcpFetch` with 5-min in-memory cache; `mcpGetProfile`, `mcpGetRecentTweets`.
- **SW keep-alive** — `chrome.alarms` registered while `inflightCount > 0`; `chrome.storage.session.tta_inflight_requests` tracks pending calls for restart visibility.
- **Message handlers** (`handlers` object) — `TTA_GET_PREFS`, `TTA_DETECT_LANGUAGE`, `TTA_TRANSLATE_TWEET`, `TTA_EXPLAIN`, `TTA_GENERATE_REPLY`, `TTA_LIST_PERSONAS`, `TTA_GET_USAGE` / `TTA_RESET_USAGE`, `TTA_TEST_KEY`, `TTA_HEALTH_CHECK`, `TTA_OPEN_SETTINGS`, `TTA_MCP_*`. Each handler is `async (msg, sender) => result`; the listener validates `sender` origin before dispatch. `TTA_GET_PREFS` strips API keys and the MCP token (`SECRET_PREF_KEYS`) when the sender is a tab.
- **Streaming port** (`chrome.runtime.onConnect`, port name `tta-stream`) — the in-page reply UI generates replies over a long-lived port instead of `sendMessage`. The sender is checked with the same `isAllowedSender` (rejected → `{ type: 'error', error: 'sender_not_allowed' }` + disconnect). One request per port: content posts `{ type: 'TTA_GENERATE_REPLY', payload, variants? }`; background answers `start { variants: N }`, then per draft `delta { index, text }` … `done { index, text }` or `error { index, error }`, then `end`. `N` = `variants` from the message or `prefs.replyVariants` (clamped 1–3); every draft is a separate parallel `callAIStream` call with its own budget check and usage. Disconnecting the port (Stop button, tab closed) aborts all provider requests. `TTA_GENERATE_REPLY` via `sendMessage` still works and returns the whole text.
- **Health check** — key + reachability only for providers selected in settings (plus reachability for any other configured key); X DOM probe runs on the active tab if it's X, otherwise on the most recently used open x.com tab; no X tab → warning, not failure.

### Content script (`content_script.js`)

Injected on `x.com` / `twitter.com` at `document_start`. Runs only in the top frame (nested iframes skip `boot()`).

- **`boot()`** runs one full `scan()` and wires a `MutationObserver`. Mutations queue only the **added nodes**; `flushScan()` (debounced 200 ms) attaches UI to articles inside or around them. A full `scan()` runs on `popstate` / `navigatesuccess` / `visibilitychange`, or when more than 60 roots were added in one tick.
- **`scan()`** finds every `<article>` and DM composer and attaches UI (translate label, AI explain/reply submenu, compose box, etc). DM composer lookup in incremental mode runs only on message pages or when an input was added, so `selector health` isn't flooded with misses.
- **DOM lookups go through `window.TTASelectors`** — see `selectors.js`. Never embed `data-testid="…"` directly in this file.
- **AI calls** go to `background.js` via `chrome.runtime.sendMessage({ type: 'TTA_…' })`. The content script never talks to AI providers directly and never sees API keys.
- **Reply streaming** — AI Reply and the ✍️ custom prompt use `streamGenerateReply()` (port `tta-stream`, see above). Deltas are appended with `textContent` (never `innerHTML`) to the draft (`[data-tta-section="suggested-reply"]`) or, for ✍️, the prompt box (always 1 draft; Esc stops). A Stop button closes the port and keeps the partial text. With `N > 1` drafts, `buildVariantCards()` renders N cards streamed independently; clicking a finished card copies its text into the draft that the Tweet button inserts. A port closed without `end` (service worker restart) shows an error.
- **Translation cache** — `tta:tr:<target>:<text>` entries `{ v, at }` in `chrome.storage.local`, pruned to the newest 2000 every 100 writes.
- **Reply tone** — the style select defaults to `prefs.replyStyle` (`formal`) and saves the user's choice via `TTA_SET_REPLY_STYLE` (background writes it to the active settings area).
- **Translation queue** — `requestTranslation()` runs at most `TRANSLATE_CONCURRENCY` (3) translations at once and shares one request between identical texts.
- **Strings** — every user-visible string goes through `t(key, fallback)` (`_locales`); errors from background are shown with their reason (`failText`).
- **Emoji panels** — one shared capture-phase `click` listener on `document` closes open panels (no per-tweet listeners).

### `selectors.js`

`window.TTASelectors` is the only place that knows X's DOM. Each function tries:

1. `data-testid` (level 1 — precise, fragile),
2. ARIA / `lang` / `dir` attributes (level 2 — semantic),
3. structural CSS path (level 3 — last resort).

Every call records success level into a local ring buffer, persisted to `chrome.storage.local.tta_selector_health` for diagnostics. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md#dom-selectors-have-degraded) for how to read it.

### Options page (`options.html` + `options.js`)

Single page, no modules. Reads/writes `chrome.storage.sync` via `storageGet` / `storageSet`. Key fields auto-test via `TTA_TEST_KEY` (`wireAutoTest`); for providers in `OPTIONAL_PROVIDER_ORIGINS` (DeepSeek) the first keystroke calls `chrome.permissions.request`. `setModelSelect()` keeps a saved model id that isn't in the dropdown instead of overwriting it. UI text comes from `_locales/<lang>/messages.json` via `data-i18n*` attributes and `applyI18n()` on `DOMContentLoaded`.

Onboarding wizard (`#tta-onboarding`) overlays on first run if `onboardingDone` is unset.

### Dev tooling

- `dev-logger.js` — floating log overlay; opt-in via `chrome.storage.local.ttaDebugLogs` or unpacked dev build (no `update_url`).
- `profile-scraper.js` — listens for `history.pushState` to detect profile navigation, scrapes basic data, stores in `chrome.storage.local.profileData`.
- `ad-blocker.js` — separate content script entry; reads `chrome.storage.local.adBlockerEnabled` and removes promoted posts. "Chill mode" swaps them for cat pictures from `i.pinimg.com`. Debug logging is off (`DEBUG = false`).

### MCP gateway (optional, separate repo folder)

`tweai-mcp-server/` is a tiny Node + Express service that wraps X's GraphQL endpoints with the user's X cookies. The extension talks to it via `mcpFetch` when `prefs.mcpUrl` is set. It requires a bearer token and answers CORS only for `chrome-extension://` origins — see [its README](../tweai-mcp-server/README.md).

Deep context (`collectDeepContext` in `content_script.js`) gathers author tweets in this order: **author's replies in the current thread (status page) → MCP recent tweets (background-side cached) → DOM scan of the timeline**, plus the profile bio/followers cached by `profile-scraper.js` in `chrome.storage.local.profileData`.

The MCP server is excluded from the Chrome Web Store package — users who want it install it themselves.

## Data persistence

| Where | What |
|---|---|
| `chrome.storage.sync` (default) or `chrome.storage.local` | User settings: API keys, models, providers per task, persona, reply tone (`replyStyle`), reply drafts per click (`replyVariants`), custom personas, language, budget, MCP URL + token. Flag `settingsArea` (always in local) says which |
| `chrome.storage.local` | Translation cache (`tta:tr:*`, max 2000), token usage per day (`usage:YYYY-MM-DD`), profile cache, ad-blocker stats, dev-logger toggle, selector-health ring buffer |
| `chrome.storage.session` | In-flight request tracker (cleared on SW restart) |
| In-memory (SW) | MCP response cache (5 min TTL), inflight counter |

## What lives off-disk

Nothing. There is no backend server, no telemetry, no analytics. The extension's only outbound calls are:

- The AI provider you chose (OpenAI / Grok / Gemini / DeepSeek),
- Google Translate (only if you enabled that path with a key),
- Your own MCP server (only if you configured `mcpUrl`),
- `i.pinimg.com` cat pictures (only if you enabled the ad blocker's chill mode).

If you see TweAI calling anything else in DevTools Network, that's a bug — please [file an issue](https://github.com/froggychips/tweai/issues).
