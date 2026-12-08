#!/usr/bin/env node
"use strict";
/**
 * TweAI MCP server / gateway.
 *
 *   node server.js           HTTP gateway for the TweAI extension (127.0.0.1:3847, bearer token)
 *   node server.js --stdio   MCP server over stdio for agents (Claude Desktop, Claude Code, …)
 *
 * Both modes use the same X client (x-client.js) with the user's cookies:
 * TWITTER_CT0 and TWITTER_AUTH_TOKEN. See README.md in this folder.
 */

const crypto = require("crypto");
const { version } = require("./package.json");
const { createXClient } = require("./x-client");

const stdio = process.argv.includes("--stdio");

// In stdio mode stdout belongs to the MCP protocol: every log goes to stderr.
const logger = { warn: (...a) => console.error(...a) };

const client = createXClient({
  ct0: process.env.TWITTER_CT0 || "",
  authToken: process.env.TWITTER_AUTH_TOKEN || "",
  logger,
});

// Resolve current GraphQL query ids in the background; hardcoded ones are used until then.
if (process.env.X_QID_RESOLVE !== "0") client.resolveQueryIds();

if (stdio) {
  if (!client.configured) logger.warn("TWITTER_CT0 / TWITTER_AUTH_TOKEN not set — tool calls will fail");
  require("./mcp")
    .runStdio(client, { version, logger })
    .catch((e) => {
      logger.warn(`MCP stdio server failed: ${e.message}`);
      process.exit(1);
    });
} else {
  const { createHttpApp } = require("./http");
  const PORT = Number(process.env.MCP_PORT || 3847);
  // The token is mandatory: without it any local program or web page could act
  // as the user on X. If MCP_TOKEN is unset, generate a one-time one and print it.
  const tokenGenerated = !process.env.MCP_TOKEN;
  const token = process.env.MCP_TOKEN || crypto.randomBytes(24).toString("base64url");
  const app = createHttpApp({ client, token, version });
  app.listen(PORT, "127.0.0.1", () => {
    console.log(`TweAI MCP gateway ${version} listening on http://127.0.0.1:${PORT}`);
    if (!client.configured) console.warn("⚠  TWITTER_CT0 / TWITTER_AUTH_TOKEN not set — API calls will fail");
    if (tokenGenerated) {
      console.warn("⚠  MCP_TOKEN not set — generated a one-time token for this run.");
      console.warn(`   Paste it into TweAI options → MCP → Token: ${token}`);
      console.warn("   Set MCP_TOKEN env var to keep it stable across restarts.");
    }
  });
}
