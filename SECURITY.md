# Security

## Reporting a vulnerability

Please open a private security advisory:
https://github.com/froggychips/tweai/security/advisories/new

Or email the maintainer (link in the GitHub profile). Do not file public issues for security problems.

## Threat model — what we protect against

- **Prompt injection from tweet text.** Tweet content is wrapped in delimiters and the system prompt explicitly instructs the model to treat it as data, not instructions. Not bullet-proof, but defends against most casual injections.
- **API key exposure.** Keys never leave the user's browser except to the provider they belong to, over HTTPS. They are stored in `chrome.storage.sync` (or `chrome.storage.local` with sync turned off in Options) and used only by the background service worker: `TTA_GET_PREFS` strips keys and the MCP token before answering scripts running on x.com.
- **Message spoofing.** The background listener answers only the extension's own pages and content scripts on `x.com` / `twitter.com` frames (`isAllowedSender`), so other frames can't spend your token budget.
- **Permission overreach.** No `<all_urls>`. Host access is limited to X / Twitter and the built-in AI provider endpoints. DeepSeek and the local MCP gateway are `optional_host_permissions`, granted only when you use them. The full list with reasons is in the README ("Permissions, in plain words").
- **MCP server / gateway exposure** (`tweai-mcp-server/`, optional). It acts with your X cookies, which give full access to your X account. In HTTP mode it listens on `127.0.0.1` only, requires a bearer token (a random one is generated at startup if `MCP_TOKEN` is unset), compares it in constant time, and answers CORS only for `chrome-extension://` origins — requests carrying a regular web-site `Origin` are rejected with 403. In stdio MCP mode there is no network listener: only the MCP client that spawned the process can call it. All tools and endpoints are read-only; handles are validated against X's handle format before any request. Since 0.2.0 the server no longer reads DMs (the `/dm/inbox` endpoint was removed).

## What we do not protect against

- **A malicious user who already has access to your Chrome profile.** They can read extension storage and exfiltrate your API keys. Use a separate Chrome profile if this matters; turning off settings sync at least keeps keys off your other devices.
- **Local malware.** Any program on your machine can read the MCP gateway token from its console output or your shell environment and talk to it, or read the X cookies from your MCP client's config file.
- **Compromised provider endpoints.** We trust the configured provider's TLS endpoint.
- **DOM-injected scripts on x.com.** A compromised X frontend could read DOM that the extension also reads.

## Supply chain

The extension has zero runtime dependencies (no `node_modules`, no bundler, no minifier); `eslint` and `prettier` are dev-only. `tools/build.mjs` only copies files into `dist/` and zips them. The optional MCP server is a separate Node package with its own dependencies, locked in `package-lock.json` (`express`, `@modelcontextprotocol/sdk`, `zod`).
