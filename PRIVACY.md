# Privacy Policy

**TweAI is bring-your-own-key (BYOK).** We do not run a backend, we do not collect telemetry, and we do not see your API keys, your prompts, or the AI responses.

## What is stored, and where

| Data                                                                                                                                                            | Where                                                                                                                                                                                                                     | Why                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Your API keys (OpenAI, Grok, Gemini, DeepSeek, Google Translate) and MCP token                                                                                  | `chrome.storage.local` (this device only). Also copied to `chrome.storage.sync` only if you turn on _Sync API keys across my Chrome profiles_                                                                             | Used by the extension's background service worker to call the provider on your behalf. Keys are not handed to the scripts running on x.com |
| Your preferences (models, providers per task, language, auto-translate languages, persona, tone, budget, your model prices, custom personas, per-account rules) | `chrome.storage.sync` (synced across your Chrome profile), or `chrome.storage.local` if you turned sync off. Custom personas / per-account rules larger than Chrome's 8 KB sync item limit stay in `chrome.storage.local` | Persist UI settings                                                                                                                        |
| Translation cache (last 2000 translations)                                                                                                                      | `chrome.storage.local`                                                                                                                                                                                                    | Avoid re-translating the same tweet                                                                                                        |
| Daily token usage and cost by model (kept for about 90 days), last viewed profile (bio, follower count), selector-health counters, ad-blocker stats             | `chrome.storage.local`                                                                                                                                                                                                    | Budget, Deep context, diagnostics                                                                                                          |

**API keys never sync by default.** They live in `chrome.storage.local` on this device. Options → **Where settings are stored** → _Sync API keys across my Chrome profiles_ (off by default) additionally copies them to `chrome.storage.sync`, i.e. to your Google account; turning it off deletes them from Chrome sync again. If you used TweAI before this option existed, your keys were already in Chrome sync: the update copies them to local storage and turns the option on so your other devices keep working — turn it off to remove them from sync.

Other settings live in `chrome.storage.sync` by default. To keep them on this device only, turn off _Sync settings through my Google account_: TweAI moves them to `chrome.storage.local` and deletes them from Chrome sync.

## What is sent off-device

When you trigger Translate, Explain, AI Reply, the Composer, Build persona, a key test, the health check or a model-list refresh (↻ in Options), the extension sends an HTTPS request **directly from your browser** to the provider you chose for that task:

- OpenAI — `https://api.openai.com/v1/chat/completions`
- Grok (xAI) — `https://api.x.ai/v1/chat/completions`
- Google Gemini — `https://generativelanguage.googleapis.com/v1beta/models/…:generateContent`
- DeepSeek — `https://api.deepseek.com/chat/completions`
- Anthropic Claude — `https://api.anthropic.com/v1/messages`
- Custom OpenAI-compatible provider — `<base URL you entered>/chat/completions` (e.g. OpenRouter, or Ollama / LM Studio on your own machine)
- Google Translate — `https://translation.googleapis.com/language/translate/v2` (only if you opted into it for translation)

The request contains the tweet text (and, with Deep context, the author's recent tweets / profile bio), your prompt, and your API key for that provider. Nothing passes through any server we control — there is no server we control.

Editing or translating a draft sends that draft too. For direct messages only the prompt you type (and the draft, when you edit it) is sent; the conversation is not read. If X's text field can't be filled, TweAI writes the reply to your clipboard; it never reads the clipboard.

Language detection for auto-translation is local: TweAI reads the `lang` attribute X puts on a post and otherwise asks Chrome (`chrome.i18n.detectLanguage`); neither sends anything. Posts recognised as being in your target language or in a language you excluded are not sent for automatic translation. Clicking 🌐 under a post translates it on request.

**Persona from my posts**: Collect reads up to 30 of your own posts from your open X profile tab into a text box; nothing leaves the browser at that point. Build persona sends the text in that box (up to 40 posts, about 12,000 characters) to the provider you use for replies. The posts are not stored; the persona you save may quote a few of them.

Other outbound requests, only if you enable the feature:

- **MCP gateway** — requests to the local URL you configured (e.g. `http://127.0.0.1:3847`). The gateway then calls X's API with your own X cookies.
- **Ad blocker "chill mode"** — replaces promoted posts with cat pictures loaded from `i.pinimg.com`.

## What we do not collect

- No analytics, no tracking pixels, no error reporting beacons.
- No cloud sync of prompts or replies.
- No user identifiers tied to your account.

## Removing data

Uninstalling the extension wipes `chrome.storage.local`. To clear synced settings immediately, click **Reset to defaults** in Options before uninstalling (or turn sync off, which removes settings and any synced API keys from Chrome sync).

## Contact

Open an issue: https://github.com/froggychips/tweai/issues
