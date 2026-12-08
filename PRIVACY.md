# Privacy Policy

**TweAI is bring-your-own-key (BYOK).** We do not run a backend, we do not collect telemetry, and we do not see your API keys, your prompts, or the AI responses.

## What is stored, and where

| Data | Where | Why |
|---|---|---|
| Your API keys (OpenAI, Grok, Gemini, DeepSeek, Google Translate) and MCP token | `chrome.storage.sync` (synced across your Chrome profile), or `chrome.storage.local` if you turned sync off | Used by the extension's background service worker to call the provider on your behalf. Keys are not handed to the scripts running on x.com |
| Your preferences (models, providers per task, language, persona, tone, budget) | same place as the keys | Persist UI settings |
| Translation cache (last 2000 translations) | `chrome.storage.local` | Avoid re-translating the same tweet |
| Daily token usage, last viewed profile (bio, follower count), selector-health counters, ad-blocker stats | `chrome.storage.local` | Budget, Deep context, diagnostics |

By default settings (including API keys) live in `chrome.storage.sync` and are synced through your Google account. To keep them on this device only, turn off Options → **Where settings are stored** → *Sync settings and API keys through my Google account*: TweAI moves them to `chrome.storage.local` and deletes them from Chrome sync.

## What is sent off-device

When you trigger Translate, Explain, AI Reply, the Composer, a key test, the health check or a model-list refresh (↻ in Options), the extension sends an HTTPS request **directly from your browser** to the provider you chose for that task:

- OpenAI — `https://api.openai.com/v1/chat/completions`
- Grok (xAI) — `https://api.x.ai/v1/chat/completions`
- Google Gemini — `https://generativelanguage.googleapis.com/v1beta/models/…:generateContent`
- DeepSeek — `https://api.deepseek.com/chat/completions`
- Anthropic Claude — `https://api.anthropic.com/v1/messages`
- Custom OpenAI-compatible provider — `<base URL you entered>/chat/completions` (e.g. OpenRouter, or Ollama / LM Studio on your own machine)
- Google Translate — `https://translation.googleapis.com/language/translate/v2` (only if you opted into it for translation)

The request contains the tweet text (and, with Deep context, the author's recent tweets / profile bio), your prompt, and your API key for that provider. Nothing passes through any server we control — there is no server we control.

Language detection for translation runs locally in Chrome (`chrome.i18n.detectLanguage`); it sends nothing.

Other outbound requests, only if you enable the feature:

- **MCP gateway** — requests to the local URL you configured (e.g. `http://127.0.0.1:3847`). The gateway then calls X's API with your own X cookies.
- **Ad blocker "chill mode"** — replaces promoted posts with cat pictures loaded from `i.pinimg.com`.

## What we do not collect

- No analytics, no tracking pixels, no error reporting beacons.
- No cloud sync of prompts or replies.
- No user identifiers tied to your account.

## Removing data

Uninstalling the extension wipes `chrome.storage.local`. To clear synced settings immediately, click **Reset to defaults** in Options before uninstalling (or turn sync off, which removes them from Chrome sync).

## Contact

Open an issue: https://github.com/froggychips/tweai/issues
