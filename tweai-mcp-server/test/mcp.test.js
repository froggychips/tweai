"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");
const { createMcpServer, createToolHandlers } = require("../mcp");

function fakeClient() {
  const calls = [];
  return {
    calls,
    getProfile: async (h) => (calls.push(["getProfile", h]), h === "nobody" ? null : { username: h }),
    getRecentTweetObjects: async (h, n) => (calls.push(["getRecentTweetObjects", h, n]), [{ id: "1", text: "hi" }]),
    searchTweets: async (q, n) => (calls.push(["searchTweets", q, n]), [{ id: "2", text: q }]),
  };
}

async function connect(xClient) {
  const server = createMcpServer(xClient, { version: "0.2.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { client, server };
}

const parse = (res) => JSON.parse(res.content[0].text);

test("handlers map to client methods and wrap results as text content", async () => {
  const x = fakeClient();
  const h = createToolHandlers(x);
  assert.deepEqual(parse(await h.get_profile({ handle: "jack" })), { username: "jack" });
  assert.deepEqual(parse(await h.get_recent_tweets({ handle: "jack", count: 3 })), [{ id: "1", text: "hi" }]);
  assert.deepEqual(parse(await h.search_tweets({ query: "mcp", count: 2 })), [{ id: "2", text: "mcp" }]);
  assert.deepEqual(x.calls, [
    ["getProfile", "jack"],
    ["getRecentTweetObjects", "jack", 3],
    ["searchTweets", "mcp", 2],
  ]);
  const missing = await h.get_profile({ handle: "nobody" });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /MCP_NOT_FOUND/);
});

test("client errors become isError results, not protocol errors", async () => {
  const h = createToolHandlers({
    getProfile: async () => {
      throw Object.assign(new Error("refresh your cookies"), { code: "MCP_UNAUTHORIZED" });
    },
  });
  const res = await h.get_profile({ handle: "jack" });
  assert.equal(res.isError, true);
  assert.equal(res.content[0].text, "MCP_UNAUTHORIZED: refresh your cookies");
});

test("MCP server lists the three tools with schemas", async () => {
  const { client, server } = await connect(fakeClient());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["get_profile", "get_recent_tweets", "search_tweets"]);
  const recent = tools.find((t) => t.name === "get_recent_tweets");
  assert.deepEqual(recent.inputSchema.required, ["handle"]);
  assert.equal(recent.inputSchema.properties.count.maximum, 20);
  assert.equal(recent.annotations.readOnlyHint, true);
  await client.close();
  await server.close();
});

test("MCP call: valid args reach the client with defaults applied", async () => {
  const x = fakeClient();
  const { client, server } = await connect(x);
  const res = await client.callTool({ name: "get_recent_tweets", arguments: { handle: "@jack" } });
  assert.equal(res.isError, undefined);
  assert.deepEqual(parse(res), [{ id: "1", text: "hi" }]);
  await client.callTool({ name: "search_tweets", arguments: { query: "  from:jack  " } });
  assert.deepEqual(x.calls, [
    ["getRecentTweetObjects", "@jack", 5],
    ["searchTweets", "from:jack", 10],
  ]);
  await client.close();
  await server.close();
});

test("MCP call: invalid handle / count are rejected before reaching X", async () => {
  const x = fakeClient();
  const { client, server } = await connect(x);
  for (const args of [
    { name: "get_profile", arguments: { handle: "../../etc/passwd" } },
    { name: "get_profile", arguments: { handle: "a".repeat(16) } },
    { name: "get_recent_tweets", arguments: { handle: "jack", count: 21 } },
    { name: "search_tweets", arguments: { query: "" } },
  ]) {
    let failed = false;
    try {
      const res = await client.callTool(args);
      failed = res.isError === true;
    } catch {
      failed = true;
    }
    assert.ok(failed, JSON.stringify(args));
  }
  assert.equal(x.calls.length, 0);
  await client.close();
  await server.close();
});
