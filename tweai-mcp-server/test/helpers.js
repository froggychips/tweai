"use strict";
const fs = require("fs");
const path = require("path");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/**
 * Mock fetch: routes is an array of [matcher(url) => bool, responder(url, calls) => Response].
 * Records every call. Unmatched URLs throw (no network in tests).
 */
function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    for (const [match, respond] of routes) if (match(String(url))) return respond(String(url), calls);
    throw new Error(`unexpected fetch: ${url}`);
  };
  fn.calls = calls;
  return fn;
}

const userResult = {
  __typename: "User",
  rest_id: "12",
  is_blue_verified: true,
  legacy: {
    screen_name: "jack",
    name: "jack",
    description: "bio",
    followers_count: 100,
    friends_count: 10,
    profile_image_url_https: "https://pbs.twimg.com/profile_images/1/a_normal.jpg",
  },
};

const profileBody = { data: { user: { result: userResult } } };

function tweetEntry(id, text, extra = {}) {
  return {
    entryId: `tweet-${id}`,
    content: {
      itemContent: {
        __typename: "TimelineTweet",
        ...extra,
        tweet_results: {
          result: {
            __typename: "Tweet",
            rest_id: id,
            core: { user_results: { result: userResult } },
            legacy: { id_str: id, full_text: text, created_at: "Mon Dec 01 10:00:00 +0000 2026", favorite_count: 3 },
          },
        },
      },
    },
  };
}

const userTweetsBody = {
  data: {
    user: {
      result: {
        timeline: {
          timeline: {
            instructions: [
              {
                type: "TimelineAddEntries",
                entries: [
                  tweetEntry("1", "first"),
                  tweetEntry("2", "promoted", { promotedMetadata: {} }),
                  tweetEntry("3", "second"),
                  { entryId: "cursor-bottom", content: { cursorType: "Bottom", value: "x" } },
                ],
              },
            ],
          },
        },
      },
    },
  },
};

const searchBody = {
  data: {
    search_by_raw_query: {
      search_timeline: {
        timeline: { instructions: [{ type: "TimelineAddEntries", entries: [tweetEntry("7", "found it")] }] },
      },
    },
  },
};

module.exports = { fixture, jsonResponse, mockFetch, profileBody, userTweetsBody, searchBody };
