// TweAI — profile scraper (MV3 content script).
//
// Runs on /<handle> profile pages and stores the owner's name, avatar, counts
// and bio in chrome.storage.local.profileData, which content_script.js uses as
// deep context for AI replies. Every X DOM lookup goes through
// window.TTASelectors (selectors.js), which the manifest loads before this file.

(() => {
  const MAX_ATTEMPTS = 60;
  const INTERVAL_MS = 500;
  const READY_TIMEOUT_MS = 20000;
  // First path segments that are X app pages, not profiles.
  const NON_PROFILE_PATHS = [
    'home',
    'explore',
    'notifications',
    'messages',
    'i',
    'settings',
    'compose',
    'search',
  ];

  // "1,234" → 1234, "1.5K" / "1,5K" → 1500, "2M" → 2000000. Text without digits → null.
  function parseCount(text) {
    if (!text) return null;
    const raw = String(text).trim().toLowerCase();
    const match = raw.match(/([0-9]+(?:[.,][0-9]+)?)\s*([km])?/);
    if (!match) {
      const digits = (raw.match(/\d/g) || []).join('');
      return digits ? Number.parseInt(digits, 10) : null;
    }
    const [, numStr, suffix] = match;
    if (suffix === 'm' || suffix === 'k') {
      const base = parseFloat(numStr.replace(',', '.'));
      if (Number.isNaN(base)) return null;
      return Math.round(base * (suffix === 'm' ? 1_000_000 : 1_000));
    }
    const digitsOnly = (numStr.match(/\d/g) || []).join('');
    return digitsOnly ? Number.parseInt(digitsOnly, 10) : null;
  }

  const textOf = el => (el ? (el.textContent || '').trim() : '');

  async function tryMcpProfile(handle) {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'TTA_MCP_GET_PROFILE', handle });
      return r?.ok ? r.profile : null;
    } catch {
      return null;
    }
  }

  async function scrapeOnce() {
    const sel = window.TTASelectors;
    if (!sel) return null;
    const { name, handle } = sel.findProfileHeader();
    if (!handle) return null;
    const followers = parseCount(textOf(sel.findFollowersLink(handle)));
    const following = parseCount(textOf(sel.findFollowingLink(handle)));
    const avatarEl = sel.findProfileAvatar(handle);
    const avatarUrl = avatarEl instanceof HTMLImageElement ? avatarEl.src || null : null;
    const data = {
      username: handle,
      name: name || handle,
      avatarUrl,
      followers: Number.isFinite(followers) ? followers : null,
      following: Number.isFinite(following) ? following : null,
      profileUrl: `https://x.com/${handle}`,
      bio: sel.findProfileBio(),
      updatedAt: Date.now(),
    };

    // MCP fallback for fields the DOM did not give us (resilience to X redesigns).
    if (!data.bio || data.followers == null || !data.avatarUrl) {
      const mcp = await tryMcpProfile(handle);
      if (mcp) {
        if (!data.bio && mcp.bio) data.bio = mcp.bio;
        if (data.followers == null && mcp.followers != null) data.followers = mcp.followers;
        if (data.following == null && mcp.following != null) data.following = mcp.following;
        if (!data.avatarUrl && mcp.avatarUrl) data.avatarUrl = mcp.avatarUrl;
        if (!data.name && mcp.name) data.name = mcp.name;
      }
    }
    return data;
  }

  let lastSerialized = '';

  // Writes only when something visible changed, so repeated scrapes are cheap.
  async function persist(data) {
    try {
      const current = JSON.stringify({
        u: data.username,
        n: data.name,
        a: data.avatarUrl || null,
        fr: data.followers || null,
        fg: data.following || null,
        b: data.bio || null,
      });
      if (current === lastSerialized) return;
      lastSerialized = current;
      await chrome.storage.local.set({ profileData: data });
      window.dispatchEvent(new CustomEvent('tta:profileData', { detail: data }));
    } catch {}
  }

  // Resolves true once check() passes, false after the timeout.
  function waitFor(check, timeout = READY_TIMEOUT_MS) {
    return new Promise(resolve => {
      if (check()) return resolve(true);
      const start = Date.now();
      let observer = null;
      let timer = null;
      const finish = ok => {
        if (!observer) return;
        observer.disconnect();
        observer = null;
        clearInterval(timer);
        resolve(ok);
      };
      observer = new MutationObserver(() => {
        if (check()) finish(true);
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
      timer = setInterval(() => {
        if (check()) finish(true);
        else if (Date.now() - start > timeout) finish(false);
      }, 250);
    });
  }

  async function waitForProfileReady(handle) {
    const ready = () => window.TTASelectors?.isProfileHeaderReady(handle) || {};
    const okName = await waitFor(() => ready().name);
    const okCounts = await waitFor(() => ready().counts);
    return okName && okCounts;
  }

  function watchRouteChanges(callback) {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    const trigger = () => setTimeout(callback, 100);
    try {
      history.pushState = function (...args) {
        origPush.apply(this, args);
        trigger();
      };
      history.replaceState = function (...args) {
        origReplace.apply(this, args);
        trigger();
      };
    } catch {}
    window.addEventListener('popstate', trigger);
  }

  async function run(handle) {
    let attempts = 0;
    const tryScrape = async () => {
      attempts++;
      const data = await scrapeOnce();
      if (!data) return false;
      await persist(data);
      return Boolean(data.followers || data.avatarUrl);
    };

    await waitForProfileReady(handle);
    if (await tryScrape()) return;

    const timer = setInterval(async () => {
      if (attempts >= MAX_ATTEMPTS) {
        clearInterval(timer);
        return;
      }
      if (await tryScrape()) clearInterval(timer);
    }, INTERVAL_MS);

    const mo = new MutationObserver(() => tryScrape());
    mo.observe(document.documentElement, { childList: true, subtree: true });
    watchRouteChanges(() => {
      attempts = 0;
      lastSerialized = '';
      tryScrape();
    });
  }

  // Exposed for unit tests; the scraper itself does not need it.
  window.TTAProfileScraper = { parseCount };

  const path = location.pathname.split('/').filter(Boolean);
  if (path.length >= 1 && !NON_PROFILE_PATHS.includes(path[0])) {
    run(path[0].replace(/^@+/, ''));
  }
})();
