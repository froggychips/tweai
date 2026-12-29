// Loads selectors.js + content_script.js into a jsdom window with a fake chrome.*.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const read = p => fs.readFileSync(fileURLToPath(new URL('../../' + p, import.meta.url)), 'utf8');
const SELECTORS = read('selectors.js');
const CONTENT = read('content_script.js');

// jsdom doesn't implement innerText.
function addInnerText(window) {
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() {
      return this.textContent;
    },
    set(v) {
      this.textContent = v;
    },
  });
}

/**
 * @param {string} body  HTML placed into <body>
 * @param {object} [opts]
 * @param {string} [opts.url]
 * @param {(msg: any) => any} [opts.onMessage]  background stub; may return a Promise
 * @param {(msg: any, port: {post: (m: any) => void, disconnected: boolean}) => any} [opts.onStream]
 *   stub for the 'tta-stream' port; by default answers from onMessage as a single chunk
 * @param {(text: string) => {isReliable: boolean, languages: {language: string}[]}} [opts.detect]
 *   chrome.i18n.detectLanguage; not confident by default
 * @param {(key: string) => string} [opts.getMessage]  chrome.i18n.getMessage
 */
export function loadContentScript(body, opts = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>${body}</body></html>`, {
    url: opts.url || 'https://x.com/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  addInnerText(window);
  // jsdom has no editing: just enough of it for ttaInsertText. Like in the browser,
  // execCommand types into the focused field and changes the nodes of a rich editor.
  Object.defineProperty(window.HTMLElement.prototype, 'isContentEditable', {
    get() {
      return Boolean(this.closest('[contenteditable="true"]'));
    },
  });
  window.DataTransfer = class {
    #data = {};
    setData(type, value) {
      this.#data[type] = value;
    }
    getData(type) {
      return this.#data[type] || '';
    }
  };
  window.ClipboardEvent = class extends window.Event {
    constructor(type, init) {
      super(type, init);
      this.clipboardData = init?.clipboardData ?? null;
    }
  };
  window.document.execCommand = (command, _ui, text) => {
    const el = window.document.activeElement;
    if (command !== 'insertText') return false;
    if (el.isContentEditable) el.append(text);
    else if ('value' in el) el.value += text;
    else return false;
    return true;
  };
  const observed = [];
  window.IntersectionObserver = class {
    constructor(cb) {
      this.cb = cb;
      observed.push(this);
    }
    observe(el) {
      this.el = el;
    }
    disconnect() {
      this.disconnected = true;
    }
    fire() {
      this.cb([{ isIntersecting: true, target: this.el }]);
    }
  };
  const localData = {};
  const messages = [];
  const onMessage = opts.onMessage || (() => ({ ok: true }));
  const ports = [];
  // By default the port responds like the old sendMessage: one variant in a single chunk.
  const defaultStream = async (msg, port) => {
    const r = await onMessage(msg);
    port.post({ type: 'start', variants: 1 });
    if (r?.ok) {
      port.post({ type: 'delta', index: 0, text: r.text });
      port.post({ type: 'done', index: 0, text: r.text });
    } else port.post({ type: 'error', index: 0, error: r?.error });
    port.post({ type: 'end' });
  };
  const connect = ({ name } = {}) => {
    const listeners = { message: [], disconnect: [] };
    const stub = {
      name,
      posted: [],
      disconnected: false,
      post: m => {
        if (!stub.disconnected) for (const f of listeners.message) f(m);
      },
      // Background side went away (service worker restart).
      drop: () => {
        for (const f of listeners.disconnect) f();
      },
    };
    ports.push(stub);
    return {
      name,
      postMessage: msg => {
        stub.posted.push(msg);
        messages.push(msg);
        Promise.resolve().then(() => (opts.onStream || defaultStream)(msg, stub));
      },
      disconnect: () => {
        stub.disconnected = true;
      },
      onMessage: { addListener: f => listeners.message.push(f) },
      onDisconnect: { addListener: f => listeners.disconnect.push(f) },
    };
  };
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
      connect,
      openOptionsPage() {},
    },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const k of keys === null ? Object.keys(localData) : [].concat(keys))
            if (k in localData) out[k] = localData[k];
          cb(out);
        },
        set(values, cb) {
          Object.assign(localData, values);
          cb && cb();
        },
        remove(keys, cb) {
          for (const k of [].concat(keys)) delete localData[k];
          cb && cb();
        },
      },
    },
    i18n: {
      getMessage: opts.getMessage || (() => ''),
      detectLanguage: (text, cb) =>
        cb(opts.detect ? opts.detect(text) : { isReliable: false, languages: [] }),
    },
  };
  window.eval(SELECTORS);
  window.eval(CONTENT);
  const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
  return {
    window,
    document: window.document,
    run: code => window.eval(code),
    messages,
    ports,
    observed,
    localData,
    tick,
  };
}

// What Chromium does to a content script whose extension was updated, reloaded or removed:
// runtime.id disappears, every chrome.* call throws.
export function orphan(env) {
  const dead = () => {
    throw new Error('Extension context invalidated.');
  };
  const { chrome } = env.window;
  chrome.runtime.id = undefined;
  Object.assign(chrome.runtime, { sendMessage: dead, connect: dead });
  Object.assign(chrome.i18n, { getMessage: dead, detectLanguage: dead });
  Object.assign(chrome.storage.local, { get: dead, set: dead, remove: dead });
}

export const tweet = ({
  handle = 'alice',
  text = 'Hello world',
  extra = '',
  social = '',
  lang = 'en',
} = {}) => `
  <article data-testid="tweet" role="article">
    ${social ? `<div data-testid="socialContext">${social}</div>` : ''}
    <div data-testid="User-Name"><a href="/${handle}">${handle}</a></div>
    ${text ? `<div data-testid="tweetText"${lang ? ` lang="${lang}"` : ''}>${text}</div>` : ''}
    ${extra}
    <button data-testid="reply"></button>
  </article>`;

// --- Generic loader for the other content scripts and the options page ---

// chrome.storage area that answers both callback and promise calls.
export function makeStorageArea(data = {}) {
  const pick = keys => {
    if (keys === null || keys === undefined) return { ...data };
    if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
    if (Array.isArray(keys)) {
      return Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]]));
    }
    return Object.fromEntries(Object.keys(keys).map(k => [k, k in data ? data[k] : keys[k]]));
  };
  const reply = (value, cb) => (cb ? void cb(value) : Promise.resolve(value));
  return {
    data,
    get: (keys, cb) => reply(structuredClone(pick(keys)), cb),
    set(values, cb) {
      Object.assign(data, structuredClone(values));
      return reply(undefined, cb);
    },
    remove(keys, cb) {
      for (const k of [].concat(keys)) delete data[k];
      return reply(undefined, cb);
    },
  };
}

/**
 * Loads repo scripts into a fresh jsdom window with a fake chrome.*.
 * Call close() when done: the scripts start intervals.
 * @param {string[]} files  repo-relative script paths, evaluated in order
 * @param {object} [opts]
 * @param {string} [opts.html]  full document (default: `body` wrapped in a minimal page)
 * @param {string} [opts.body]  HTML placed into <body> when `html` is not given
 * @param {string} [opts.url]
 * @param {object} [opts.local]  initial chrome.storage.local
 * @param {object} [opts.sync]   initial chrome.storage.sync
 * @param {(msg: any) => any} [opts.onMessage]  background stub for runtime.sendMessage
 * @param {(key: string, subs?: any) => string} [opts.getMessage]  chrome.i18n.getMessage
 * @param {string} [opts.uiLanguage]  chrome.i18n.getUILanguage
 */
export function loadScripts(files, opts = {}) {
  const html =
    opts.html ?? `<!DOCTYPE html><html><head></head><body>${opts.body || ''}</body></html>`;
  // Observers that fire while close() tears the document down would report
  // "document is undefined"; only errors raised before close() are printed.
  let closed = false;
  const virtualConsole = new VirtualConsole();
  virtualConsole.forwardTo(console, { jsdomErrors: 'none' });
  virtualConsole.on('jsdomError', e => {
    if (!closed) console.error(e);
  });
  const dom = new JSDOM(html, {
    url: opts.url || 'https://x.com/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  });
  const { window } = dom;
  addInnerText(window);
  const sent = [];
  const listeners = [];
  const local = makeStorageArea(opts.local || {});
  const sync = makeStorageArea(opts.sync || {});
  window.chrome = {
    runtime: {
      id: 'self',
      lastError: undefined,
      sendMessage: async msg => {
        sent.push(msg);
        return opts.onMessage ? opts.onMessage(msg) : undefined;
      },
      onMessage: { addListener: fn => listeners.push(fn) },
      openOptionsPage() {},
    },
    storage: { local, sync, onChanged: { addListener() {} } },
    tabs: { query: async () => [], sendMessage: async () => undefined },
    permissions: { request: async () => true },
    i18n: {
      getMessage: opts.getMessage || (() => ''),
      getUILanguage: () => opts.uiLanguage || 'en',
    },
  };
  for (const file of files) window.eval(read(file));
  // Delivers a message to the scripts' runtime.onMessage listeners, like chrome.tabs.sendMessage.
  const dispatch = msg =>
    new Promise(resolve => {
      for (const fn of listeners) if (fn(msg, { id: 'self' }, resolve) === true) return;
      resolve(undefined);
    });
  const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
  return {
    window,
    document: window.document,
    local: local.data,
    sync: sync.data,
    sent,
    dispatch,
    tick,
    run: code => window.eval(code),
    close: () => {
      closed = true;
      window.close();
    },
  };
}
