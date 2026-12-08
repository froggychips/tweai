"use strict";
/**
 * X (Twitter) client shared by the HTTP gateway (http.js) and the MCP server (mcp.js).
 *
 * Calls X's internal GraphQL API with the user's cookies (ct0 + auth_token).
 * GraphQL query ids rotate when X ships a new web bundle, so they are resolved
 * at runtime from x.com's main.<hash>.js, with hardcoded fallbacks and env
 * overrides (X_QID_<OPERATION>). Never writes to stdout: logs go to `logger`.
 */

// Public web-client bearer token (same for every x.com visitor, not a secret).
const WEB_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

const OPERATIONS = ["UserByScreenName", "UserTweets", "SearchTimeline"];

// Fallbacks, used until (or if) resolution from the live bundle succeeds.
const DEFAULT_QUERY_IDS = {
  UserByScreenName: "NimuplG1OB7Fd2btCLdBOw",
  UserTweets: "V7H0Ap3_Hh2FyS75OCDO3Q",
  SearchTimeline: "nK1dw4oV3k4w5TdtcAdSww",
};

const PROFILE_FEATURES = {
  hidden_profile_likes_enabled: true,
  hidden_profile_subscriptions_enabled: true,
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  subscriptions_verification_info_is_identity_verified_enabled: true,
  subscriptions_verification_info_verified_since_enabled: true,
  highlights_tweets_tab_ui_enabled: true,
  responsive_web_twitter_article_notes_tab_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  responsive_web_graphql_timeline_v2_enabled: true,
};

const TIMELINE_FEATURES = {
  rweb_tipjar_consumption_enabled: true,
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  articles_preview_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  rweb_video_timestamps_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_enhance_cards_enabled: false,
};

const DEFAULT_FEATURES = {
  UserByScreenName: PROFILE_FEATURES,
  UserTweets: TIMELINE_FEATURES,
  SearchTimeline: TIMELINE_FEATURES,
};

// ── Pure helpers (exported for tests) ────────────────────────────────────────

// X handles: 1–15 chars, letters/digits/underscore. Optional leading "@".
const HANDLE_RE = /^@?([A-Za-z0-9_]{1,15})$/;

/** Returns the bare handle, or null if it is not a valid X handle. */
function normalizeHandle(input) {
  if (typeof input !== "string") return null;
  const m = HANDLE_RE.exec(input.trim());
  return m ? m[1] : null;
}

/** Finds the main.<hash>.js bundle URL in x.com HTML. */
function extractMainScriptUrl(html) {
  const m = /https:\/\/abs\.twimg\.com\/responsive-web\/client-web(?:-legacy)?\/main\.[A-Za-z0-9]+\.js/.exec(
    String(html || ""),
  );
  return m ? m[0] : null;
}

/**
 * Extracts { operationName: { queryId, featureSwitches? } } from a bundle.
 * Matches `queryId:"…",operationName:"…"` and, when present right after it,
 * `metadata:{featureSwitches:[…]}`.
 */
function extractOperations(js) {
  const out = {};
  const re =
    /queryId:"([^"]+)",operationName:"([^"]+)"(?:,operationType:"[^"]*",metadata:\{featureSwitches:\[([^\]]*)\])?/g;
  let m;
  while ((m = re.exec(String(js || "")))) {
    const [, queryId, name, switches] = m;
    const entry = { queryId };
    if (switches !== undefined) {
      entry.featureSwitches = (switches.match(/"([^"]+)"/g) || []).map((s) => s.slice(1, -1));
    }
    out[name] = entry;
  }
  return out;
}

/** Same as extractOperations but returns only { operationName: queryId }. */
function extractQueryIds(js) {
  const ops = extractOperations(js);
  return Object.fromEntries(Object.entries(ops).map(([k, v]) => [k, v.queryId]));
}

/**
 * Builds a features dict for an operation from the bundle's featureSwitches list.
 * Values come from x.com HTML (`"name":{"value":true}` in the initial state),
 * then from our defaults, then false.
 */
function buildFeatures(featureSwitches, html, defaults) {
  const features = {};
  for (const name of featureSwitches) {
    const safe = name.replace(/[^A-Za-z0-9_]/g, "");
    const m = html ? new RegExp(`"${safe}":\\{"value":(true|false)`).exec(html) : null;
    if (m) features[name] = m[1] === "true";
    else if (defaults && name in defaults) features[name] = defaults[name];
    else features[name] = false;
  }
  return features;
}

function envQueryId(env, op) {
  const v = env[`X_QID_${op.toUpperCase()}`];
  return v && /^[A-Za-z0-9_-]+$/.test(v) ? v : null;
}

function tweetFromResult(result) {
  let r = result;
  if (r?.__typename === "TweetWithVisibilityResults") r = r.tweet;
  const legacy = r?.legacy;
  if (!legacy) return null;
  const text = r?.note_tweet?.note_tweet_results?.result?.text || legacy.full_text || null;
  if (!text) return null;
  const author = r?.core?.user_results?.result;
  const screenName = author?.core?.screen_name || author?.legacy?.screen_name || null;
  const id = legacy.id_str || r.rest_id || null;
  return {
    id,
    text,
    author: screenName,
    authorName: author?.core?.name || author?.legacy?.name || null,
    createdAt: legacy.created_at || null,
    likes: legacy.favorite_count ?? null,
    retweets: legacy.retweet_count ?? null,
    replies: legacy.reply_count ?? null,
    url: id && screenName ? `https://x.com/${screenName}/status/${id}` : null,
  };
}

/** Flattens timeline instructions into tweet objects (skips cursors, promoted, modules without tweets). */
function tweetsFromInstructions(instructions) {
  const items = [];
  for (const ins of instructions || []) {
    const entries = ins.entries || (ins.entry ? [ins.entry] : []);
    for (const e of entries) {
      const c = e?.content;
      if (c?.itemContent) items.push(c.itemContent);
      for (const it of c?.items || []) if (it?.item?.itemContent) items.push(it.item.itemContent);
    }
  }
  return items
    .filter((ic) => ic.__typename === "TimelineTweet" && !ic.promotedMetadata)
    .map((ic) => tweetFromResult(ic.tweet_results?.result))
    .filter(Boolean);
}

function clampCount(n, def = 5) {
  return Math.min(20, Math.max(1, Math.floor(Number(n)) || def));
}

function xError(message, code, status) {
  return Object.assign(new Error(message), { code, status });
}

// ── Client ───────────────────────────────────────────────────────────────────

/**
 * @param {object} opts
 * @param {string} [opts.ct0]
 * @param {string} [opts.authToken]
 * @param {Function} [opts.fetch]   injectable for tests (default: global fetch)
 * @param {object} [opts.env]       for X_QID_* overrides (default: process.env)
 * @param {{warn:Function}} [opts.logger]  must not write to stdout in stdio mode
 * @param {number} [opts.resolveCooldownMs]  min interval between re-resolutions
 */
function createXClient(opts = {}) {
  const ct0 = opts.ct0 || "";
  const authToken = opts.authToken || "";
  const doFetch = opts.fetch || globalThis.fetch;
  const env = opts.env || process.env;
  const logger = opts.logger || { warn: (...a) => console.error(...a) };
  const cooldown = opts.resolveCooldownMs ?? 60_000;

  const resolved = { queryIds: {}, features: {} };
  let resolving = null;
  let lastResolveAt = 0;

  function queryId(op) {
    return envQueryId(env, op) || resolved.queryIds[op] || DEFAULT_QUERY_IDS[op];
  }
  function features(op) {
    return resolved.features[op] || DEFAULT_FEATURES[op];
  }

  /** Fetches x.com HTML → main.js → query ids (+ features). Single-flight. */
  function resolveQueryIds() {
    if (resolving) return resolving;
    lastResolveAt = Date.now();
    resolving = (async () => {
      const headers = {
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      };
      // Logged-out x.com serves a different web app (x-web, Relay) without the
      // legacy main.<hash>.js, so ask for the logged-in page when we have cookies.
      // Cookies go to x.com only, never to the CDN.
      const htmlHeaders = ct0 && authToken ? { ...headers, cookie: `ct0=${ct0}; auth_token=${authToken}` } : headers;
      const htmlRes = await doFetch(ct0 && authToken ? "https://x.com/home" : "https://x.com/", {
        headers: htmlHeaders,
      });
      if (!htmlRes.ok) throw new Error(`x.com HTML ${htmlRes.status}`);
      const html = await htmlRes.text();
      const mainUrl = extractMainScriptUrl(html);
      if (!mainUrl) throw new Error("main.<hash>.js URL not found in x.com HTML");
      const jsRes = await doFetch(mainUrl, { headers });
      if (!jsRes.ok) throw new Error(`main.js ${jsRes.status}`);
      const ops = extractOperations(await jsRes.text());
      const found = [];
      for (const op of OPERATIONS) {
        if (!ops[op]) continue;
        resolved.queryIds[op] = ops[op].queryId;
        if (ops[op].featureSwitches?.length) {
          resolved.features[op] = buildFeatures(ops[op].featureSwitches, html, DEFAULT_FEATURES[op]);
        }
        found.push(`${op}=${ops[op].queryId}`);
      }
      if (!found.length) throw new Error("no known operations found in main.js");
      logger.warn(`[x-client] resolved query ids: ${found.join(", ")}`);
      return { ...resolved.queryIds };
    })()
      .catch((e) => {
        logger.warn(`[x-client] query id resolution failed, using fallbacks: ${e.message}`);
        return null;
      })
      .finally(() => {
        resolving = null;
      });
    return resolving;
  }

  async function xFetch(url) {
    if (!ct0 || !authToken) throw xError("X credentials not configured", "MCP_NOT_CONFIGURED");
    const res = await doFetch(url, {
      headers: {
        authorization: `Bearer ${WEB_BEARER}`,
        "x-csrf-token": ct0,
        cookie: `ct0=${ct0}; auth_token=${authToken}`,
        "content-type": "application/json",
        "x-twitter-active-user": "yes",
        "x-twitter-auth-type": "OAuth2Session",
        "x-twitter-client-language": "en",
      },
    });
    if (res.status === 401 || res.status === 403)
      throw xError("X auth failed — refresh your cookies", "MCP_UNAUTHORIZED", res.status);
    if (res.status === 429) throw xError("X rate limit hit — try again later", "MCP_RATE_LIMITED", 429);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw xError(`X API ${res.status}: ${body.slice(0, 300)}`, "MCP_ERROR", res.status);
    }
    return res.json();
  }

  /** GraphQL GET; on 400/404 re-resolves ids (rate-limited) and retries once. */
  async function graphql(op, variables) {
    const call = () => {
      const qs =
        `variables=${encodeURIComponent(JSON.stringify(variables))}` +
        `&features=${encodeURIComponent(JSON.stringify(features(op)))}`;
      return xFetch(`https://x.com/i/api/graphql/${queryId(op)}/${op}?${qs}`);
    };
    try {
      return await call();
    } catch (e) {
      if (e.status !== 400 && e.status !== 404) throw e;
      if (envQueryId(env, op)) throw e; // user pinned the id; don't second-guess
      if (!resolving && Date.now() - lastResolveAt < cooldown) throw e;
      const before = queryId(op);
      const beforeFeatures = JSON.stringify(features(op));
      await resolveQueryIds();
      if (queryId(op) === before && JSON.stringify(features(op)) === beforeFeatures) throw e;
      return call();
    }
  }

  async function getProfile(handle) {
    const h = normalizeHandle(handle);
    if (!h) throw xError("Invalid handle", "MCP_BAD_HANDLE", 400);
    const data = await graphql("UserByScreenName", { screen_name: h, withSafetyModeUserFields: true });
    const u = data?.data?.user?.result;
    if (!u || u.__typename === "UserUnavailable") return null;
    const legacy = u.legacy || {};
    const screenName = u.core?.screen_name || legacy.screen_name || h;
    return {
      username: screenName,
      name: u.core?.name || legacy.name || h,
      bio: legacy.description || null,
      followers: legacy.followers_count ?? null,
      following: legacy.friends_count ?? null,
      avatarUrl:
        (u.avatar?.image_url || legacy.profile_image_url_https)?.replace("_normal", "_400x400") || null,
      verified: !!legacy.verified || !!u.is_blue_verified,
      profileUrl: `https://x.com/${screenName}`,
      userId: u.rest_id || null,
    };
  }

  /** Recent tweets of a user as objects (see tweetFromResult). */
  async function getRecentTweetObjects(handle, count = 5) {
    const n = clampCount(count);
    const profile = await getProfile(handle);
    if (!profile?.userId) return [];
    const data = await graphql("UserTweets", {
      userId: profile.userId,
      count: n,
      includePromotedContent: false,
      withQuickPromoteEligibilityTweetFields: false,
      withVoice: false,
      withV2Timeline: true,
    });
    const result = data?.data?.user?.result;
    const timeline = result?.timeline_v2?.timeline || result?.timeline?.timeline;
    return tweetsFromInstructions(timeline?.instructions).slice(0, n);
  }

  /** Recent tweet texts (shape used by the extension's HTTP API). */
  async function getRecentTweets(handle, count = 5) {
    return (await getRecentTweetObjects(handle, count)).map((t) => t.text);
  }

  /** SearchTimeline, "Latest" tab. */
  async function searchTweets(query, count = 10) {
    const q = typeof query === "string" ? query.trim() : "";
    if (!q || q.length > 500) throw xError("Invalid query", "MCP_BAD_QUERY", 400);
    const n = clampCount(count, 10);
    const data = await graphql("SearchTimeline", {
      rawQuery: q,
      count: n,
      querySource: "typed_query",
      product: "Latest",
    });
    const instructions = data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions;
    return tweetsFromInstructions(instructions).slice(0, n);
  }

  return {
    configured: !!(ct0 && authToken),
    resolveQueryIds,
    queryId,
    features,
    getProfile,
    getRecentTweets,
    getRecentTweetObjects,
    searchTweets,
  };
}

module.exports = {
  createXClient,
  normalizeHandle,
  extractMainScriptUrl,
  extractOperations,
  extractQueryIds,
  buildFeatures,
  tweetsFromInstructions,
  clampCount,
  DEFAULT_QUERY_IDS,
  OPERATIONS,
};
