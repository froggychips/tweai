# Troubleshooting

If TweAI suddenly stops working, walk through these in order. Most issues fall into one of three buckets: **X changed its DOM**, **API key issue**, or **the service worker fell asleep**.

## First aid: Run health check

`chrome://extensions` → TweAI → Details → Extension options → scroll to **Diagnostics** → **Run health check**. It checks that the providers you selected for translate / explain / reply have a key, probes every configured key, and inspects X's page on your open x.com tab. If everything is green here but the UI on x.com is dead, jump to "DOM selectors have degraded" below.

Reading the result:

- ✅ passed, ❌ failed, ⚠️ warning. On some systems the emoji render as empty boxes — the line colour still tells you: green = passed.
- `⚠️ X / Twitter tab — no x.com tab, or Chrome has put it to sleep` is not an error: open x.com (timeline loaded) in any tab and run the check again to test page selectors.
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

- If this is your repo: update the relevant `find*` function in `selectors.js`, add a new fallback strategy at level 2 or 3, update the snapshots in `tests/fixtures/x/` and run `npm run test:e2e`.
- Ads are not hidden? The `promotedPost` counter shows how ads were recognised: `l1` is X's markup (`PROMOTED_WRAPPER`, `PROMOTED_SIGNS`), `l2` the label in the post header (`PROMOTED_LABELS`), `l3` a class name. Misses are not recorded, since most posts are not ads. Copy new label words from X's string catalogs, not from a dictionary.
- If you're a user: open a [GitHub issue](https://github.com/froggychips/tweai/issues) with the diagnostics report (see [How do I file a useful bug report](#how-do-i-file-a-useful-bug-report)) — it includes the selector statistics.

## Selector canary

X DOM breakage is caught by `.github/workflows/canary.yml`:

- **Fixtures** (every PR touching the extension's files or `tests/e2e`, and nightly): `npm run test:e2e` loads the extension into headless Chromium and runs it on saved X pages (`tests/fixtures/x/`), as is and with `data-testid` / `lang` stripped, so the level 2/3 fallbacks stay working. No network, no keys.
- **Live** (nightly, optional): opens the real `https://x.com/home` with a throwaway account, runs the same DOM probe as **Run health check** and fails if the level-1 (`data-testid`) hit rate drops below `CANARY_MIN_L1` (repository variable, default `0.75`). On failure it opens an issue labelled `selectors-broken`, or comments on the open one. The report contains only counts — no post text, handles or URLs. If the `X_STORAGE_STATE` secret doesn't exist, the job is skipped.

### Creating the `X_STORAGE_STATE` secret

Use a **throwaway X account** created for this purpose only — never your main account. The secret is a full login session: anyone with repository admin access, or a malicious workflow change, could use it.

1. Create a new X account, follow a dozen active accounts so `/home` has posts. Don't link a phone number or payment method you care about.
2. Save its session with Playwright on your machine:

   ```bash
   npx playwright open --save-storage=x-state.json https://x.com/login
   ```

   Log in in the window that opens, wait until the home timeline loads, close the window.
3. Add it as a secret (base64, one line):

   ```bash
   base64 < x-state.json | tr -d '\n' | gh secret set X_STORAGE_STATE --repo froggychips/tweai
   rm x-state.json
   ```

4. Run **Actions → Selector canary → Run workflow** to check. Optionally set the threshold: `gh variable set CANARY_MIN_L1 --body 0.8`.

The session expires after some weeks or when X asks for a re-login; the issue then says "storage state is no longer logged in" — repeat steps 2–3. To turn the live job off, delete the secret.

To run it locally: `X_STORAGE_STATE_PATH=x-state.json npm run test:e2e:live` (add `HEADED=1` to watch).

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

- While AI calls run, TweAI keeps the service worker alive with an extension API call every 20 s. If you still see this, check `chrome://serviceworker-internals/` — find the TweAI worker and look at the "Status".

## Rate-limit (429) errors

`aiFetch` retries 429/5xx automatically twice with exponential backoff (~400ms → 1.6s). Timeouts are not retried: the provider may already be billing the request. If you're consistently hitting 429:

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

1. Open x.com in a tab (so the check can probe the page), then Options → Advanced settings → For developers → Diagnostics → **Run health check**.
2. Click **Export report for an issue**. The report is copied to the clipboard and downloaded as `tweai-report-<date>.md`.
3. Open a [bug report](https://github.com/froggychips/tweai/issues/new?template=bug_report.yml) and paste the report.

The report contains: TweAI version, browser user agent, UI locale, settings storage (sync / local), which provider does translate / explain / reply and which providers have a key (names only), model ids, whether MCP is configured, the last health-check result and selector statistics (hits per selector per level). It never contains API keys, the MCP token or URL, page URLs or post text; error messages are scrubbed of anything that looks like a key or URL. Read it before posting anyway.

Also useful: steps to reproduce and DevTools Console output (filter to "TweAI" or "TTA").
