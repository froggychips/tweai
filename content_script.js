// === TweAI content script ===

// The manifest injects the script into every iframe (all_frames + match_about_blank) to
// support X's nested frames, but the real timeline markup lives only in the top frame.
// Running the script in nested frames only doubles the MutationObserver and clutters the logs.
const TTA_IS_TOP_FRAME = (() => {
  try {
    return window.self === window.top;
  } catch {
    return false;
  }
})();

const STYLES = ['formal', 'casual', 'flirt'];
const LANGS = [
  ['auto', 'Auto'],
  ['ru', 'Русский'],
  ['en', 'English'],
  ['th', 'ไทย'],
  ['es', 'Español'],
  ['de', 'Deutsch'],
  ['fr', 'Français'],
  ['pt', 'Português'],
  ['it', 'Italiano'],
  ['ja', '日本語'],
  ['ar', 'العربية'],
  ['tr', 'Türkçe'],
];
const EMOJIS =
  '😀 😃 😄 😁 😆 😅 😂 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😝 😜 🤪 🤗 🤭 🤫 🤔 🤤 🤩 🤯 😎 🤓 🥳 😏 😒 🙄 😬 😮‍💨 😴 🤝 👍 👎 👋 🙏 💪 ✍️ ✌️ 🤞 👀 ❤️ 🧡 💛 💚 💙 💜 🤍 ⭐ ✨ 🔥 💡 📌'.split(
    /\s+/,
  );

const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const once = (el, key) => {
  if (!el || el[key]) return false;
  el[key] = true;
  return true;
};

// chrome.i18n with a graceful fallback. The content script may run before the API is
// fully initialized, so we catch exceptions and return an empty string.
const tta_i18n = key => {
  try {
    return chrome?.i18n?.getMessage(key) || '';
  } catch {
    return '';
  }
};
// UI string from _locales with an English fallback.
const t = (key, fallback) => tta_i18n(key) || fallback;
// Background error response → «Reply failed: <reason>», so the user sees
// what exactly broke (no key, model retired, budget limit).
const failText = (key, fallback, r) => {
  const base = t(key, fallback);
  const why = r?.error
    ? String(r.error)
        .replace(/^Error:\s*/, '')
        .slice(0, 160)
    : '';
  return why ? `${base}: ${why}` : base;
};

async function getPrefs() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'TTA_GET_PREFS' });
    return r?.ok ? r : { prefs: {}, uiLang: 'en' };
  } catch {
    return { prefs: {}, uiLang: 'en' };
  }
}

// Message to background; a lost connection is an ordinary { ok: false, error }.
async function ask(msg) {
  try {
    return (await chrome.runtime.sendMessage(msg)) || { ok: false };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

// Reply generation over a long-lived port: background sends start / delta / done /
// error / end (protocol — streamReply in background.js). stop() closes the port and
// background cancels the provider requests. The onError(index, r) handler gets
// index === undefined if the whole request failed (or the connection to the extension).
function streamGenerateReply(payload, { variants, onStart, onDelta, onDone, onError, onEnd } = {}) {
  let ended = false;
  let port;
  const finish = () => {
    if (ended) return;
    ended = true;
    try {
      port?.disconnect();
    } catch {}
    onEnd?.();
  };
  try {
    port = chrome.runtime.connect({ name: 'tta-stream' });
  } catch (e) {
    onError?.(undefined, { error: String(e) });
    finish();
    return { stop() {} };
  }
  port.onMessage.addListener(m => {
    if (ended) return;
    if (m?.type === 'start') onStart?.(m.variants);
    else if (m?.type === 'delta') onDelta?.(m.index, m.text);
    else if (m?.type === 'done') onDone?.(m.index, m.text);
    else if (m?.type === 'error') onError?.(m.index, m);
    else if (m?.type === 'end') finish();
  });
  // Port closed without 'end' — the service worker restarted or the extension was updated.
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (ended) return;
    onError?.(undefined, { error: t('cs_stream_lost', 'Connection to the extension was lost') });
    finish();
  });
  port.postMessage({ type: 'TTA_GENERATE_REPLY', payload, ...(variants ? { variants } : {}) });
  return { stop: finish };
}

// Detect the currently active X account handle for per-account persona override.
// X exposes the active handle on the side-nav account switcher.
function detectActiveHandle() {
  const switcher = TTASelectors.findAccountSwitcher();
  if (switcher) {
    const handleSpan = qsa('span', switcher).find(s => /^@/.test(s.textContent || ''));
    if (handleSpan) return handleSpan.textContent.trim().toLowerCase();
  }
  // Fallback: profile link in side nav (handle via URL)
  const profileLink = TTASelectors.findProfileLink();
  if (profileLink) {
    const href = profileLink.getAttribute('href') || '';
    const m = href.match(/^\/([A-Za-z0-9_]{1,15})$/);
    if (m) return ('@' + m[1]).toLowerCase();
  }
  return null;
}

function resolveActivePersona(prefs) {
  const handle = detectActiveHandle();
  if (handle && prefs?.accountPreferences?.[handle]?.persona) {
    return prefs.accountPreferences[handle].persona;
  }
  return prefs?.persona || 'default';
}

let personasPromise = null;
async function getPersonas() {
  if (!personasPromise) {
    personasPromise = (async () => {
      try {
        const r = await chrome.runtime.sendMessage({ type: 'TTA_LIST_PERSONAS' });
        return r?.ok && Array.isArray(r.personas)
          ? r.personas
          : [{ id: 'default', label: t('persona_default_label', 'Default') }];
      } catch {
        return [{ id: 'default', label: t('persona_default_label', 'Default') }];
      }
    })();
  }
  return personasPromise;
}

function fillPersonaSelect(select, personas, defaultId) {
  if (!select || select.options.length) return;
  for (const { id, label } of personas) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = label;
    if (id === defaultId) opt.selected = true;
    select.appendChild(opt);
  }
}

function getTweetText(article) {
  return TTASelectors.findTweetText(article);
}

function getAuthorId(article) {
  const a = TTASelectors.findAuthorLink(article);
  return a?.getAttribute('href')?.split('?')[0] || null;
}

function collectRecentTweetsOfAuthor(article, limit = 5) {
  const author = getAuthorId(article);
  const container = article.closest('main') || document;
  const out = [];
  for (const a of qsa('article[data-testid="tweet"], article[role="article"]', container)) {
    if (out.length >= limit) break;
    if (getAuthorId(a) === author) {
      const t = getTweetText(a);
      if (t) out.push('• ' + t);
    }
  }
  return out.join('\n');
}

// Returns null for pure reposts (no AI Reply button needed).
// Otherwise returns { type, text, quotedText, thread }.
function extractTweetPayload(article) {
  const socialCtx = qs('[data-testid="socialContext"]', article);
  const isRepost = /reposted|retweeted/i.test(socialCtx?.textContent || '');

  // Quoted tweet container: nested article or role="link" block inside article
  const quotedContainer =
    qs('[data-testid="tweet"] article', article) || qs('div[role="link"][tabindex="0"]', article);
  const quotedText = quotedContainer ? getTweetText(quotedContainer) : null;

  // Own text = tweetText nodes NOT inside the quoted container.
  // Use the same strategies as findTweetText, but by hand — we need to
  // filter out nodes that belong to the quoted block.
  let ownText = '';
  let textNodes = qsa('[data-testid="tweetText"]', article);
  if (!textNodes.length) textNodes = qsa('div[dir="auto"][lang], span[dir="auto"][lang]', article);
  for (const el of textNodes) {
    if (quotedContainer && quotedContainer.contains(el)) continue;
    ownText += (ownText ? '\n' : '') + el.innerText.trim();
  }

  // Pure repost: no own words, just re-sharing
  if (isRepost && !ownText) return null;

  const onTweetPage = /\/status\/\d+/.test(location.pathname);
  const thread = onTweetPage ? collectThreadAbove(article) : null;

  const type = quotedText ? 'quote' : thread?.length ? 'thread_reply' : 'original';

  return { type, text: ownText || getTweetText(article), quotedText, thread };
}

// ISO 639-1 code X put on the tweet text, or null. Posts without a language get codes of
// X's own (und, zxx, qme, qht…); two languages still go by their retired codes.
const X_LANG_ALIASES = { in: 'id', iw: 'he' };
function getTweetLanguage(article) {
  const lang = TTASelectors.findTweetAnchor(article).getAttribute('lang') || '';
  const code = lang.toLowerCase().match(/^([a-z]{2})(?:-|$)/)?.[1];
  return code ? X_LANG_ALIASES[code] || code : null;
}

// Collect up to 5 tweets above the given article on a status page,
// labelled by author handle so the model knows who said what.
function collectThreadAbove(article) {
  const all = qsa('article[data-testid="tweet"]');
  const idx = all.indexOf(article);
  if (idx <= 0) return [];
  return all
    .slice(Math.max(0, idx - 5), idx)
    .map(a => {
      const handle = (getAuthorId(a) || '').replace(/^\//, '').split('?')[0] || '?';
      const t = getTweetText(a);
      return t ? `@${handle}: ${t}` : null;
    })
    .filter(Boolean);
}

// In deep mode on a status page: collect only the author's own posts in this
// thread instead of their global recent tweets — more relevant signal.
function collectAuthorRepliesInThread(article) {
  const authorPath = getAuthorId(article);
  if (!authorPath) return '';
  const all = qsa('article[data-testid="tweet"]');
  const idx = all.indexOf(article);
  if (idx <= 0) return '';
  return all
    .slice(0, idx)
    .filter(a => getAuthorId(a) === authorPath)
    .map(a => getTweetText(a))
    .filter(Boolean)
    .map(t => '• ' + t)
    .join('\n');
}

async function collectDeepContext(article) {
  const authorPath = getAuthorId(article);
  const handle = authorPath ? authorPath.replace(/^\//, '').split('?')[0] : null;
  const onTweetPage = /\/status\/\d+/.test(location.pathname);

  // On a status page prefer the author's replies in this specific thread —
  // more relevant than their global recent tweets.
  let tweets = onTweetPage ? collectAuthorRepliesInThread(article) : '';

  // 1. If not on status page (or no thread replies found): MCP → DOM scan
  if (!tweets) {
    if (handle) {
      try {
        const r = await chrome.runtime.sendMessage({
          type: 'TTA_MCP_GET_TWEETS',
          handle,
          count: 5,
        });
        if (r?.ok && r.tweets?.length) tweets = r.tweets.map(t => '• ' + t).join('\n');
      } catch {}
    }
    if (!tweets) tweets = collectRecentTweetsOfAuthor(article, 5);
  }

  // 2. Profile context: read from local storage (populated by profile-scraper.js)
  let profileLine = '';
  if (handle) {
    try {
      const data = await new Promise(r => chrome.storage.local.get(['profileData'], o => r(o)));
      const p = data.profileData;
      if (p && p.username === handle) {
        const parts = [];
        if (p.bio) parts.push('Bio: ' + p.bio);
        if (p.followers != null) parts.push('Followers: ' + p.followers);
        if (parts.length) profileLine = parts.join(', ');
      }
    } catch {}
  }

  if (profileLine && tweets) return `Author profile: ${profileLine}\n\nRecent tweets:\n${tweets}`;
  if (profileLine) return `Author profile: ${profileLine}`;
  return tweets;
}

// Translation cache in storage.local. Unbounded, it grew forever and hit
// the quota (~10 MB), after which set failed silently. We store { v, at } and every
// CACHE_PRUNE_EVERY writes delete the oldest entries beyond CACHE_MAX.
const CACHE_PREFIX = 'tta:tr:';
const CACHE_MAX = 2000;
const CACHE_PRUNE_EVERY = 100;
let cacheWrites = 0;

const CACHE_KEY_TEXT = 512;
function translationKey(target, text) {
  const key = CACHE_PREFIX + target + ':' + text.slice(0, CACHE_KEY_TEXT);
  if (text.length <= CACHE_KEY_TEXT) return key;
  // Long posts may share an opening: tell them apart by a hash of the rest.
  let hash = 0;
  for (let i = CACHE_KEY_TEXT; i < text.length; i++)
    hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return `${key}:${text.length}:${hash}`;
}

const cacheGet = key =>
  new Promise(res =>
    chrome.storage.local.get([key], o => {
      const e = o[key];
      res(typeof e === 'string' ? e : e?.v); // string — old-format entry
    }),
  );

async function cacheSet(key, val) {
  await new Promise(res => chrome.storage.local.set({ [key]: { v: val, at: Date.now() } }, res));
  if (++cacheWrites % CACHE_PRUNE_EVERY === 0) pruneCache().catch(() => {});
}

async function pruneCache() {
  const all = await new Promise(res => chrome.storage.local.get(null, res));
  const keys = Object.keys(all).filter(k => k.startsWith(CACHE_PREFIX));
  if (keys.length <= CACHE_MAX) return;
  // Old-format entries are strings (they have String.prototype.at, so
  // we check the type explicitly); they have no timestamp, so delete them first.
  const ts = k => (typeof all[k] === 'object' && all[k] ? all[k].at || 0 : 0);
  keys.sort((a, b) => ts(a) - ts(b));
  await new Promise(res =>
    chrome.storage.local.remove(keys.slice(0, keys.length - CACHE_MAX), res),
  );
}

function applyPrefsToBlock(block, prefs) {
  block.style.setProperty(
    '--tta-font-family',
    prefs.fontFamily || 'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial',
  );
  block.style.setProperty('--tta-font-color', prefs.fontColor || '#D1D5DB');
  block.classList.toggle('bg-subtle', prefs.bgStyle === 'subtle');
  block.classList.toggle('bg-transparent', prefs.bgStyle !== 'subtle');
}

// === Block construction ===
function buildButton(className, text, title = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.title = title;
  return b;
}

function buildStopButton() {
  const b = buildButton('tta-stop', t('cs_stop', 'Stop'), t('cs_stop_title', 'Stop generating'));
  b.dataset.ttaAct = 'stop';
  b.hidden = true;
  return b;
}

// Where a draft appears: variant cards, the text itself (or progress, or an error), its
// translation, the edits and a status line. createDraft() brings it to life.
function buildDraftArea() {
  const area = document.createElement('div');
  area.className = 'tta-reply-out';
  const div = className => {
    const el = document.createElement('div');
    el.className = className;
    area.appendChild(el);
    return el;
  };

  const variants = div('tta-variants');
  variants.dataset.ttaVariants = '';
  variants.hidden = true;
  const body = div('tta-reply-body');
  body.dataset.ttaSection = 'suggested-reply';
  body.dir = 'auto';
  const translation = div('tta-draft-translation');
  translation.dir = 'auto';
  translation.hidden = true;

  const tools = div('tta-draft-tools');
  tools.hidden = true;
  for (const [kind, label] of [
    ['shorter', t('cs_refine_shorter', 'Shorter')],
    ['sharper', t('cs_refine_sharper', 'Sharper')],
    ['angle', t('cs_refine_angle', 'Another angle')],
  ]) {
    const b = buildButton('tta-copy', label);
    b.dataset.ttaRefine = kind;
    tools.appendChild(b);
  }
  const undo = buildButton('tta-copy', '↩', t('cs_refine_undo', 'Back to the previous draft'));
  undo.dataset.ttaUndo = '';
  const translate = buildButton('plain-link', t('cs_show_translation', 'show translation'));
  translate.dataset.ttaShowTranslation = '';
  tools.append(undo, translate);

  div('tta-reply-status').setAttribute('role', 'status');
  return area;
}

function buildBlock(auto, replyStyle) {
  const wrap = document.createElement('div');
  wrap.className = 'tta-translation';

  // Translation row
  const rowTranslate = document.createElement('div');
  rowTranslate.className = 'tta-row';

  const planet = document.createElement('span');
  planet.className = 'tta-planet';
  planet.dataset.ttaAct = 'translate';
  planet.title = t('cs_translate_title', 'Translate');
  if (!auto) planet.textContent = '🌐';

  const transText = document.createElement('div');
  transText.className = 'tta-translation-text';
  transText.dataset.ttaTranslation = '';
  transText.textContent = auto ? '…' : '—';

  rowTranslate.append(planet, transText);

  // Explain row
  const rowExplain = document.createElement('div');
  rowExplain.className = 'tta-row';

  const explainBtn = document.createElement('button');
  explainBtn.type = 'button';
  explainBtn.className = 'plain-link';
  explainBtn.dataset.ttaAct = 'explain';
  explainBtn.textContent = t('cs_explain', '🤖 Explain');
  rowExplain.appendChild(explainBtn);

  // Submenu
  const submenu = document.createElement('div');
  submenu.className = 'tta-submenu';
  submenu.hidden = true;

  const explainTitle = document.createElement('div');
  explainTitle.className = 'tta-explain-title';
  // Cyrillic А — prevents X from translating the label
  explainTitle.textContent = 'АI Analysis:';

  const explainBody = document.createElement('div');
  explainBody.className = 'tta-explain-body';
  explainBody.dataset.ttaSection = 'ai-analysis';

  // Composer (✍️) line
  const composeLine = buildComposerLine();

  // Reply controls
  const replyCtl = document.createElement('div');
  replyCtl.className = 'tta-reply-ctl';

  const replyBtn = document.createElement('button');
  replyBtn.type = 'button';
  replyBtn.className = 'btn';
  replyBtn.dataset.ttaAct = 'reply';
  replyBtn.textContent = t('cs_ai_reply', 'AI Reply');

  const deepLabel = document.createElement('label');
  deepLabel.title = t('cs_deep_title', 'Use author context');
  const deepCheckbox = document.createElement('input');
  deepCheckbox.type = 'checkbox';
  deepCheckbox.dataset.ttaDeep = '';
  deepLabel.append(deepCheckbox, document.createTextNode(' ' + t('cs_deep', 'Deep')));

  const styleLabel = document.createElement('label');
  styleLabel.dataset.styleSelectWrap = '';
  const styleSelect = document.createElement('select');
  styleSelect.dataset.styleSelect = '';
  for (const value of STYLES) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = t('cs_style_' + value, value);
    if (value === (replyStyle || 'formal')) opt.selected = true;
    styleSelect.appendChild(opt);
  }
  // Remember the tone choice so it becomes the default for the next tweets.
  styleSelect.addEventListener('change', () => {
    chrome.runtime
      .sendMessage({ type: 'TTA_SET_REPLY_STYLE', style: styleSelect.value })
      .catch(() => {});
  });
  styleLabel.appendChild(styleSelect);

  const personaLabel = document.createElement('label');
  personaLabel.dataset.personaSelectWrap = '';
  const personaSelect = document.createElement('select');
  personaSelect.dataset.personaSelect = '';
  // Personas populated lazily via TTA_LIST_PERSONAS
  personaLabel.appendChild(personaSelect);

  const censorLabel = document.createElement('label');
  censorLabel.className = 'nocensor';
  censorLabel.title = t('cs_nocensor_title', 'Drop politeness filters (stays SFW)');
  const censorCheckbox = document.createElement('input');
  censorCheckbox.type = 'checkbox';
  censorCheckbox.dataset.ttaCensor = '';
  censorLabel.append(
    censorCheckbox,
    document.createTextNode(' ' + (tta_i18n('cs_nocensor') || 'no filter')),
  );

  replyCtl.append(replyBtn, buildStopButton(), deepLabel, styleLabel, personaLabel, censorLabel);

  // Reply output
  const replyOut = buildDraftArea();
  const replyCopyLine = document.createElement('div');
  replyCopyLine.className = 'tta-copyline';
  replyCopyLine.appendChild(
    buildButton(
      'tta-copy tta-copy-reply',
      t('cs_tweet', 'Tweet'),
      t('cs_insert_title', 'Insert into reply composer'),
    ),
  );
  replyOut.appendChild(replyCopyLine);

  submenu.append(explainTitle, explainBody, composeLine, replyCtl, replyOut);
  wrap.append(rowTranslate, rowExplain, submenu);

  return wrap;
}

function buildComposerLine() {
  const line = document.createElement('div');
  line.className = 'tta-compose-line';

  const emojiBtn = document.createElement('button');
  emojiBtn.type = 'button';
  emojiBtn.className = 'tta-emoji-btn';
  emojiBtn.title = tta_i18n('cs_emoji_title') || 'Emoji';
  emojiBtn.textContent = '😊';

  const emojiPanel = document.createElement('div');
  emojiPanel.className = 'tta-emoji-panel';
  emojiPanel.hidden = true;

  const composeBtn = document.createElement('button');
  composeBtn.type = 'button';
  composeBtn.className = 'tta-compose-btn';
  composeBtn.title = tta_i18n('cs_compose_title') || 'Write a prompt';
  composeBtn.textContent = '✍️';

  const input = document.createElement('textarea');
  input.className = 'tta-compose-input';
  input.maxLength = 2000; // MAX_INSTRUCTION in background.js
  input.placeholder = tta_i18n('cs_compose_ph_post') || 'Your prompt for this post…';

  composeBtn.addEventListener('click', () => {
    input.classList.toggle('show');
    if (input.classList.contains('show')) input.focus();
  });

  for (const e of EMOJIS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tta-emoji-item';
    b.textContent = e;
    b.addEventListener('click', () => {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? input.value.length;
      input.value = input.value.slice(0, start) + e + input.value.slice(end);
      const caret = start + e.length;
      try {
        input.setSelectionRange(caret, caret);
      } catch {}
      input.focus();
    });
    emojiPanel.appendChild(b);
  }

  emojiBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    emojiPanel.hidden = !emojiPanel.hidden;
  });

  line.append(emojiBtn, emojiPanel, composeBtn, input);
  return line;
}

// Enter in the prompt field generates, Shift+Enter starts a new line, Esc stops.
function wirePrompt(input, draft, generate) {
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && draft.stop()) {
      // Handled: X must not close its dialog on the same key press.
      ev.preventDefault();
      ev.stopPropagation();
    }
    // isComposing: this Enter only confirms a word in an IME (Japanese, Chinese).
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
    ev.preventDefault();
    if (input.value.trim()) generate();
  });
}

// A single shared handler for closing emoji panels across the whole document. Previously
// every tweet attached its own capture listener to document and never removed it —
// after a long scroll, thousands of handlers fired on every click.
document.addEventListener(
  'click',
  e => {
    for (const panel of document.querySelectorAll('.tta-emoji-panel:not([hidden])')) {
      const btn = panel.parentElement?.querySelector('.tta-emoji-btn');
      if (!panel.contains(e.target) && e.target !== btn) panel.hidden = true;
    }
  },
  true,
);

// === Post language ===

// ISO 639-1 code from a language tag, or null. X tags posts that have no language
// (media, links or hashtags only) with three-letter codes: und, zxx, qme, qht, qam, art.
const LANG_ALIASES = { iw: 'he', in: 'id', fil: 'tl' };
function langCode(tag) {
  const primary = String(tag || '')
    .toLowerCase()
    .split(/[-_]/)[0];
  const code = LANG_ALIASES[primary] || primary;
  return /^[a-z]{2}$/.test(code) ? code : null;
}

// The language X detected for the post (`lang` on the text node), or null if unknown.
function tweetLang(article) {
  return langCode(TTASelectors.findTweetAnchor(article).getAttribute('lang'));
}

// Chrome's local detector, for posts X did not tag. null unless Chrome is confident.
function detectLangLocal(text) {
  return new Promise(resolve => {
    try {
      chrome.i18n.detectLanguage(text, r =>
        resolve(r?.isReliable ? langCode(r.languages?.[0]?.language) : null),
      );
    } catch {
      resolve(null);
    }
  });
}

// Whether auto-translate should handle a post in this language. An unknown language
// goes through: the background still skips posts it finds to be in the target language.
function wantsAutoTranslate(lang, target, prefs) {
  if (!lang) return true;
  if (lang === target) return false;
  const picked = prefs?.autoTranslateLangs || [];
  if (!picked.length) return true;
  return picked.includes(lang) === (prefs.autoTranslateMode === 'only');
}

// === Translation queue ===
// IntersectionObserver starts a translation for every post that scrolls into view;
// with fast scrolling that's dozens of concurrent AI requests (and 429s with retries).
// We cap concurrency and merge identical requests (retweets of the same text).
const TRANSLATE_CONCURRENCY = 3;
let translateActive = 0;
const translateWaiting = [];
const translateInflight = new Map();

function withTranslateSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      translateActive++;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          translateActive--;
          translateWaiting.shift()?.();
        });
    };
    if (translateActive < TRANSLATE_CONCURRENCY) run();
    else translateWaiting.push(run);
  });
}

function requestTranslation(key, text, target, lang) {
  if (translateInflight.has(key)) return translateInflight.get(key);
  const p = withTranslateSlot(() =>
    chrome.runtime.sendMessage({ type: 'TTA_TRANSLATE_TWEET', payload: { text, target, lang } }),
  ).finally(() => translateInflight.delete(key));
  translateInflight.set(key, p);
  return p;
}

// === Action handlers ===
// Nothing was translated automatically: leave 🌐 to do it by hand, not a pending "…".
function offerManualTranslate(block, text = '—') {
  block.querySelector('[data-tta-act="translate"]').textContent = '🌐';
  block.querySelector('[data-tta-translation]').textContent = text;
}

// lang — the post language according to X, if it named one.
async function runTranslate(block, text, target, { lang = null, manual = false } = {}) {
  const transEl = block.querySelector('[data-tta-translation]');
  const key = translationKey(target, text);
  const cached = await cacheGet(key);
  if (cached) {
    transEl.textContent = cached + ' ' + t('cs_cached', '(cached)');
    return;
  }
  transEl.textContent = t('cs_translating', 'Translating…');
  try {
    const r = await requestTranslation(key, text, target, lang);
    if (r?.ok && r.skipped) {
      // Already in the target language. A click still deserves an answer.
      offerManualTranslate(
        block,
        manual ? t('cs_same_lang', 'Already in your target language') : undefined,
      );
    } else if (r?.ok) {
      transEl.textContent = r.text;
      cacheSet(key, r.text).catch(() => {}); // a failed cache write must not hide the translation
    } else {
      offerManualTranslate(block, failText('cs_translation_failed', 'Translation failed', r));
    }
  } catch {
    offerManualTranslate(
      block,
      orphaned() ? undefined : t('cs_translation_failed', 'Translation failed'),
    );
  }
}

// Rich editors (Draft.js in X's composer, Lexical) own their DOM: text typed in with
// execCommand crashes Draft.js on the next render and is doubled or lost in Lexical. Both
// take a paste event and cancel it. Plain fields ignore a synthetic paste — type into those.
function ttaInsertText(box, text) {
  if (!box || typeof text !== 'string' || !text) return false;
  box.focus();
  if (box.isContentEditable) {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    if (!box.dispatchEvent(paste)) return true; // cancelled: the editor inserted the text itself
  }
  return document.execCommand('insertText', false, text);
}

const REPLY_BOX_POLL_MS = 100;
const REPLY_BOX_TRIES = 30; // ~3 s
const REPLY_BOX_SETTLED = 15; // ~1.5 s without a dialog → X left the inline box in charge

// Presses X's reply button and waits for the field it opens; null if none came up.
async function openReplyBox(article) {
  const find = TTASelectors.replyBoxLookup(article);
  const open = find(); // the post is already shown above X's reply box
  if (open) return open;
  TTASelectors.findReplyButton(article)?.click();
  for (let i = 1; i <= REPLY_BOX_TRIES; i++) {
    await new Promise(r => setTimeout(r, REPLY_BOX_POLL_MS));
    const box = find({ settled: i >= REPLY_BOX_SETTLED, last: i === REPLY_BOX_TRIES });
    if (box) return box;
  }
  return null;
}

// N reply variant cards; each is filled by its own stream. Clicking a finished card
// calls pick(text), which makes it the draft (or returns false if it can't right now).
function buildVariantCards(box, n, pick) {
  const hint = document.createElement('div');
  hint.className = 'tta-variants-hint';
  hint.textContent = t('cs_pick_variant', 'Pick a draft:');
  box.append(hint);
  box.hidden = false;
  const cards = [];
  for (let i = 0; i < n; i++) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'tta-variant';
    el.dataset.ttaVariant = String(i);
    el.title = t('cs_variant_title', 'Use this draft');
    el.textContent = '…';
    let text = '';
    let state = 'pending'; // pending → ready | failed
    el.addEventListener('click', ev => {
      ev.preventDefault();
      if (state !== 'ready' || !text || !pick(text)) return;
      for (const c of box.querySelectorAll('.tta-variant')) c.classList.remove('selected');
      el.classList.add('selected');
    });
    cards.push({
      append(d) {
        text += d;
        el.textContent = text;
      },
      finish(final) {
        if (state !== 'pending') return;
        if (typeof final === 'string' && final) text = final;
        state = text ? 'ready' : 'failed';
        el.textContent = text || '—';
        el.disabled = !text;
      },
      fail(msg) {
        state = 'failed';
        el.textContent = msg;
        el.disabled = true;
        el.classList.add('failed');
      },
    });
    box.append(el);
  }
  return cards;
}

// === Reply draft ===
// Runs one draft area: generating, edits, "↩", inserting. The draft lives in this closure
// and is never read back from the page: the same element also shows "Generating…" and
// errors, and those must not end up in X's composer.
//   insertBtn    enabled only while there is a draft
//   stopBtn      visible while generating; startBtn (optional) is disabled meanwhile
//   insert       async (text, payload, say) → { ok, text }: puts the draft into X's field.
//                `text` is what had to go there; say() shows a line of progress
//   translateTo  payload → language to offer "show translation" in, or null
function createDraft(area, { insertBtn, stopBtn, startBtn, insert, translateTo = () => null }) {
  const body = qs('[data-tta-section="suggested-reply"]', area);
  const variantsBox = qs('[data-tta-variants]', area);
  const translation = qs('.tta-draft-translation', area);
  const tools = qs('.tta-draft-tools', area);
  const undoBtn = qs('[data-tta-undo]', tools);
  const translateBtn = qs('[data-tta-show-translation]', tools);
  const status = qs('.tta-reply-status', area);

  let draft = ''; // '' — there is none
  let earlier = []; // drafts the current one was edited from
  let payload = null; // what the draft was generated from; edits send it again
  let run = null; // the generation in progress
  let inserting = false;

  const refresh = () => {
    insertBtn.disabled = !draft || inserting;
    stopBtn.hidden = !run;
    if (startBtn) startBtn.disabled = Boolean(run);
    tools.hidden = !draft && !run?.edit;
    for (const b of tools.children) b.disabled = Boolean(run);
    undoBtn.hidden = !earlier.length;
    translateBtn.hidden = !translation.hidden || !payload || !translateTo(payload);
  };
  const setDraft = text => {
    draft = text;
    body.textContent = text;
    status.textContent = '';
    translation.hidden = true;
    refresh();
  };
  const pick = text => {
    if (run?.edit) return false;
    earlier = [];
    setDraft(text);
    return true;
  };

  // `request` builds the payload and may take a while (author context), so the area is
  // locked before it is called. An edit that brings nothing puts the previous draft back.
  async function generate(request, { variants, edit = false } = {}) {
    if (run) return;
    const previous = edit ? draft : '';
    const current = { edit, stopped: false, stream: null };
    run = current;
    if (!edit) {
      earlier = [];
      variantsBox.replaceChildren();
      variantsBox.hidden = true;
    }
    setDraft('');
    body.textContent = t('cs_generating', 'Generating…');

    let cards = null;
    let text = '';
    let failure = '';
    const finish = () => {
      if (run !== current) return;
      run = null;
      if (cards) {
        cards.forEach(c => c.finish());
        refresh();
        if (failure) status.textContent = failure;
        return;
      }
      if (!failure && text.trim()) {
        if (edit) earlier.push(previous);
        return setDraft(text);
      }
      if (!failure && !current.stopped)
        failure = failText('cs_reply_failed', 'Reply failed', {
          error: t('cs_empty_reply', 'the model returned an empty reply'),
        });
      setDraft(previous);
      (edit ? status : body).textContent = failure;
    };
    current.stop = () => {
      current.stopped = true;
      if (current.stream) current.stream.stop();
      else finish();
    };

    try {
      const built = await request();
      if (run !== current) return; // stopped while the context was being collected
      payload = built;
    } catch (e) {
      failure = failText('cs_reply_failed', 'Reply failed', { error: e });
      return finish();
    }
    current.stream = streamGenerateReply(payload, {
      variants,
      onStart: n => {
        if (n < 2) return;
        cards = buildVariantCards(variantsBox, n, pick);
        body.textContent = '';
      },
      onDelta: (i, d) => {
        if (cards) return cards[i]?.append(d);
        text += d;
        body.textContent = text;
      },
      onDone: (i, full) => {
        if (cards) return cards[i]?.finish(full);
        if (full) text = full;
      },
      onError: (i, r) => {
        const msg = failText('cs_reply_failed', 'Reply failed', r);
        if (cards && i != null) return cards[i]?.fail(msg);
        failure = msg;
      },
      onEnd: finish,
    });
  }

  function stop() {
    if (!run) return false;
    run.stop();
    return true;
  }

  // Our buttons sit inside X's post, where a click may open the post.
  const onClick = (el, fn) =>
    el.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      fn();
    });

  onClick(stopBtn, stop);
  onClick(undoBtn, () => setDraft(earlier.pop()));
  for (const b of qsa('[data-tta-refine]', tools)) {
    onClick(b, () => {
      const refine = { kind: b.dataset.ttaRefine, draft };
      generate(() => ({ ...payload, refine }), { variants: 1, edit: true });
    });
  }
  onClick(translateBtn, async () => {
    const shown = draft;
    status.textContent = '';
    translation.textContent = t('cs_translating', 'Translating…');
    translation.hidden = false;
    refresh();
    const r = await ask({
      type: 'TTA_TRANSLATE_TWEET',
      payload: { text: shown, target: translateTo(payload) },
    });
    if (draft !== shown) return;
    if (r.ok) translation.textContent = r.text;
    else {
      translation.hidden = true;
      status.textContent = failText('cs_translation_failed', 'Translation failed', r);
      refresh();
    }
  });
  onClick(insertBtn, async () => {
    if (!draft || inserting) return;
    inserting = true;
    refresh();
    const say = text => {
      status.textContent = text;
    };
    say('');
    const r = await insert(draft, payload, say);
    if (!r.ok) {
      try {
        await navigator.clipboard.writeText(r.text);
        say(t('cs_insert_copied', "Couldn't put the text into X's field. It's copied: paste it."));
      } catch {
        // With replyLanguage 'mine' the text to insert is not the draft itself — show it.
        if (r.text !== draft) {
          translation.textContent = r.text;
          translation.hidden = false;
        }
        say(t('cs_insert_failed', "Couldn't put the text into X's field. Copy it from above."));
      }
    }
    inserting = false;
    refresh();
  });

  refresh();
  return { generate, stop };
}

// AI Reply, the ✍️ prompt and the Tweet button of one post.
function wireReply(article, submenu, txt) {
  const q = sel => submenu.querySelector(sel);
  const input = q('.tta-compose-input');
  let userLang = 'en';

  const request = async () => {
    const instruction = input.value.trim();
    // A prompt left in the closed field counts too, so show what the reply is based on.
    if (instruction) input.classList.add('show');
    const deepContext = q('[data-tta-deep]').checked;
    const payload = {
      // Extracted at click time — thread context may have loaded since attach.
      tweetPayload: extractTweetPayload(article) || { type: 'original', text: txt },
      tweetLang: getTweetLanguage(article),
      style: q('[data-style-select]').value || 'formal',
      persona: q('[data-persona-select]').value || 'default',
      censorshipOff: q('[data-tta-censor]').checked,
      deepContext,
      instruction,
    };
    const [{ prefs, uiLang }, context] = await Promise.all([
      getPrefs(),
      deepContext ? collectDeepContext(article) : '',
    ]);
    const target = prefs?.targetLanguage || 'auto';
    userLang = target === 'auto' ? (uiLang || 'en').slice(0, 2) : target;
    const replyLanguage = prefs?.replyLanguage === 'mine' ? 'mine' : 'tweet';
    return { ...payload, context, replyLanguage };
  };

  // replyLanguage 'mine': the draft is in the user's language, the post gets a translation.
  async function toTweetLanguage(text, lang) {
    let target = lang;
    if (!target) {
      const r = await ask({ type: 'TTA_DETECT_LANGUAGE', payload: { text: txt } });
      if (!r.ok) return r;
      target = r.iso;
    }
    if (!target || target === 'und' || target === userLang) return { ok: true, text };
    return ask({ type: 'TTA_TRANSLATE_TWEET', payload: { text, target } });
  }

  const draft = createDraft(q('.tta-reply-out'), {
    insertBtn: q('.tta-copy-reply'),
    stopBtn: q('[data-tta-act="stop"]'),
    startBtn: q('[data-tta-act="reply"]'),
    // The draft is in the tweet's language: offer a translation if the user may not read it.
    translateTo: p => (p.replyLanguage === 'tweet' && p.tweetLang !== userLang ? userLang : null),
    insert: async (text, payload, say) => {
      if (payload.replyLanguage === 'mine') {
        say(t('cs_translating', 'Translating…'));
        const r = await toTweetLanguage(text, payload.tweetLang);
        if (r.ok && r.text) text = r.text;
        say(r.ok ? '' : failText('cs_translation_failed', 'Translation failed', r));
      }
      return { ok: ttaInsertText(await openReplyBox(article), text), text };
    },
  });
  q('[data-tta-act="reply"]').addEventListener('click', () => draft.generate(request));
  // A prompt sent with Enter always gives a single draft.
  wirePrompt(input, draft, () => draft.generate(request, { variants: 1 }));
}

async function attachToTweet(article) {
  if (!once(article, '__ttaAttached')) return;
  const tweetPayload = extractTweetPayload(article);
  // Pure repost with no author comment — translation/explain still works, reply skipped
  const txt = tweetPayload?.text || getTweetText(article);
  if (!txt) {
    delete article.__ttaAttached;
    return;
  }
  const { prefs, uiLang } = await getPrefs();
  if (orphaned()) return;
  // The real language, not 'auto': translations are cached per language, and the browser
  // language can change.
  const targetPref = prefs?.targetLanguage || 'auto';
  const target = langCode(targetPref === 'auto' ? uiLang : targetPref) || targetPref;
  const lang = tweetLang(article);
  const auto = !!prefs?.autoTranslateTweets && wantsAutoTranslate(lang, target, prefs);

  const block = buildBlock(auto, prefs?.replyStyle);
  applyPrefsToBlock(block, prefs || {});
  const anchor = TTASelectors.findTweetAnchor(article);
  anchor.insertAdjacentElement('afterend', block);

  const submenu = block.querySelector('.tta-submenu');
  const translateBtn = block.querySelector('[data-tta-act="translate"]');
  const personaSelect = submenu.querySelector('[data-persona-select]');
  getPersonas().then(personas =>
    fillPersonaSelect(personaSelect, personas, resolveActivePersona(prefs)),
  );

  // No reply controls for pure reposts — author said nothing
  if (tweetPayload) wireReply(article, submenu, txt);
  else {
    for (const el of qsa('.tta-compose-line, .tta-reply-ctl, .tta-reply-out', submenu)) el.remove();
  }

  translateBtn.addEventListener('click', () =>
    runTranslate(block, txt, target, { lang, manual: true }),
  );
  if (auto) {
    const io = new IntersectionObserver(
      async entries => {
        if (!entries.some(e => e.isIntersecting)) return;
        io.disconnect();
        if (orphaned()) return offerManualTranslate(block);
        // X did not name the language: ask Chrome before paying for a translation.
        if (!lang && !wantsAutoTranslate(await detectLangLocal(txt), target, prefs))
          return offerManualTranslate(block);
        runTranslate(block, txt, target, { lang });
      },
      { threshold: 0.1 },
    );
    io.observe(block);
  }

  // Explain
  block.querySelector('[data-tta-act="explain"]').addEventListener('click', async () => {
    submenu.hidden = false;
    const explainEl = submenu.querySelector('[data-tta-section="ai-analysis"]');
    explainEl.textContent = t('cs_analyzing', 'Analyzing…');
    try {
      const r = await chrome.runtime.sendMessage({ type: 'TTA_EXPLAIN', payload: { text: txt } });
      explainEl.textContent = r?.ok ? r.text : failText('cs_analyze_failed', 'Analyze failed', r);
    } catch {
      explainEl.textContent = t('cs_analyze_failed', 'Analyze failed');
    }
  });
}

// === DM support ===
// The prompt line above the message box: Enter drafts a message, Insert puts the draft into
// the box. The conversation is neither read nor sent anywhere — only the prompt is.
function attachToDmComposer(area) {
  if (!once(area, '__ttaDM')) return;
  const parent = area.parentElement;
  if (!parent || parent.querySelector('.tta-compose-line')) return;

  const line = buildComposerLine();
  const input = line.querySelector('.tta-compose-input');
  input.placeholder = tta_i18n('cs_compose_ph_dm') || 'Your prompt for this DM…';
  const stopBtn = buildStopButton();
  const draftArea = buildDraftArea();
  line.append(stopBtn, draftArea);
  parent.insertBefore(line, area);

  const insertBtn = buildButton(
    'tta-copy tta-dm-reply',
    t('cs_insert_dm', 'Insert'),
    t('cs_insert_dm_title', 'Insert into the message box'),
  );
  insertBtn.style.marginLeft = '6px';
  parent.appendChild(insertBtn);

  const draft = createDraft(draftArea, {
    insertBtn,
    stopBtn,
    insert: async text => {
      // X may have replaced the box since the line was attached.
      const box = area.isConnected ? area : TTASelectors.findDmComposers(parent)[0];
      return { ok: ttaInsertText(box, text), text };
    },
  });
  wirePrompt(input, draft, () =>
    draft.generate(
      async () => {
        const instruction = input.value.trim();
        const { prefs } = await getPrefs();
        return {
          tweetPayload: { type: 'dm' },
          instruction,
          style: prefs?.replyStyle || 'formal',
          persona: resolveActivePersona(prefs),
        };
      },
      { variants: 1 },
    ),
  );
}

// === Settings popup hook ===
function wireSettings(root) {
  const sel =
    '[data-tta-act="settings"], .tta-open-settings, button[aria-label="Settings"], a[href="#tta-settings"]';
  for (const el of root.querySelectorAll(sel)) {
    if (!once(el, '__ttaSettingsWired')) continue;
    el.addEventListener(
      'click',
      async e => {
        e.preventDefault();
        e.stopPropagation();
        try {
          const r = await chrome.runtime.sendMessage({ type: 'TTA_OPEN_SETTINGS' });
          if (!r?.ok) chrome.runtime.openOptionsPage?.();
        } catch {
          chrome.runtime.openOptionsPage?.();
        }
      },
      true,
    );
  }
}

// === DOM cleanup (X-injected labels) ===
// X sometimes injects localized placeholders next to a tweet ("Перевести пост" in the ru UI,
// "Translate post" in the en UI). The list is extensible — add locales as they're found.
const X_LEGACY_TRANSLATE_LABELS = new Set(['Перевести пост', 'Translate post']);
function cleanupXLabels(root) {
  const spans = root.matches?.('span') ? [root] : [];
  for (const el of [...spans, ...root.querySelectorAll('span')]) {
    const t = el.textContent?.trim();
    if (t && X_LEGACY_TRANSLATE_LABELS.has(t)) el.remove();
  }
}

// === Extension gone from under an open tab ===
// After an update, a reload or a removal of the extension this script keeps running on
// the page, but every chrome.* call fails ("Extension context invalidated") and only a
// page reload helps. Say so instead of letting each button fail on its own.
const OWN_CONTROLS =
  ':is(.tta-translation, .tta-compose-line) :is(button, select, input, textarea, label, [data-tta-act]), [class^="tta-dm-"]';
let pageObserver = null;
let reloadNotice = null;
let reloadNoticeShown = false;

// True once the extension is gone. The first call also stops the page observer and
// shows the notice.
function orphaned() {
  try {
    if (chrome.runtime?.id) return false;
  } catch {}
  pageObserver?.disconnect();
  if (!reloadNoticeShown) showReloadNotice();
  return true;
}

function showReloadNotice() {
  reloadNoticeShown = true;
  if (!reloadNotice.isConnected) document.body.append(reloadNotice);
}

// Built on startup: chrome.i18n is gone by the time the notice is needed.
function buildReloadNotice() {
  const box = document.createElement('div');
  box.className = 'tta-reload-notice';
  box.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = t('cs_reload_notice', 'TweAI was updated or turned off. Reload this tab.');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'tta-reload-btn';
  reload.textContent = t('cs_reload', 'Reload');
  reload.addEventListener('click', () => location.reload());
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tta-reload-close';
  close.setAttribute('aria-label', t('btn_close', 'Close'));
  close.textContent = '×';
  close.addEventListener('click', () => box.remove());
  box.append(text, reload, close);
  return box;
}

// In an orphaned tab a click or Enter on our controls brings the notice back instead of
// failing. Plain typing goes through, so a half-written prompt can still be copied out.
function onOwnControl(e) {
  if (!e.target.closest?.(OWN_CONTROLS) || !orphaned()) return;
  if (e.type === 'keydown' && (e.key !== 'Enter' || e.shiftKey)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  showReloadNotice();
}

// === Observer + scheduler ===
// Previously every mutation (200 ms debounce) triggered a full pass over the document:
// all <article> and all <span> elements. On a long feed that's thousands of nodes per
// loaded tweet. Now we process only the added nodes; a full pass happens
// on startup and navigation, or if too many nodes were added in a single tick.
const SCAN_DEBOUNCE_MS = 200;
const MAX_INCREMENTAL_ROOTS = 60;
let scanTimer = null;
let fullScanPending = false;
const pendingRoots = new Set();

function scheduleScan(roots) {
  if (roots) for (const r of roots) pendingRoots.add(r);
  else fullScanPending = true;
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(flushScan, SCAN_DEBOUNCE_MS);
}

// Our own prompt field comes with every post and says nothing about messages.
const X_TEXT_FIELD = 'textarea:not(.tta-compose-input), [role="textbox"]';

function flushScan() {
  scanTimer = null;
  if (orphaned()) return;
  const roots = [...pendingRoots].filter(r => r.isConnected);
  pendingRoots.clear();
  if (fullScanPending || roots.length > MAX_INCREMENTAL_ROOTS) {
    fullScanPending = false;
    scan();
    return;
  }
  if (!roots.length) return;
  const articles = new Set();
  let maybeDm = /^\/(messages|i\/chat)/.test(location.pathname);
  for (const root of roots) {
    const own = root.closest?.('article');
    if (own) articles.add(own);
    for (const a of root.querySelectorAll('article')) articles.add(a);
    if (!maybeDm && (root.matches?.(X_TEXT_FIELD) || root.querySelector(X_TEXT_FIELD)))
      maybeDm = true;
    wireSettings(root);
    cleanupXLabels(root);
  }
  for (const a of articles) attachToTweet(a);
  // findDmComposers records misses in selector health — call it only when
  // the added nodes contain an input field or we're in the Messages section.
  if (maybeDm) for (const dm of TTASelectors.findDmComposers(document)) attachToDmComposer(dm);
}

function scan() {
  for (const a of qsa('article')) attachToTweet(a);
  for (const dm of TTASelectors.findDmComposers(document)) attachToDmComposer(dm);
  wireSettings(document);
  cleanupXLabels(document);
}

function onMutations(records) {
  const roots = [];
  for (const m of records) {
    for (const n of m.addedNodes) {
      if (n.nodeType === 1) roots.push(n);
      else if (n.parentElement) roots.push(n.parentElement); // text was appended to an already-inserted node
    }
  }
  if (roots.length) scheduleScan(roots);
}

function boot() {
  reloadNotice = buildReloadNotice();
  for (const type of ['click', 'keydown', 'change'])
    document.addEventListener(type, onOwnControl, true);
  scan();
  pageObserver = new MutationObserver(onMutations);
  pageObserver.observe(document.documentElement, { childList: true, subtree: true });
  const fullScan = () => scheduleScan();
  addEventListener('popstate', fullScan);
  document.addEventListener('visibilitychange', fullScan);
  if ('navigation' in window) {
    try {
      navigation.addEventListener('navigatesuccess', fullScan);
    } catch {}
  }
}

if (TTA_IS_TOP_FRAME) {
  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
}
