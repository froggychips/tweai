"use strict";
/**
 * HTTP gateway for the TweAI extension (background.js → mcpFetch).
 * API kept backward compatible: GET /status, /profiles/:handle, /tweets/:handle/recent.
 */

const crypto = require("crypto");
const express = require("express");
const { normalizeHandle, clampCount } = require("./x-client");

const EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;

function makeRequireToken(token) {
  const expected = Buffer.from(`Bearer ${token}`);
  return function requireToken(req, res, next) {
    const auth = Buffer.from(req.headers["authorization"] || "");
    if (auth.length === expected.length && crypto.timingSafeEqual(auth, expected)) return next();
    res.status(401).json({ ok: false, error: "MCP_UNAUTHORIZED" });
  };
}

function statusFor(code) {
  if (code === "MCP_UNAUTHORIZED") return 401;
  if (code === "MCP_NOT_CONFIGURED") return 503;
  if (code === "MCP_BAD_HANDLE") return 400;
  if (code === "MCP_RATE_LIMITED") return 429;
  return 500;
}

function sendError(res, e) {
  const code = e.code || "MCP_ERROR";
  res.status(statusFor(code)).json({ ok: false, error: e.message, code });
}

/**
 * @param {object} opts
 * @param {ReturnType<import('./x-client').createXClient>} opts.client
 * @param {string} opts.token  bearer token the extension must send (required)
 * @param {string} opts.version
 */
function createHttpApp({ client, token, version }) {
  if (!token) throw new Error("createHttpApp: token is required");
  const requireToken = makeRequireToken(token);
  const app = express();

  // CORS — answer only extensions (chrome-extension://). Requests carrying a
  // regular web-site Origin are rejected, so pages can't read X data made with
  // the user's cookies.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !EXTENSION_ORIGIN_RE.test(origin)) {
      return res.status(403).json({ ok: false, error: "MCP_ORIGIN_FORBIDDEN" });
    }
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.get("/status", (req, res) => {
    res.json({ ok: true, serverVersion: version, configured: client.configured, tokenRequired: true });
  });

  app.get("/profiles/:handle", requireToken, async (req, res) => {
    const handle = normalizeHandle(req.params.handle);
    if (!handle) return res.status(400).json({ ok: false, error: "Invalid handle", code: "MCP_BAD_HANDLE" });
    try {
      const profile = await client.getProfile(handle);
      if (!profile) return res.status(404).json({ ok: false, error: "Profile not found" });
      res.json({ ok: true, profile });
    } catch (e) {
      sendError(res, e);
    }
  });

  app.get("/tweets/:handle/recent", requireToken, async (req, res) => {
    const handle = normalizeHandle(req.params.handle);
    if (!handle) return res.status(400).json({ ok: false, error: "Invalid handle", code: "MCP_BAD_HANDLE" });
    try {
      const tweets = await client.getRecentTweets(handle, clampCount(req.query.count));
      res.json({ ok: true, tweets });
    } catch (e) {
      sendError(res, e);
    }
  });

  return app;
}

module.exports = { createHttpApp, EXTENSION_ORIGIN_RE };
