// Loads background.js into a VM context with a fake chrome.* and fetch.
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(fileURLToPath(new URL('../../background.js', import.meta.url)), 'utf8');

function makeArea(data) {
  return {
    data,
    get(keys, cb) {
      let out = {};
      if (keys === null) out = { ...data };
      else if (Array.isArray(keys)) for (const k of keys) { if (k in data) out[k] = data[k]; }
      else if (typeof keys === 'string') { if (keys in data) out[keys] = data[keys]; }
      else { out = { ...keys }; for (const k of Object.keys(keys)) if (k in data) out[k] = data[k]; }
      cb(structuredClone(out));
    },
    set(values, cb) { Object.assign(data, structuredClone(values)); cb && cb(); },
    remove(keys, cb) { for (const k of [].concat(keys)) delete data[k]; cb && cb(); },
  };
}

/**
 * @param {object} opts
 * @param {object} [opts.sync]  initial chrome.storage.sync
 * @param {object} [opts.local] initial chrome.storage.local
 * @param {(req: {url: string, headers: object, body: any}) => {status?: number, json?: any, text?: string}} [opts.respond]
 * @param {(text: string) => {isReliable: boolean, languages: {language: string}[]}} [opts.detect]
 * @param {object[]} [opts.tabs]
 */
export function loadBackground(opts = {}) {
  const sync = makeArea(opts.sync || {});
  const local = makeArea(opts.local || {});
  const session = makeArea({});
  const requests = [];
  let onInstalled = null;
  let onMessage = null;
  const respond = opts.respond || (() => ({ json: { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } }));

  const chrome = {
    storage: { sync, local, session },
    runtime: {
      id: 'self',
      lastError: undefined,
      onInstalled: { addListener: f => { onInstalled = f; } },
      onMessage: { addListener: f => { onMessage = f; } },
      openOptionsPage: async () => {},
      getManifest: () => ({ version: '0.0.0-test' }),
    },
    alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
    i18n: {
      getUILanguage: () => 'en',
      getMessage: () => '',
      detectLanguage: (text, cb) => cb((opts.detect || (() => ({ isReliable: false, languages: [] })))(text)),
    },
    tabs: { query: async q => (opts.tabs || []).filter(t => (q.active ? t.active : true)) },
    scripting: { executeScript: async () => [{ result: { articles: 3, tweetText: 3, replyBtn: 3, composer: 0, dmInput: 0 } }] },
  };

  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const req = { url: String(url), headers: init.headers || {}, body };
    requests.push(req);
    const r = respond(req) || {};
    const status = r.status || 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => r.json,
      text: async () => r.text ?? JSON.stringify(r.json ?? ''),
    };
  };

  // Без задержек между ретраями aiFetch.
  const fastSetTimeout = (fn, ms, ...a) => setTimeout(fn, Math.min(ms, 1), ...a);
  const context = { chrome, fetch, console: { ...console, info() {}, warn() {} }, setTimeout: fastSetTimeout, clearTimeout, AbortController, AbortSignal, structuredClone };
  vm.runInNewContext(SRC, context, { filename: 'background.js' });

  const send = (msg, sender = { id: 'self' }) => new Promise(resolve => {
    const async = onMessage(msg, sender, resolve);
    if (async !== true) resolve(undefined);
  });
  const fireInstalled = async reason => { await onInstalled({ reason }); await new Promise(r => setTimeout(r, 5)); };

  return { send, fireInstalled, requests, sync: sync.data, local: local.data, context };
}

export const xTab = (url = 'https://x.com/home', extra = {}) => ({ id: 7, url, active: true, ...extra });
