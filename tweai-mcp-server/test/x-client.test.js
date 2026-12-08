"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createXClient,
  normalizeHandle,
  extractMainScriptUrl,
  extractOperations,
  extractQueryIds,
  buildFeatures,
  DEFAULT_QUERY_IDS,
} = require("../x-client");
const { fixture, jsonResponse, mockFetch, profileBody, userTweetsBody, searchBody } = require("./helpers");

const silent = { warn() {} };
const creds = { ct0: "c", authToken: "a", logger: silent, env: {} };

test("normalizeHandle accepts X handles, strips @, rejects the rest", () => {
  assert.equal(normalizeHandle("jack"), "jack");
  assert.equal(normalizeHandle("@Jack_99"), "Jack_99");
  assert.equal(normalizeHandle(" elonmusk "), "elonmusk");
  assert.equal(normalizeHandle("a".repeat(15)), "a".repeat(15));
  for (const bad of ["", "@", "a".repeat(16), "jack/../x", "ja ck", "jäck", "jack?x=1", "%2e%2e", null, 42]) {
    assert.equal(normalizeHandle(bad), null, String(bad));
  }
});

test("extractMainScriptUrl finds main.<hash>.js, not vendor", () => {
  assert.equal(
    extractMainScriptUrl(fixture("x-home.html")),
    "https://abs.twimg.com/responsive-web/client-web/main.9f8e7d6c.js",
  );
  assert.equal(extractMainScriptUrl("<html></html>"), null);
});

test("extractQueryIds / extractOperations parse the bundle fixture", () => {
  const js = fixture("main-bundle-snippet.js");
  assert.deepEqual(extractQueryIds(js), {
    UserByScreenName: "AbC-123_xyzUserByScreen",
    UserTweets: "NewUserTweetsId99",
    SearchTimeline: "SearchQid_42",
    HomeTimeline: "zzzOther",
  });
  const ops = extractOperations(js);
  assert.deepEqual(ops.UserTweets.featureSwitches, [
    "rweb_tipjar_consumption_enabled",
    "longform_notetweets_consumption_enabled",
  ]);
  assert.equal(ops.HomeTimeline.featureSwitches, undefined);
  // The exact pattern from the spec also matches the fixture.
  assert.equal(/queryId:"([^"]+)",operationName:"UserByScreenName"/.exec(js)[1], "AbC-123_xyzUserByScreen");
});

test("buildFeatures: HTML value > default > false", () => {
  const f = buildFeatures(
    ["rweb_tipjar_consumption_enabled", "brand_new_flag_enabled", "hidden_profile_likes_enabled", "unknown_x"],
    fixture("x-home.html"),
    { hidden_profile_likes_enabled: true, rweb_tipjar_consumption_enabled: true },
  );
  assert.deepEqual(f, {
    rweb_tipjar_consumption_enabled: false,
    brand_new_flag_enabled: true,
    hidden_profile_likes_enabled: true,
    unknown_x: false,
  });
});

test("getProfile maps GraphQL result to the extension's profile shape", async () => {
  const fetch = mockFetch([[(u) => u.includes("/UserByScreenName?"), () => jsonResponse(profileBody)]]);
  const c = createXClient({ ...creds, fetch });
  const p = await c.getProfile("@jack");
  assert.deepEqual(p, {
    username: "jack",
    name: "jack",
    bio: "bio",
    followers: 100,
    following: 10,
    avatarUrl: "https://pbs.twimg.com/profile_images/1/a_400x400.jpg",
    verified: true,
    profileUrl: "https://x.com/jack",
    userId: "12",
  });
  const call = fetch.calls[0];
  assert.match(call.url, new RegExp(`/graphql/${DEFAULT_QUERY_IDS.UserByScreenName}/UserByScreenName\\?`));
  assert.equal(call.init.headers["x-csrf-token"], "c");
  assert.equal(call.init.headers.cookie, "ct0=c; auth_token=a");
  assert.equal(JSON.parse(new URL(call.url).searchParams.get("variables")).screen_name, "jack");
});

test("getProfile rejects invalid handles without calling X", async () => {
  const fetch = mockFetch([]);
  const c = createXClient({ ...creds, fetch });
  await assert.rejects(c.getProfile("../../evil"), { code: "MCP_BAD_HANDLE" });
  assert.equal(fetch.calls.length, 0);
});

test("missing credentials → MCP_NOT_CONFIGURED", async () => {
  const c = createXClient({ logger: silent, env: {}, fetch: mockFetch([]) });
  assert.equal(c.configured, false);
  await assert.rejects(c.getProfile("jack"), { code: "MCP_NOT_CONFIGURED" });
});

test("getRecentTweets returns texts, skips promoted/cursors, honours count", async () => {
  const fetch = mockFetch([
    [(u) => u.includes("/UserByScreenName?"), () => jsonResponse(profileBody)],
    [(u) => u.includes("/UserTweets?"), () => jsonResponse(userTweetsBody)],
  ]);
  const c = createXClient({ ...creds, fetch });
  assert.deepEqual(await c.getRecentTweets("jack", 5), ["first", "second"]);
  assert.deepEqual(await c.getRecentTweets("jack", 1), ["first"]);
  const vars = JSON.parse(new URL(fetch.calls[1].url).searchParams.get("variables"));
  assert.equal(vars.userId, "12");
});

test("searchTweets uses SearchTimeline Latest and maps tweets", async () => {
  const fetch = mockFetch([[(u) => u.includes("/SearchTimeline?"), () => jsonResponse(searchBody)]]);
  const c = createXClient({ ...creds, fetch });
  const res = await c.searchTweets("from:jack ai", 50);
  assert.equal(res.length, 1);
  assert.equal(res[0].text, "found it");
  assert.equal(res[0].url, "https://x.com/jack/status/7");
  const vars = JSON.parse(new URL(fetch.calls[0].url).searchParams.get("variables"));
  assert.deepEqual(vars, { rawQuery: "from:jack ai", count: 20, querySource: "typed_query", product: "Latest" });
  await assert.rejects(c.searchTweets("   "), { code: "MCP_BAD_QUERY" });
});

test("env override X_QID_* wins over defaults and resolution", async () => {
  const fetch = mockFetch([[(u) => u.includes("/UserByScreenName?"), () => jsonResponse(profileBody)]]);
  const c = createXClient({ ...creds, fetch, env: { X_QID_USERBYSCREENNAME: "Pinned_ID" } });
  await c.getProfile("jack");
  assert.match(fetch.calls[0].url, /\/graphql\/Pinned_ID\/UserByScreenName\?/);
});

function bundleRoutes() {
  return [
    [(u) => u === "https://x.com/home" || u === "https://x.com/", () => new Response(fixture("x-home.html"))],
    [(u) => u.endsWith("/main.9f8e7d6c.js"), () => new Response(fixture("main-bundle-snippet.js"))],
  ];
}

test("resolveQueryIds caches ids and features from the bundle", async () => {
  const fetch = mockFetch(bundleRoutes());
  const c = createXClient({ ...creds, fetch });
  const ids = await c.resolveQueryIds();
  assert.equal(ids.UserByScreenName, "AbC-123_xyzUserByScreen");
  assert.equal(c.queryId("UserTweets"), "NewUserTweetsId99");
  assert.deepEqual(c.features("UserByScreenName"), {
    hidden_profile_subscriptions_enabled: true,
    rweb_tipjar_consumption_enabled: false,
    brand_new_flag_enabled: true,
  });
  // Logged-in HTML is requested with cookies; the CDN bundle never gets them.
  assert.equal(fetch.calls[0].url, "https://x.com/home");
  assert.equal(fetch.calls[0].init.headers.cookie, "ct0=c; auth_token=a");
  assert.match(fetch.calls[1].url, /^https:\/\/abs\.twimg\.com\//);
  assert.equal(fetch.calls[1].init.headers.cookie, undefined);
});

test("without credentials resolution uses logged-out x.com and sends no cookies", async () => {
  const fetch = mockFetch(bundleRoutes());
  const c = createXClient({ logger: silent, env: {}, fetch });
  await c.resolveQueryIds();
  assert.equal(fetch.calls[0].url, "https://x.com/");
  for (const call of fetch.calls) assert.equal(call.init.headers.cookie, undefined);
});

test("resolution failure keeps fallbacks", async () => {
  const fetch = mockFetch([[(u) => u === "https://x.com/home", () => new Response("nope", { status: 503 })]]);
  const c = createXClient({ ...creds, fetch });
  assert.equal(await c.resolveQueryIds(), null);
  assert.equal(c.queryId("UserByScreenName"), DEFAULT_QUERY_IDS.UserByScreenName);
});

test("404 from GraphQL → re-resolve ids and retry once", async () => {
  const fetch = mockFetch([
    ...bundleRoutes(),
    [
      (u) => u.includes(`/${DEFAULT_QUERY_IDS.UserByScreenName}/UserByScreenName?`),
      () => new Response("", { status: 404 }),
    ],
    [(u) => u.includes("/AbC-123_xyzUserByScreen/UserByScreenName?"), () => jsonResponse(profileBody)],
  ]);
  const c = createXClient({ ...creds, fetch });
  const p = await c.getProfile("jack");
  assert.equal(p.userId, "12");
  assert.deepEqual(
    fetch.calls.map((x) => new URL(x.url).pathname),
    [
      `/i/api/graphql/${DEFAULT_QUERY_IDS.UserByScreenName}/UserByScreenName`,
      "/home",
      "/responsive-web/client-web/main.9f8e7d6c.js",
      "/i/api/graphql/AbC-123_xyzUserByScreen/UserByScreenName",
    ],
  );
});

test("400 after retry is surfaced, no retry loop", async () => {
  const fetch = mockFetch([
    ...bundleRoutes(),
    [(u) => u.includes("/graphql/"), () => new Response("bad features", { status: 400 })],
  ]);
  const c = createXClient({ ...creds, fetch });
  await assert.rejects(c.getProfile("jack"), { status: 400 });
  assert.equal(fetch.calls.filter((x) => x.url.includes("/graphql/")).length, 2);
  // Within the cooldown a second failure does not re-fetch the bundle.
  await assert.rejects(c.getProfile("jack"), { status: 400 });
  assert.equal(fetch.calls.filter((x) => x.url === "https://x.com/home").length, 1);
});

test("401/403 → MCP_UNAUTHORIZED without re-resolution", async () => {
  const fetch = mockFetch([[(u) => u.includes("/graphql/"), () => new Response("", { status: 403 })]]);
  const c = createXClient({ ...creds, fetch });
  await assert.rejects(c.getProfile("jack"), { code: "MCP_UNAUTHORIZED" });
  assert.equal(fetch.calls.length, 1);
});
