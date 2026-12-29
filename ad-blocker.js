// TweAI — ad blocker (MV3 content script).
//
// Opt-in: does nothing until the user enables it in Options. Hides promoted
// posts, shows a placeholder instead, or swaps them for a cat picture ("chill
// mode"). Every X DOM lookup goes through window.TTASelectors (selectors.js),
// which the manifest loads before this file.
//
// The whole page is checked only when the blocker is turned on, when the mode
// changes and on navigation. In between, only the posts that changed are.

(() => {
  const DEBUG = false;
  const log = (...args) => {
    if (DEBUG) console.info('[TTA][ADBLOCK]', ...args);
  };

  const STORAGE_KEYS = {
    enabled: 'adBlockerEnabled',
    panel: 'adBlockerPanelEnabled',
    removeCompletely: 'removeAdsCompletely',
    chillMode: 'chillModeEnabled',
    statsBlocked: 'blockedAdsCount',
    statsLast: 'lastBlockedTime',
  };

  const STATE = {
    enabled: false, // opt-in: the user must enable it in Options
    panelVisible: false,
    removeCompletely: true,
    chillMode: false,
    stats: { blocked: 0, lastAt: null },
    panelEl: null,
  };

  const CAT_IMAGES = [
    'https://i.pinimg.com/236x/7e/0a/34/7e0a34a030e0cb470599701d7a5c618e.jpg',
    'https://i.pinimg.com/236x/c8/bf/25/c8bf2504099200fa89c8329ca504c7c1.jpg',
    'https://i.pinimg.com/236x/b5/dd/84/b5dd842f7a77d3797a611277136f074b.jpg',
    'https://i.pinimg.com/236x/03/67/f8/0367f83d36aa973ea4c0ac564a529b73.jpg',
    'https://i.pinimg.com/236x/be/44/40/be444014a81a6838a95853d6aadc7f7f.jpg',
  ];
  const CAT_FALLBACK = 'https://placekitten.com/600/400';
  const BLOCKED_TEXT = 'THIS AD HAS BEEN BLOCKED';
  const BLOCKED_STYLE =
    'padding:20px;text-align:center;color:#657786;border:1px solid #e1e8ed;border-radius:15px;margin:10px 0;';
  // More changed nodes than this in one go: checking the whole page is cheaper.
  const MAX_CHANGED = 200;

  const randCat = () => CAT_IMAGES[Math.floor(Math.random() * CAT_IMAGES.length)];

  const el = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...children);
    return node;
  };

  function ensureStyles() {
    if (document.getElementById('tta-adblock-styles')) return;
    const style = el('style', { id: 'tta-adblock-styles' });
    style.textContent = `
      #tta-ad-panel { position: fixed; bottom: 20px; right: 20px; z-index: 2147483647; display: none; }
      #tta-ad-panel .card { background: #1DA1F2; color: #fff; padding: 12px; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,0.28); font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Inter, Arial; }
      #tta-ad-panel .row { display:flex; gap: 8px; align-items:center; }
      #tta-ad-panel .toggle { appearance:none; border:none; background:#fff; color:#1DA1F2; padding:6px 10px; border-radius:8px; font-weight:700; cursor:pointer; }
      #tta-ad-panel .counter { background:#fff; color:#1DA1F2; padding:6px 10px; border-radius:8px; font-weight:700; }
      .tta-ad-blocked { position: relative !important; min-height: 100px !important; width: 100% !important; box-sizing: border-box !important; }
      .tta-ad-blocked:not(.tta-chill) * { display: none !important; }
      .tta-ad-blocked:not(.tta-chill)::after { content: '${BLOCKED_TEXT}'; position:absolute; inset:auto 0 0 0; top:50%; transform: translateY(-50%); text-align:center; font-weight:800; color:#e02f2f; }
      .tta-ad-blocked.tta-chill { display:block !important; background:transparent !important; border:none !important; padding:0 !important; margin:8px 0 !important; }
      .tta-ad-blocked.tta-chill * { display: initial !important; }
      .tta-cat-box { position: relative; width: 100%; overflow: hidden; border-radius: 16px; background: #f7f7f8; border: 1px solid #e1e8ed; }
      .tta-cat-box img { width: 100%; height: auto; display: block; border-radius: 16px; }
      .tta-cat-overlay { position:absolute; left:0; right:0; bottom:0; padding:8px 12px; background:linear-gradient(to top, rgba(0,0,0,.6), transparent); color:#fff; font-weight:600; text-shadow:0 1px 2px rgba(0,0,0,.4); }
      @media (prefers-color-scheme: dark) {
        .tta-cat-box { background:#15202b; border-color:#38444d; }
      }
    `;
    document.head.appendChild(style);
  }

  async function loadSettings() {
    try {
      const data = await chrome.storage.local.get({
        [STORAGE_KEYS.enabled]: false, // opt-in default
        [STORAGE_KEYS.panel]: false,
        [STORAGE_KEYS.removeCompletely]: true,
        [STORAGE_KEYS.chillMode]: false,
        [STORAGE_KEYS.statsBlocked]: 0,
        [STORAGE_KEYS.statsLast]: null,
      });
      STATE.enabled = Boolean(data[STORAGE_KEYS.enabled]);
      STATE.panelVisible = Boolean(data[STORAGE_KEYS.panel]);
      STATE.removeCompletely = Boolean(data[STORAGE_KEYS.removeCompletely]);
      STATE.chillMode = Boolean(data[STORAGE_KEYS.chillMode]);
      STATE.stats.blocked = Number(data[STORAGE_KEYS.statsBlocked] || 0);
      STATE.stats.lastAt = data[STORAGE_KEYS.statsLast] || null;
    } catch {}
    log('settings loaded', { ...STATE, panelEl: undefined });
  }

  async function saveSettings() {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.enabled]: STATE.enabled,
        [STORAGE_KEYS.panel]: STATE.panelVisible,
        [STORAGE_KEYS.removeCompletely]: STATE.removeCompletely,
        [STORAGE_KEYS.chillMode]: STATE.chillMode,
      });
    } catch {}
  }

  async function saveStats() {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.statsBlocked]: STATE.stats.blocked,
        [STORAGE_KEYS.statsLast]: STATE.stats.lastAt,
      });
    } catch {}
  }

  function updateCounter() {
    if (!STATE.panelEl) return;
    const counter = STATE.panelEl.querySelector('.counter');
    if (counter) counter.textContent = String(STATE.stats.blocked);
    const toggle = STATE.panelEl.querySelector('.toggle');
    if (toggle) toggle.textContent = STATE.enabled ? 'ON' : 'OFF';
  }

  function ensurePanel() {
    if (!STATE.panelVisible) return;
    if (STATE.panelEl && document.body.contains(STATE.panelEl)) {
      STATE.panelEl.style.display = 'block';
      updateCounter();
      return;
    }
    const toggle = el('button', { className: 'toggle', type: 'button' }, [
      STATE.enabled ? 'ON' : 'OFF',
    ]);
    const counter = el('span', { className: 'counter' }, [String(STATE.stats.blocked)]);
    counter.setAttribute('aria-live', 'polite');
    const card = el('div', { className: 'card' }, [
      el('div', { className: 'row' }, [el('span', {}, ['Ad Blocker:']), toggle, counter]),
    ]);
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Ad Blocker');
    const host = el('div', { id: 'tta-ad-panel' }, [card]);
    document.body.appendChild(host);
    STATE.panelEl = host;
    host.style.display = 'block';
    toggle.addEventListener('click', () => setEnabled(!STATE.enabled));
  }

  function hidePanelIfNeeded() {
    if (STATE.panelEl && !STATE.panelVisible) {
      try {
        STATE.panelEl.remove();
      } catch {}
      STATE.panelEl = null;
    }
  }

  // Undoes what a mode did to the ad element itself.
  function resetLook(node) {
    node.classList.remove('tta-chill');
    for (const prop of ['display', 'background', 'border', 'padding', 'margin']) {
      node.style[prop] = '';
    }
  }

  function unmark(node) {
    node.classList.remove('tta-ad-blocked');
    node.removeAttribute('data-tta-ad');
    node.removeAttribute('data-tta-mode');
    resetLook(node);
  }

  const markedAds = () => document.querySelectorAll('.tta-ad-blocked');

  // Ads whose content we have replaced: there is no label left in them to find.
  const replaced = new WeakSet();

  function replaceWithCat(node) {
    try {
      const img = el('img', { alt: 'Cute cat', src: randCat() });
      img.onerror = () => {
        img.onerror = null;
        img.src = CAT_FALLBACK;
      };
      const overlay = el('div', { className: 'tta-cat-overlay' }, [
        'Replaced an ad with a cute cat 🐱',
      ]);
      node.replaceChildren(el('div', { className: 'tta-cat-box' }, [img, overlay]));
      replaced.add(node);
      node.classList.add('tta-chill');
      Object.assign(node.style, {
        display: 'block',
        background: 'transparent',
        border: 'none',
        padding: '0',
        margin: '8px 0',
      });
    } catch {}
  }

  function showBlockedMessage(node) {
    const message = el('div', {}, [BLOCKED_TEXT]);
    message.style.cssText = BLOCKED_STYLE;
    node.replaceChildren(message);
    replaced.add(node);
  }

  function applyMode(node) {
    const mode = STATE.removeCompletely ? 'removed' : STATE.chillMode ? 'chill' : 'blocked';
    const previous = node.getAttribute('data-tta-mode');
    if (previous === mode) return;
    if (previous) resetLook(node);
    if (mode === 'removed') node.style.display = 'none';
    else if (mode === 'chill') replaceWithCat(node);
    else showBlockedMessage(node);
    node.setAttribute('data-tta-mode', mode);
  }

  // Ads already in the statistics. Kept apart from the CSS class, so turning the
  // blocker off and on again does not count the same ad twice.
  const counted = new WeakSet();

  // Applies the current mode to an ad. Returns true only for an ad seen for the
  // first time, so the caller counts each ad once.
  function processAd(node) {
    node.classList.add('tta-ad-blocked');
    node.setAttribute('data-tta-ad', '1');
    applyMode(node);
    if (counted.has(node)) return false;
    counted.add(node);
    STATE.stats.blocked += 1;
    STATE.stats.lastAt = new Date().toISOString();
    return true;
  }

  // Checks the posts that `roots` belong to or contain, and nothing else.
  function scan(roots) {
    const sel = window.TTASelectors;
    if (!sel) return;
    const ads = new Set();
    const posts = new Set();
    for (const root of roots) {
      for (const host of sel.findPromotedContainers(root)) ads.add(host);
      for (const post of sel.findPostArticles(root)) posts.add(post);
    }
    for (const post of posts) {
      if (ads.has(post)) continue;
      if (replaced.has(post) || sel.isPromotedPost(post)) ads.add(post);
      else if (post.getAttribute('data-tta-mode') === 'removed') {
        // X reused the hidden element for an ordinary post: bring it back.
        counted.delete(post);
        unmark(post);
      }
    }
    let newCount = 0;
    for (const ad of ads) if (processAd(ad)) newCount++;
    if (newCount > 0) {
      updateCounter();
      saveStats();
    }
  }

  function scanPage() {
    for (const ad of markedAds()) applyMode(ad); // the mode may have changed
    scan([document]);
  }

  // Changed nodes wait here for the next frame. That is the whole debounce: a burst of
  // mutations costs one pass, and an ad is normally hidden before it is painted.
  const changed = new Set();
  let frame = 0;

  function requestScan(node) {
    if (changed.size >= MAX_CHANGED) {
      changed.clear();
      changed.add(document);
    }
    changed.add(node);
    if (!frame) frame = requestAnimationFrame(flush);
  }

  function flush() {
    frame = 0;
    const roots = changed.has(document) ? [document] : [...changed].filter(n => n.isConnected);
    changed.clear();
    scan(roots);
    if (STATE.panelVisible && !STATE.panelEl?.isConnected) ensurePanel();
  }

  function onMutations(records) {
    for (const { target, addedNodes } of records) {
      // A change inside a post re-checks that post: its label may arrive late.
      if (target.closest('article')) requestScan(target);
      else for (const n of addedNodes) if (n.nodeType === Node.ELEMENT_NODE) requestScan(n);
    }
  }

  let watching = null; // AbortController of everything that runs while the blocker is on

  function start() {
    scanPage();
    if (watching) return;
    watching = new AbortController();
    const { signal } = watching;
    const observer = new MutationObserver(onMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    signal.addEventListener('abort', () => observer.disconnect());
    const onNavigate = () => requestScan(document);
    window.addEventListener('popstate', onNavigate, { signal });
    window.navigation?.addEventListener('navigatesuccess', onNavigate, { signal });
  }

  function stop() {
    watching?.abort();
    watching = null;
    window.cancelAnimationFrame(frame);
    frame = 0;
    changed.clear();
    markedAds().forEach(unmark);
  }

  function setEnabled(enabled) {
    STATE.enabled = enabled;
    updateCounter();
    saveSettings();
    if (enabled) start();
    else stop();
  }

  function handleMessage(msg, sendResponse) {
    switch (msg.name) {
      case 'TOGGLE_ENABLED':
        setEnabled(Boolean(msg.enabled));
        sendResponse?.({ ok: true });
        return true;
      case 'TOGGLE_PANEL':
        STATE.panelVisible = Boolean(msg.visible);
        saveSettings();
        if (STATE.panelVisible) ensurePanel();
        else hidePanelIfNeeded();
        sendResponse?.({ ok: true });
        return true;
      case 'UPDATE_SETTINGS':
        if (typeof msg.removeCompletely === 'boolean')
          STATE.removeCompletely = msg.removeCompletely;
        if (typeof msg.chillMode === 'boolean') STATE.chillMode = msg.chillMode;
        saveSettings();
        if (STATE.enabled) scanPage();
        sendResponse?.({ ok: true });
        return true;
      case 'GET_STATS':
        sendResponse?.({
          ok: true,
          stats: { blocked: STATE.stats.blocked, lastAt: STATE.stats.lastAt },
          settings: {
            enabled: STATE.enabled,
            panel: STATE.panelVisible,
            removeCompletely: STATE.removeCompletely,
            chillMode: STATE.chillMode,
          },
        });
        return true;
      case 'FORCE_REFRESH':
        markedAds().forEach(unmark);
        if (STATE.enabled) scanPage();
        sendResponse?.({ ok: true });
        return true;
      default:
        return false;
    }
  }

  function setupMessageBridge() {
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || msg.type !== 'TTA_ADBLOCK') return false;
        log('message', msg);
        return handleMessage(msg, sendResponse);
      });
    } catch {}
  }

  async function init() {
    ensureStyles();
    await loadSettings();
    if (STATE.panelVisible) ensurePanel();
    if (STATE.enabled) start();
    setupMessageBridge();
    log('ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
