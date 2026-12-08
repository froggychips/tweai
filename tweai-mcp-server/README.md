# TweAI MCP server (optional)

A small local Node service that reads X profiles, recent tweets and search results through X's own web API, using the cookies of your logged-in X session. It runs in two modes:

- **MCP over stdio** (`node server.js --stdio`) — a real [Model Context Protocol](https://modelcontextprotocol.io) server for Claude Desktop, Claude Code or any MCP client.
- **HTTP gateway** (`node server.js`, default) — what the TweAI extension uses for **Deep context**, so author context keeps working after X changes its page markup. Without it, TweAI reads the same data from the page.

Both modes share one X client (`x-client.js`). It is **not** part of the Chrome Web Store package — run it yourself if you want it.

## Install

Requires Node 18+.

```bash
cd tweai-mcp-server
npm ci
```

Take `ct0` and `auth_token` from x.com in DevTools → Application → Cookies. They expire when you log out; refresh them if calls start failing with `MCP_UNAUTHORIZED`.

## MCP tools

All tools are read-only.

| Tool                | Input                                   | Returns                                                                       |
| ------------------- | --------------------------------------- | ----------------------------------------------------------------------------- |
| `get_profile`       | `handle` (X handle, `@` optional)       | name, bio, followers, following, avatar, verified, `userId`                   |
| `get_recent_tweets` | `handle`, `count` (1–20, default 5)     | tweets: `id`, `text`, `author`, `createdAt`, likes/retweets/replies, `url`    |
| `search_tweets`     | `query` (X search syntax), `count` 1–20 | latest matching tweets ("Latest" tab), same fields as above                   |

Handles are validated against X's format (`^@?[A-Za-z0-9_]{1,15}$`) before anything is sent to X.

### Claude Code

```bash
claude mcp add tweai \
  -e TWITTER_CT0=<ct0 cookie> \
  -e TWITTER_AUTH_TOKEN=<auth_token cookie> \
  -- node /absolute/path/to/tweai-mcp-server/server.js --stdio
```

### Claude Desktop

`claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "tweai": {
      "command": "node",
      "args": ["/absolute/path/to/tweai-mcp-server/server.js", "--stdio"],
      "env": {
        "TWITTER_CT0": "<ct0 cookie>",
        "TWITTER_AUTH_TOKEN": "<auth_token cookie>"
      }
    }
  }
}
```

In stdio mode the server writes only protocol messages to stdout; logs go to stderr.

## HTTP gateway (for the extension)

```bash
TWITTER_CT0=<ct0 cookie> TWITTER_AUTH_TOKEN=<auth_token cookie> MCP_TOKEN=<any long random string> npm start
```

If you omit `MCP_TOKEN`, the gateway generates a random token for this run and prints it to the console. Set `MCP_TOKEN` to keep it stable across restarts.

Then in TweAI Options → Advanced → For developers → MCP Gateway:

- **URL**: `http://127.0.0.1:3847` (or your `MCP_PORT`)
- **Token**: the same `MCP_TOKEN`
- Click **Test**.

| Path                                 | Auth  | Returns                                                                 |
| ------------------------------------ | ----- | ----------------------------------------------------------------------- |
| `GET /status`                        | none  | `{ ok, serverVersion, configured, tokenRequired }`                      |
| `GET /profiles/:handle`              | token | `{ ok, profile }` — name, bio, followers, following, avatar, `userId`   |
| `GET /tweets/:handle/recent?count=5` | token | `{ ok, tweets }` — up to 20 recent tweet texts                          |

An invalid handle returns `400 { ok: false, code: "MCP_BAD_HANDLE" }`. The old `GET /dm/inbox` endpoint was removed in 0.2.0.

## Environment

| Variable                                                                   | Default        | Meaning                                                    |
| -------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------- |
| `TWITTER_CT0`                                                              | —              | `ct0` cookie from x.com (required for data)                |
| `TWITTER_AUTH_TOKEN`                                                       | —              | `auth_token` cookie from x.com (required for data)         |
| `MCP_TOKEN`                                                                | random per run | HTTP mode: bearer token TweAI must send (unused in stdio)  |
| `MCP_PORT`                                                                 | `3847`         | HTTP mode: port on `127.0.0.1`                             |
| `X_QID_USERBYSCREENNAME`, `X_QID_USERTWEETS`, `X_QID_SEARCHTIMELINE`       | —              | Pin a GraphQL query id (disables auto-resolution for it)   |
| `X_QID_RESOLVE`                                                            | `1`            | `0` = don't fetch x.com's bundle at startup                |

## GraphQL query ids

X's web GraphQL endpoints are addressed by query ids that change when X ships a new web bundle. The server:

1. Starts with built-in fallback ids.
2. At startup (in the background) fetches x.com HTML (`/home` with your cookies; logged-out `/` without them), finds `main.<hash>.js` on `abs.twimg.com` (no cookies sent there), and extracts `queryId:"…",operationName:"…"` plus the operation's `featureSwitches`. Feature values are taken from the page's initial state, then from built-in defaults, then `false`. Results are cached in memory.
3. If X answers a GraphQL call with 400 or 404, it re-resolves (at most once a minute) and retries the call once if the id or features changed.
4. `X_QID_*` env vars always win and are never re-resolved.

If resolution fails, the fallbacks are used and a line is logged to stderr. Note: as of December 2026 logged-out x.com serves a new web app without `main.<hash>.js`, so resolution needs valid cookies.

## Security

The cookies give **full access to your X account** — anything that can talk to this server acts as you on X (the server itself only reads). So:

- **stdio mode** needs no token: only the MCP client that spawned the process can talk to it. Keep the cookies in the client's config file private.
- **HTTP mode** listens on `127.0.0.1` only; every data endpoint requires `Authorization: Bearer <MCP_TOKEN>` (constant-time compare); CORS answers only `chrome-extension://` origins and requests with a regular web-site `Origin` get 403, so web pages in your browser can't read it.
- No DM access: the DM inbox endpoint was removed in 0.2.0.
- Keep your cookies and `MCP_TOKEN` out of shell history and shared scripts. Any program running as your user can read them from the environment or config files.

## Tests

```bash
npm test
```

Unit tests use `node --test` with a mocked `fetch` — no network, no credentials.
