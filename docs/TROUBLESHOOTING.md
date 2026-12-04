# Troubleshooting

If TweAI suddenly stops working, walk through these in order. Most issues fall into one of three buckets: **X changed its DOM**, **API key issue**, or **the service worker fell asleep**.

## First aid: Run health check

`chrome://extensions` → TweAI → Details → Extension options → scroll to **Diagnostics** → **Run health check**. It checks that the providers you selected for translate / explain / reply have a key, probes every configured key, and inspects X's page on your open x.com tab. If everything is green here but the UI on x.com is dead, jump to "DOM selectors have degraded" below.

Reading the result:

- ✅ passed, ❌ failed, ⚠️ warning. On some systems the emoji render as empty boxes — the line colour still tells you: green = passed.
- `⚠️ X / Twitter tab — no open x.com tab` is not an error: open x.com (timeline loaded) in any tab and run the check again to test page selectors.
- `❌ <Provider> key configured` means a task is routed to a provider without a key. Add the key or change **Who does what**.

## TweAI's buttons don't appear on x.com

1. **Check the URL.** TweAI matches `https://x.com/*`, `https://*.x.com/*`, `https://twitter.com/*`. If you're on a subdomain that isn't whitelisted, nothing will inject.
2. **Reload the tab.** Content scripts don't retroactively inject into already-open tabs after an extension update.
3. **Top-frame guard.** Since v1.8.1, TweAI runs only in the top frame. If x.com is somehow embedded in an iframe (unusual), TweAI won't load there.
4. **DOM selectors have degraded.** See below.

## DOM selectors have degraded

X periodically renames `data-testid` attributes. TweAI has fallback strategies (semantic and structural) but they're noisier and may still miss.

**Diagnose:**

1. Open DevTools on `x.com`.
2. In the console: `chrome.storage.local.get('tta_selector_health', console.log)`.
3. You'll see counts like `tweetText: { l1: 200, l2: 0, l3: 0, miss: 0 }`. Healthy state is `l1 >> 0` everywhere. If you see `miss > 0` on a key consistently, that selector strategy is failing.

**Fix:**

- If this is your repo: update the relevant `find*` function in `selectors.js`, add a new fallback strategy at level 2 or 3.
- If you're a user: open a [GitHub issue](https://github.com/froggychips/tweai/issues) with the output of the `tta_selector_health` dump.

## "Daily token budget exceeded"

You hit the daily cap configured in Options → Advanced → Spending limit.

- Reset the counter: Options → Spending limit → **Reset counter**.
- Or raise the limit (or set it to `0` for unlimited).

## API key looks invalid / 401 errors

- **OpenAI**: keys start with `sk-`. Generate at [platform.openai.com/api-keys](https://platform.openai.com/api-keys).
- **Grok (xAI)**: keys start with `xai-`. Generate at [console.x.ai](https://console.x.ai).
- **Gemini**: keys start with `AIza…`. Generate at [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey).
- **DeepSeek**: keys start with `sk-`. Generate at [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys). When you paste the key, Chrome asks for permission to access `api.deepseek.com` — accept it, otherwise the test shows "Access to the provider API was not granted".

Keys are tested automatically as you type in Options → Provider card → Configure.

## "model … is unavailable — pick another one in TweAI options"

The provider no longer serves the selected model (models get retired every few months). Open Options → Provider card → Configure and pick another model for that provider. On update TweAI migrates known retired models automatically (e.g. `gemini-2.0-flash`, `gpt-5`, `grok-3-mini`), but a custom model id is left as is.

## Service worker dies during long requests

Symptom: a slow AI request (>30s) sometimes returns `Generation failed` silently.

- Since v1.8.1+, TweAI uses `chrome.alarms` to keep the service worker alive while AI calls are in-flight. If you still see this, check `chrome://serviceworker-internals/` — find the TweAI worker and look at the "Status".
- A failed alarm-keepalive in Chrome is usually a deeper Chrome bug; retry the request once.

## Rate-limit (429) errors

`aiFetch` retries 429/5xx automatically twice with exponential backoff (~400ms → 1.6s). If you're consistently hitting 429:

- Check provider quota dashboard.
- For Gemini's free tier, requests per minute are throttled too — auto-translate of the whole timeline can burst. Tweets already in your language are not sent for translation, which helps.

## MCP gateway shows offline

- Options → Advanced → For developers → MCP Gateway → **Test**.
- Confirm `mcpUrl` matches what your local MCP server is listening on (default `http://127.0.0.1:3847`).
- **Token**: since 1.9.1 the gateway always requires one. If you started it without `MCP_TOKEN`, it printed a random token at startup — paste that into Options → MCP → Token (it changes on every restart; set `MCP_TOKEN` to keep it stable). A wrong token shows up as `MCP_UNAUTHORIZED` / offline.
- The gateway only answers requests coming from the extension (`chrome-extension://` origin). Calling it from a regular web page returns 403 by design; `curl` without an `Origin` header works with the token.
- Data endpoints failing with `MCP_UNAUTHORIZED` while `/status` works usually means your X cookies (`TWITTER_CT0` / `TWITTER_AUTH_TOKEN`) expired. See [`tweai-mcp-server/README.md`](../tweai-mcp-server/README.md).

## Some tweets aren't translated

Tweets that Chrome detects as already being in your target language are skipped on purpose (no AI call). Very short or mixed-language tweets can be misdetected; click 🌐 to translate one manually when auto-translate is off.

## Translation appears in the wrong language

- Options → Translate tweets → **Translate to**. `Browser language (auto)` resolves to your Chrome UI language; pick an explicit target if you've set Chrome to a language you don't read.

## Save shows "Not saved" / custom persona isn't saved

Chrome sync allows 8 KB per item and ~100 KB in total; a few long custom personas can exceed it, and Options then shows Chrome's error under **Where settings are stored**. Turn off *Sync settings and API keys through my Google account* — settings move to local storage, which has no such limit.

## How do I file a useful bug report

Run health check, capture its output, and include:

- Chrome version (`chrome://version`)
- TweAI version (manifest.json or extensions page)
- Steps to reproduce
- DevTools Console output (filter to "TweAI" or "TTA")
- `chrome.storage.local.get('tta_selector_health', console.log)` dump if X UI looks broken
