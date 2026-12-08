"use strict";
/**
 * MCP server (stdio) exposing read-only X tools to agents (Claude Desktop,
 * Claude Code, …). stdout carries only protocol messages; log to stderr.
 */

const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");

const handleSchema = z
  .string()
  .regex(/^@?[A-Za-z0-9_]{1,15}$/, "X handle: 1–15 letters, digits or underscores, optional leading @")
  .describe("X username, with or without @ (e.g. jack)");
const countSchema = z.number().int().min(1).max(20);

const TOOLS = {
  get_profile: {
    title: "Get X profile",
    description:
      "Fetch an X (Twitter) user's public profile: name, bio, follower/following counts, avatar, verification, user id.",
    inputSchema: { handle: handleSchema },
  },
  get_recent_tweets: {
    title: "Get recent tweets",
    description: "Fetch up to 20 most recent tweets posted by an X user (text, date, engagement counts, URL).",
    inputSchema: { handle: handleSchema, count: countSchema.default(5).describe("1–20, default 5") },
  },
  search_tweets: {
    title: "Search tweets",
    description:
      "Search X for the latest tweets matching a query (X search syntax works, e.g. `from:jack ai`, `#mcp lang:en`).",
    inputSchema: {
      query: z.string().trim().min(1).max(500).describe("X search query"),
      count: countSchema.default(10).describe("1–20, default 10"),
    },
  },
};

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(e) {
  const code = e.code || "MCP_ERROR";
  return { isError: true, content: [{ type: "text", text: `${code}: ${e.message}` }] };
}

/** Tool handlers, independent of the SDK (unit-tested directly). */
function createToolHandlers(client) {
  const wrap = (fn) => async (args) => {
    try {
      return ok(await fn(args));
    } catch (e) {
      return fail(e);
    }
  };
  return {
    get_profile: wrap(async ({ handle }) => {
      const profile = await client.getProfile(handle);
      if (!profile) throw Object.assign(new Error(`Profile @${handle.replace(/^@/, "")} not found`), { code: "MCP_NOT_FOUND" });
      return profile;
    }),
    get_recent_tweets: wrap(({ handle, count = 5 }) => client.getRecentTweetObjects(handle, count)),
    search_tweets: wrap(({ query, count = 10 }) => client.searchTweets(query, count)),
  };
}

function createMcpServer(client, { version }) {
  const server = new McpServer({ name: "tweai", version });
  const handlers = createToolHandlers(client);
  for (const [name, def] of Object.entries(TOOLS)) {
    server.registerTool(
      name,
      { ...def, annotations: { readOnlyHint: true, openWorldHint: true } },
      handlers[name],
    );
  }
  return server;
}

async function runStdio(client, { version, logger }) {
  const server = createMcpServer(client, { version });
  await server.connect(new StdioServerTransport());
  logger.warn(`TweAI MCP server ${version} running on stdio`);
  return server;
}

module.exports = { TOOLS, createToolHandlers, createMcpServer, runStdio };
