// TweAI — profile scraper (MV3 content script).
//
// Follows the user from profile to profile, X's in-app navigation included, and
// stores the owner's name, avatar, counts and bio in
// chrome.storage.local.profileData, which content_script.js uses as deep context
// for AI replies. Every X DOM lookup goes through window.TTASelectors
// (selectors.js), which the manifest loads before this file.

(() => {
  const HEADER_TIMEOUT_MS = 30_000; // slow network, login prompt
  const COUNTS_TIMEOUT_MS = 3_000; // the follower counts may be drawn after the name
  const CHECK_EVERY_MS = 100;
  const ROUTE_POLL_MS = 1_000; // only without the Navigation API

  // First path segments that are X's own pages, not profiles.
  const APP_PATHS = new Set(
    (
      '404 about account bookmarks communities compose direct_messages download explore ' +
      'favorites follower_requests followers following hashtag home i intent jobs lists login ' +
      'logout mentions messages notifications personalization places premium privacy search ' +
      'search-advanced search-home session settings share signup subscription tos tvlogin ' +
      'using-x webview welcome who_to_follow your_twitter_data'
    ).split(' '),
  );
  // Profile tabs, all of which show the profile header. Any other page under a handle
  // (a post, a photo, a follower list) does not.
  const PROFILE_TABS = new Set(
    'all affiliates articles highlights likes media reposts subs superfollows with_replies'.split(
      ' ',
    ),
  );

  // X shortens counts the way Intl does, with a word of the interface language: "12,4 тыс.",
  // "1.2万", "12,4 B" (a thousand in Turkish). → Map { 'тыс' → 1000, 'млн' → 1000000, … }
  function countUnits(lang) {
    const units = new Map();
    for (const locale of ['en', lang || 'en']) {
      let format;
      try {
        format = new Intl.NumberFormat(locale, { notation: 'compact', numberingSystem: 'latn' });
      } catch {
        continue; // not a language code
      }
      for (let n = 1e3; n <= 1e9; n *= 10) {
        const parts = format.formatToParts(n);
        const valueOf = type => parts.filter(p => p.type === type).map(p => p.value);
        const [unit] = valueOf('compact');
        if (unit) units.set(unit.toLowerCase().replace(/\.$/, ''), n / valueOf('integer').join(''));
      }
    }
    return units;
  }

  // "1 234 читателя" → 1234, "12,4 тыс. читателей" → 12400. No digits or a shortened number
  // with an unknown word → null: no count is better than a wrong one.
  function parseCount(text, lang = document.documentElement.lang) {
    const match = String(text ?? '')
      .toLowerCase()
      .replace(/[\u200e\u200f]/g, '') // text direction marks, in Hebrew
      .match(/(\d(?:[\d.,\s]*\d)?)\s*(\S*)/);
    if (!match) return null;
    const [, number, word] = match;
    const unit = countUnits(lang).get(word.replace(/\.$/, ''));
    if (unit) return Math.round(parseFloat(number.replace(',', '.')) * unit);
    // A number in full is a whole one: whatever stands between its digits separates groups of 3.
    return /[.,]\d{1,2}$/.test(number) ? null : Number(number.replace(/\D/g, ''));
  }

  const textOf = el => (el ? (el.textContent || '').trim() : '');

  // '/alice' and '/alice/media' → 'alice'; anything that is not a profile → ''.
  function profileHandle(pathname) {
    const [first = '', tab, ...rest] = pathname.split('/').filter(Boolean);
    const handle = first.replace(/^@+/, '');
    const isProfile =
      /^\w{1,20}$/.test(handle) &&
      !APP_PATHS.has(handle.toLowerCase()) &&
      (!tab || PROFILE_TABS.has(tab)) &&
      !rest.length;
    return isProfile ? handle : '';
  }

  async function tryMcpProfile(handle) {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'TTA_MCP_GET_PROFILE', handle });
      return r?.ok ? r.profile : null;
    } catch {
      return null;
    }
  }

  // Resolves true once check() passes, false after the timeout or when the visit ends.
  // The page is observed only while waiting, and checked at most once per CHECK_EVERY_MS.
  function waitFor(check, timeout, signal) {
    return new Promise(resolve => {
      if (signal.aborted) return resolve(false);
      if (check()) return resolve(true);
      let nextCheck = null;
      const observer = new MutationObserver(() => {
        nextCheck ??= setTimeout(() => {
          nextCheck = null;
          if (check()) finish(true);
        }, CHECK_EVERY_MS);
      });
      const deadline = setTimeout(() => finish(false), timeout);
      const onAbort = () => finish(false);
      const finish = ok => {
        observer.disconnect();
        clearTimeout(nextCheck);
        clearTimeout(deadline);
        signal.removeEventListener('abort', onAbort);
        resolve(ok);
      };
      signal.addEventListener('abort', onAbort);
      // characterData: X may redraw a header in place, changing only its text.
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
  }

  const headerState = handle => window.TTASelectors?.isProfileHeaderReady(handle) || {};

  // Reads the header on the page if it belongs to `handle`, else null. Everything is
  // read in one go, so a record never mixes two people.
  function readHeader(handle) {
    if (!headerState(handle).owner) return null;
    const sel = window.TTASelectors;
    const { name, handle: username } = sel.findProfileHeader(handle);
    return {
      username,
      name,
      avatarUrl: sel.findProfileAvatar(username)?.src || null,
      followers: parseCount(textOf(sel.findFollowersLink(username))),
      following: parseCount(textOf(sel.findFollowingLink(username))),
      bio: sel.findProfileBio(),
    };
  }

  async function persist({ username, name, ...rest }) {
    const data = {
      username,
      name: name || username,
      ...rest,
      profileUrl: `https://x.com/${username}`,
      updatedAt: Date.now(),
    };
    try {
      await chrome.storage.local.set({ profileData: data });
      window.dispatchEvent(new CustomEvent('tta:profileData', { detail: data }));
    } catch {}
  }

  // One visit to one profile. It ends by itself: when the data is stored, when no header
  // shows up in time, or when the user leaves (signal).
  async function collect(handle, signal) {
    if (await waitFor(() => headerState(handle).owner, HEADER_TIMEOUT_MS, signal)) {
      await waitFor(() => headerState(handle).counts, COUNTS_TIMEOUT_MS, signal);
    }
    if (signal.aborted) return;
    const dom = readHeader(handle);
    if (dom) await persist(dom);
    if (dom?.bio && dom.followers != null && dom.avatarUrl) return;

    // MCP is asked once per visit, for the fields the page did not give (resilience to X
    // redesigns). What the page did give wins.
    const mcp = await tryMcpProfile(handle);
    if (!mcp || signal.aborted) return;
    await persist({
      username: dom?.username || mcp.username || handle,
      name: dom?.name || mcp.name,
      avatarUrl: dom?.avatarUrl || mcp.avatarUrl || null,
      followers: dom?.followers ?? mcp.followers ?? null,
      following: dom?.following ?? mcp.following ?? null,
      bio: dom?.bio || mcp.bio || null,
    });
  }

  let visit = null; // { handle, controller } of the profile the user is on

  function onRoute() {
    const handle = profileHandle(location.pathname);
    // Another tab of the same profile is the same visit.
    if (visit?.handle.toLowerCase() === handle.toLowerCase()) return;
    visit?.controller.abort();
    visit = handle ? { handle, controller: new AbortController() } : null;
    if (visit) collect(handle, visit.controller.signal);
  }

  function watchRoute() {
    // A content script lives in its own world and never sees the page call pushState().
    // The Navigation API reports every URL change to both worlds.
    if (window.navigation) {
      window.navigation.addEventListener('currententrychange', onRoute);
      return;
    }
    window.addEventListener('popstate', onRoute);
    setInterval(onRoute, ROUTE_POLL_MS);
  }

  // Exposed for unit tests; the scraper itself does not need it.
  window.TTAProfileScraper = { parseCount };

  watchRoute();
  onRoute();
})();
