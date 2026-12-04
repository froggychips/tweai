// Loads selectors.js + content_script.js into a jsdom window with a fake chrome.*.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const read = p => fs.readFileSync(fileURLToPath(new URL('../../' + p, import.meta.url)), 'utf8');
const SELECTORS = read('selectors.js');
const CONTENT = read('content_script.js');

/**
 * @param {string} body  HTML placed into <body>
 * @param {object} [opts]
 * @param {string} [opts.url]
 * @param {(msg: any) => any} [opts.onMessage]  background stub; may return a Promise
 */
export function loadContentScript(body, opts = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${body}</body></html>`, {
    url: opts.url || 'https://x.com/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  // jsdom не реализует innerText.
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; },
    set(v) { this.textContent = v; },
  });
  const observed = [];
  window.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; observed.push(this); }
    observe(el) { this.el = el; }
    disconnect() { this.disconnected = true; }
    fire() { this.cb([{ isIntersecting: true, target: this.el }]); }
  };
  const localData = {};
  const messages = [];
  const onMessage = opts.onMessage || (() => ({ ok: true }));
  window.chrome = {
    runtime: {
      id: 'self',
      sendMessage: async msg => {
        messages.push(msg);
        if (msg.type === 'TTA_GET_PREFS' && !opts.prefsHandled) {
          const r = await onMessage(msg);
          return r ?? { ok: true, prefs: { autoTranslateTweets: false }, uiLang: 'en' };
        }
        return onMessage(msg);
      },
      openOptionsPage() {},
    },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const k of keys === null ? Object.keys(localData) : [].concat(keys)) if (k in localData) out[k] = localData[k];
          cb(out);
        },
        set(values, cb) { Object.assign(localData, values); cb && cb(); },
        remove(keys, cb) { for (const k of [].concat(keys)) delete localData[k]; cb && cb(); },
      },
    },
    i18n: { getMessage: () => '' },
  };
  window.eval(SELECTORS);
  window.eval(CONTENT);
  const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
  return { window, document: window.document, run: code => window.eval(code), messages, observed, localData, tick };
}

export const tweet = ({ handle = 'alice', text = 'Hello world', extra = '', social = '' } = {}) => `
  <article data-testid="tweet" role="article">
    ${social ? `<div data-testid="socialContext">${social}</div>` : ''}
    <div data-testid="User-Name"><a href="/${handle}">${handle}</a></div>
    ${text ? `<div data-testid="tweetText" lang="en">${text}</div>` : ''}
    ${extra}
    <button data-testid="reply"></button>
  </article>`;
