# TweAI MCP gateway (optional)

A small local HTTP service that fetches X profiles and recent tweets through X's own API, using the cookies of your logged-in browser session. TweAI uses it for **Deep context** when it's configured, so author context keeps working after X changes its page markup. Without it, TweAI reads the same data from the page.

It is **not** part of the Chrome Web Store package — run it yourself if you want it.

## Run

Requires Node 18+.

```bash
cd tweai-mcp-server
npm install
TWITTER_CT0=<ct0 cookie> TWITTER_AUTH_TOKEN=<auth_token cookie> MCP_TOKEN=<any long random string> npm start
```

Take `ct0` and `auth_token` from x.com in DevTools → Application → Cookies. They expire when you log out; refresh them if the gateway starts returning `MCP_UNAUTHORIZED`.

If you omit `MCP_TOKEN`, the gateway generates a random token for this run and prints it to the console. Set `MCP_TOKEN` to keep it stable across restarts.

Then in TweAI Options → Advanced → For developers → MCP Gateway:

- **URL**: `http://127.0.0.1:3847` (or your `MCP_PORT`)
- **Token**: the same `MCP_TOKEN`
- Click **Test**.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `TWITTER_CT0` | — | `ct0` cookie from x.com (required for data endpoints) |
| `TWITTER_AUTH_TOKEN` | — | `auth_token` cookie from x.com (required for data endpoints) |
| `MCP_TOKEN` | random per run | Bearer token TweAI must send |
| `MCP_PORT` | `3847` | Port on `127.0.0.1` |

## Endpoints

| Path | Auth | Returns |
|---|---|---|
| `GET /status` | none | `{ ok, serverVersion, configured, tokenRequired }` |
| `GET /profiles/:handle` | token | name, bio, followers, following, avatar, verified, `userId` |
| `GET /tweets/:handle/recent?count=5` | token | up to 20 recent tweet texts |
| `GET /dm/inbox` | token | DM conversation ids and participants (best effort) |

## Security

The gateway acts **as you** on X, so:

- It listens on `127.0.0.1` only.
- Every data endpoint requires `Authorization: Bearer <MCP_TOKEN>` (constant-time compare).
- CORS answers only `chrome-extension://` origins; requests with a regular web-site `Origin` get 403, so web pages in your browser can't read it.
- Keep your cookies and `MCP_TOKEN` out of shell history and shared scripts.

The X GraphQL query ids in `server.js` (`UserByScreenName`, `UserTweets`) change from time to time; if a data endpoint starts failing with 400/404, they need updating.
