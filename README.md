# TweAI — AI Reply Assistant for X (Twitter)

> Open-source Chrome extension that drafts AI replies on X / Twitter in your own voice, with personas, multilingual support, and your own OpenAI, Grok, Gemini, DeepSeek or Claude key — or any OpenAI-compatible endpoint, including a local model. **No subscription. No backend. Your key, your data.**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest_V3-yellow.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![BYOK](https://img.shields.io/badge/auth-BYOK-success.svg)](#privacy)

![TweAI demo](docs/demo.gif)

---

## Why I built this

2025. I was in Bangkok, my Thai was bad, and X's auto-translate would either
      break the page or render slang as nonsense. I wanted to read the timeline and
      reply like a human, not like Google Translate having a stroke. So TweAI started
      as a personal translator with persona-aware replies — long before X shipped
      the neural one.

Personas, flirt mode, deep author context, the careful work on prompt-injection
defence — all of that is here because the original use case was actual human
conversation across a language gap, not "scaling thought leadership." The
extension was always for one person; it's just open-source now in case you have
the same problem.

---

## Features

- ✍️ **AI Reply with personas** — 8 built-in personas (Founder, Engineer, AI Researcher, Casual Tech, Skeptic, Diplomat, Flirt, Troll) plus your own custom personas with arbitrary system prompts. Tone (formal / casual / flirt) defaults to formal and remembers your last choice.
- ⚡ **Streaming replies & multiple drafts** — the reply appears word by word as the model writes it, with a Stop button; optionally generate 2–3 drafts at once (Options → AI Assistant) and click the one you like to use it.
- 🪪 **Per-account memory** — different default persona depending on which X account is active in the tab.
- 🤖 **Explain any tweet** — 2–3 bullet summary: gist, tone, context.
- 🌐 **Auto-translate the timeline** — lazy via IntersectionObserver, at most 3 requests at a time; tweets already in your language are skipped (language is detected locally by Chrome, no API call); translations are cached locally (last 2000).
- 🎯 **Deep context** — optionally include the author's recent tweets (their replies in the current thread on a status page) so the reply matches the conversation.
- 💬 **DM composer** — same prompt + Tweet flow for direct messages.
- 🧠 **AI providers** — OpenAI, Grok (xAI), Google Gemini, DeepSeek, Anthropic Claude, plus any **OpenAI-compatible** endpoint (OpenRouter, local Ollama / LM Studio). Pick a provider per task: translate, explain, reply. The ↻ button next to a model list loads the provider's current models.
- 💸 **Token budget** — daily soft-limit on input + output tokens (resets at your local midnight); blocks API calls when exceeded.
- 🩺 **Diagnostics** — one-click health check verifies keys of the providers you use, their connectivity, and that X DOM selectors still match on your open x.com tab.
- 🔑 **BYOK** — your own API keys, stored in Chrome. Nothing transits a server we control.
- 🌍 **Multilingual** — UI (options and in-page buttons, statuses, persona names) in English/Russian; replies in any of 12 languages or matching the source tweet.

## Install

### From source (recommended while in beta)

```bash
git clone https://github.com/froggychips/tweai.git
```

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right)
3. Click **Load unpacked** and select the cloned `tweai` directory

To update later: `git pull`, then click the reload ↻ icon on the TweAI card in `chrome://extensions` and reload your x.com tabs.

### From the Chrome Web Store

_Coming soon. The extension is currently in beta — install from source above._

## Configure

1. After loading the extension, open its **Options**. On first run an onboarding wizard asks for a provider, a key and a target language.
2. Paste a key for at least one provider:

   | Provider                   | Key looks like | Get one                                                                                                                                |
   | -------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
   | OpenAI                     | `sk-…`         | [platform.openai.com/api-keys](https://platform.openai.com/api-keys)                                                                   |
   | Grok (xAI)                 | `xai-…`        | [console.x.ai](https://console.x.ai)                                                                                                   |
   | Gemini                     | `AIza…`        | [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey)                                                               |
   | DeepSeek                   | `sk-…`         | [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys)                                                               |
   | Anthropic Claude           | `sk-ant-…`     | [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys)                                                         |
   | Custom (OpenAI-compatible) | optional       | base URL + model id, e.g. `https://openrouter.ai/api/v1`, `http://localhost:11434/v1` (Ollama), `http://localhost:1234/v1` (LM Studio) |

   The key is tested automatically as you type (Custom: **Test connection** button). For DeepSeek and Claude, Chrome asks once for permission to reach `api.deepseek.com` / `api.anthropic.com`; for Custom, it asks for the one address you entered. Ollama rejects requests from extensions unless started with `OLLAMA_ORIGINS=chrome-extension://*`; in LM Studio enable CORS in the server settings.

3. Optionally:
   - In **Who does what**, choose a provider per task (translate / explain / reply).
   - Pick models. Defaults: OpenAI `gpt-6-luna` (translate) and `gpt-6.2-sol` (explain, reply), Grok `grok-4.3`, Gemini `gemini-3.5-flash-lite`, DeepSeek `deepseek-flash`, Claude `claude-haiku-5-5`. Click **↻** next to a model list to load the provider's current models (cached locally); a saved model id that isn't listed is kept.
   - Set a **default persona** and a **default reply language** (or `auto` to match your browser).
   - Switch translation to the **Google Translate API** if you have a key (cheaper for high-volume timeline translation).
4. Click **Save**.

## Usage

| Trigger                                  | What it does                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Open `x.com` or `twitter.com`            | Auto-translates each tweet as it scrolls into view (toggleable in options)                          |
| Click **🤖 Explain** under any tweet     | Renders a 2–3 bullet AI analysis                                                                    |
| Click **AI Reply** with style + persona  | Generates a draft reply matching the chosen voice                                                   |
| Toggle **Deep** before AI Reply          | Includes the author's recent tweets as context                                                      |
| Click **✍️**, type a prompt, press Enter | Sends a custom prompt to the AI for a tailored draft                                                |
| Click **Tweet**                          | Translates the draft into the source tweet's language, opens the native reply box, inserts the text |

## Permissions, in plain words

| Permission                  | What it's actually for                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                   | Save your API keys, preferences, custom personas, per-account rules, translation cache. API keys stay on this device (`chrome.storage.local`) unless you opt in to _Sync API keys across my Chrome profiles_; other settings sync through your Google account by default, and Options → **Where settings are stored** keeps them on this device only.                            |
| `scripting`, `activeTab`    | Inject the in-page UI; the health check reads X's DOM on your open x.com tab.                                                                                                                                                                                                                                                                                                    |
| `tabs`                      | Find your open x.com tab for the health check; open the options page.                                                                                                                                                                                                                                                                                                            |
| `webNavigation`             | Detect SPA navigation on x.com so the UI survives client-side routing.                                                                                                                                                                                                                                                                                                           |
| `alarms`                    | Keep the service worker alive during long AI requests.                                                                                                                                                                                                                                                                                                                           |
| `host_permissions`          | `api.openai.com`, `api.x.ai`, `generativelanguage.googleapis.com`, `x.com`, `twitter.com`.                                                                                                                                                                                                                                                                                       |
| `optional_host_permissions` | Nothing here is granted at install. `api.deepseek.com` / `api.anthropic.com` — asked when you add a DeepSeek / Claude key. `https://*/*` — only so the Custom provider can ask for **the one origin you type** (e.g. `https://openrouter.ai/*`); TweAI never requests the whole pattern. `127.0.0.1` / `localhost` — MCP gateway and local Custom providers (Ollama, LM Studio). |

## MCP server (optional)

`tweai-mcp-server/` is a small local Node service that reads X profiles, recent tweets and search results from X's API with your X cookies. It runs in two modes:

- `node server.js --stdio` — a real MCP server (tools `get_profile`, `get_recent_tweets`, `search_tweets`) for Claude Desktop, Claude Code or any MCP client.
- `node server.js` — the HTTP gateway TweAI uses for Deep context, so it keeps working when X changes its page markup.

It is not part of the Chrome Web Store package. Setup, Claude Code / Claude Desktop config and security notes: [`tweai-mcp-server/README.md`](tweai-mcp-server/README.md).

## Privacy

TweAI is **bring-your-own-key**. There is no backend. Your API key, your prompts, and the AI responses never pass through any server we control. See [`PRIVACY.md`](PRIVACY.md) for the full breakdown.

## Security

The extension wraps tweet text in delimiters and explicitly instructs the model to treat it as data, not instructions, defending against the most common prompt-injection attacks. To report a vulnerability, open a [private security advisory](https://github.com/froggychips/tweai/security/advisories/new). See [`SECURITY.md`](SECURITY.md).

## Roadmap

- [x] Personas (Tech creator preset)
- [x] BYOK + privacy-first
- [x] Prompt-injection hardening
- [x] Custom persona editor (write your own system prompt)
- [x] Per-account persona memory (different voice on different X accounts)
- [x] Token-budget and daily limits in Options
- [x] Health-check (verify selectors and provider connectivity)
- [x] DeepSeek provider
- [ ] Chrome Web Store publication
- [ ] Cloud-tier (24/7 monitoring, lead-gen pipeline) — for B2B; explicitly opt-in

## Releasing

```bash
npm install
npm run lint
npm run format
npm test
npm run package          # → dist/ + tweai-v<version>.zip
```

`tools/build.mjs` builds the CWS-ready zip with the right inclusions (no `tweai-mcp-server/`, no `docs/`). The same script runs in [`.github/workflows/release.yml`](.github/workflows/release.yml) — pushing a `v*` tag uploads a GitHub release with the zip attached automatically.

CWS submission checklist: [`docs/CWS_REVIEW.md`](docs/CWS_REVIEW.md). Launch-day copy: [`docs/LAUNCH.md`](docs/LAUNCH.md). Demo GIF: [`docs/RECORDING.md`](docs/RECORDING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for project layout, local dev, and PR conventions. Architecture overview lives in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). If something on x.com stops working, start with [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

The project has zero runtime dependencies. Source is plain MV3 JavaScript; only `eslint`, `prettier` and `jsdom` (for tests) ship as dev-deps.

## Contact

- GitHub Issues: https://github.com/froggychips/tweai/issues
- Telegram: [@froggychips](https://t.me/froggychips)

## License

Apache 2.0 — see [`LICENSE`](LICENSE).
