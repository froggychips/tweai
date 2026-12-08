"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHttpApp } = require("../http");

const TOKEN = "test-token-123";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const PROFILE = { username: "jack", name: "jack", userId: "12" };

function fakeClient(overrides = {}) {
  const calls = [];
  return {
    calls,
    configured: true,
    getProfile: async (h) => (calls.push(["getProfile", h]), h === "nobody" ? null : PROFILE),
    getRecentTweets: async (h, n) => (calls.push(["getRecentTweets", h, n]), ["a", "b"]),
    ...overrides,
  };
}

async function withServer(client, fn) {
  const app = createHttpApp({ client, token: TOKEN, version: "0.2.0" });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn((path, headers = {}) => fetch(base + path, { headers }));
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const auth = { authorization: `Bearer ${TOKEN}` };

test("GET /status: same shape, no token needed", async () => {
  await withServer(fakeClient(), async (get) => {
    const res = await get("/status");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, serverVersion: "0.2.0", configured: true, tokenRequired: true });
  });
});

test("data endpoints require the bearer token", async () => {
  const client = fakeClient();
  await withServer(client, async (get) => {
    for (const path of ["/profiles/jack", "/tweets/jack/recent"]) {
      for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: `Bearer ${TOKEN}x` }]) {
        const res = await get(path, headers);
        assert.equal(res.status, 401, `${path} ${JSON.stringify(headers)}`);
        assert.deepEqual(await res.json(), { ok: false, error: "MCP_UNAUTHORIZED" });
      }
    }
  });
  assert.equal(client.calls.length, 0);
});

test("CORS: extension origin allowed, web origins rejected", async () => {
  await withServer(fakeClient(), async (get) => {
    const ok = await get("/status", { origin: EXT });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("access-control-allow-origin"), EXT);

    for (const origin of ["https://evil.example", "chrome-extension://short", "http://127.0.0.1:3847"]) {
      const res = await get("/profiles/jack", { ...auth, origin });
      assert.equal(res.status, 403, origin);
      assert.deepEqual(await res.json(), { ok: false, error: "MCP_ORIGIN_FORBIDDEN" });
    }

    const noOrigin = await get("/status");
    assert.equal(noOrigin.headers.get("access-control-allow-origin"), null);
  });
});

test("GET /profiles/:handle returns { ok, profile }", async () => {
  const client = fakeClient();
  await withServer(client, async (get) => {
    const res = await get("/profiles/@jack", { ...auth, origin: EXT });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, profile: PROFILE });
    const missing = await get("/profiles/nobody", auth);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { ok: false, error: "Profile not found" });
  });
  assert.deepEqual(client.calls[0], ["getProfile", "jack"]);
});

test("GET /tweets/:handle/recent returns { ok, tweets } and clamps count", async () => {
  const client = fakeClient();
  await withServer(client, async (get) => {
    const res = await get("/tweets/jack/recent?count=3", auth);
    assert.deepEqual(await res.json(), { ok: true, tweets: ["a", "b"] });
    await get("/tweets/jack/recent?count=999", auth);
    await get("/tweets/jack/recent", auth);
  });
  assert.deepEqual(
    client.calls.map((c) => c[2]),
    [3, 20, 5],
  );
});

test("invalid handle → 400 without calling X", async () => {
  const client = fakeClient();
  await withServer(client, async (get) => {
    const res = await get("/profiles/a_way_too_long_handle", auth);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "MCP_BAD_HANDLE");
    assert.equal((await get("/tweets/bad%20handle/recent", auth)).status, 400);
  });
  assert.equal(client.calls.length, 0);
});

test("client errors map to status codes", async () => {
  const err = (code) => async () => {
    throw Object.assign(new Error("boom"), { code });
  };
  for (const [code, status] of [
    ["MCP_UNAUTHORIZED", 401],
    ["MCP_NOT_CONFIGURED", 503],
    ["MCP_RATE_LIMITED", 429],
    [undefined, 500],
  ]) {
    await withServer(fakeClient({ getProfile: err(code), getRecentTweets: err(code) }), async (get) => {
      for (const path of ["/profiles/jack", "/tweets/jack/recent"]) {
        const res = await get(path, auth);
        assert.equal(res.status, status, `${code} ${path}`);
        assert.deepEqual(await res.json(), { ok: false, error: "boom", code: code || "MCP_ERROR" });
      }
    });
  }
});

test("/dm/inbox is gone", async () => {
  await withServer(fakeClient(), async (get) => {
    assert.equal((await get("/dm/inbox", auth)).status, 404);
  });
});

test("createHttpApp refuses to start without a token", () => {
  assert.throws(() => createHttpApp({ client: fakeClient(), token: "", version: "x" }));
});
