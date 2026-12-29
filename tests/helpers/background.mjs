// Loads background.js into a VM context with a fake chrome.* and fetch.
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(fileURLToPath(new URL('../../background.js', import.meta.url)), 'utf8');

// quota: { perItem, total } — as in chrome.storage.sync (8192 / 102400 bytes):
// when exceeded, set writes nothing and sets runtime.lastError.
function makeArea(data, quota, runtime) {
  const size = obj =>
    Object.entries(obj).reduce(
      (n, [k, v]) => n + new TextEncoder().encode(k + JSON.stringify(v)).length,
      0,
    );
  return {
    data,
    QUOTA_BYTES_PER_ITEM: quota?.perItem,
    get(keys, cb) {
      let out = {};
      if (keys === null) out = { ...data };
      else if (Array.isArray(keys))
        for (const k of keys) {
          if (k in data) out[k] = data[k];
        }
      else if (typeof keys === 'string') {
        if (keys in data) out[keys] = data[keys];
      } else {
        out = { ...keys };
        for (const k of Object.keys(keys)) if (k in data) out[k] = data[k];
      }
      cb(structuredClone(out));
    },
    set(values, cb) {
      let error;
      if (quota && Object.entries(values).some(([k, v]) => size({ [k]: v }) > quota.perItem))
        error = 'QUOTA_BYTES_PER_ITEM quota exceeded';
      else if (quota && size({ ...data, ...values }) > quota.total)
        error = 'QUOTA_BYTES quota exceeded';
      if (!error) Object.assign(data, structuredClone(values));
      runtime.lastError = error ? { message: error } : undefined;
      cb && cb();
      runtime.lastError = undefined;
    },
    remove(keys, cb) {
      for (const k of [].concat(keys)) delete data[k];
      cb && cb();
    },
  };
}

/**
 * @param {object} opts
 * @param {object} [opts.sync]  initial chrome.storage.sync
 * @param {object} [opts.local] initial chrome.storage.local
 * @param {(req: {url: string, headers: object, body: any}) => {status?: number, json?: any, text?: string, sse?: string[], hang?: boolean, pending?: boolean}} [opts.respond]
 *   sse: response body streamed as these chunks (an array or an async generator);
 *   hang: body stays open until the request is aborted;
 *   pending: no response at all until the request is aborted (then fetch rejects)
 * @param {(text: string) => {isReliable: boolean, languages: {language: string}[]}} [opts.detect]
 * @param {string} [opts.uiLang]  browser language, 'en' by default
 * @param {object[]} [opts.tabs]
 */
export function loadBackground(opts = {}) {
  const runtimeState = { lastError: undefined };
  const sync = makeArea(opts.sync || {}, { perItem: 8192, total: 102400 }, runtimeState);
  const local = makeArea(opts.local || {}, null, runtimeState);
  const session = makeArea({}, null, runtimeState);
  const requests = [];
  let onInstalled = null;
  let onMessage = null;
  let onConnect = null;
  const respond =
    opts.respond ||
    (() => ({
      json: {
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      },
    }));

  const chrome = {
    storage: { sync, local, session },
    runtime: {
      id: 'self',
      get lastError() {
        return runtimeState.lastError;
      },
      onInstalled: {
        addListener: f => {
          onInstalled = f;
        },
      },
      onMessage: {
        addListener: f => {
          onMessage = f;
        },
      },
      onConnect: {
        addListener: f => {
          onConnect = f;
        },
      },
      getPlatformInfo: cb => cb?.({ os: 'mac' }),
      openOptionsPage: async () => {},
      getManifest: () => ({ version: '0.0.0-test' }),
    },
    i18n: {
      getUILanguage: () => opts.uiLang || 'en',
      getMessage: () => '',
      detectLanguage: (text, cb) =>
        cb((opts.detect || (() => ({ isReliable: false, languages: [] })))(text)),
    },
    tabs: { query: async q => (opts.tabs || []).filter(t => (q.active ? t.active : true)) },
    scripting: {
      executeScript: async () => [
        { result: { articles: 3, tweetText: 3, replyBtn: 3, composer: 0, dmInput: 0 } },
      ],
    },
  };

  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const req = { url: String(url), headers: init.headers || {}, body };
    requests.push(req);
    const r = respond(req) || {};
    const untilAborted = () =>
      new Promise((_, reject) =>
        init.signal?.addEventListener('abort', () => {
          req.aborted = true;
          reject(new Error('AbortError'));
        }),
      );
    if (r.pending) return untilAborted();
    const status = r.status || 200;
    let stream;
    if (r.sse) {
      const enc = new TextEncoder();
      stream = new ReadableStream({
        async start(ctl) {
          init.signal?.addEventListener('abort', () => {
            req.aborted = true;
            ctl.error(new Error('AbortError'));
          });
          for await (const c of r.sse) ctl.enqueue(typeof c === 'string' ? enc.encode(c) : c);
          if (!r.hang) ctl.close();
        },
      });
    }
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Map([['content-type', r.sse ? 'text/event-stream' : 'application/json']]),
      body: stream,
      json: async () => (r.hang ? untilAborted() : r.json),
      text: async () => r.text ?? JSON.stringify(r.json ?? ''),
    };
  };

  // No delays between aiFetch retries.
  // Timeouts (30 s) are left alone — otherwise the stream idle timer would fire after 1 ms.
  const fastSetTimeout = (fn, ms, ...a) => setTimeout(fn, ms > 10000 ? ms : Math.min(ms, 1), ...a);
  const context = {
    chrome,
    fetch,
    console: { ...console, info() {}, warn() {} },
    setTimeout: fastSetTimeout,
    clearTimeout,
    // unref: a request that never ends must fail the test, not hang the run.
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    clearInterval,
    AbortController,
    AbortSignal,
    structuredClone,
    TextEncoder,
    TextDecoder,
  };
  vm.runInNewContext(SRC, context, { filename: 'background.js' });

  const send = (msg, sender = { id: 'self' }) =>
    new Promise(resolve => {
      const async = onMessage(msg, sender, resolve);
      if (async !== true) resolve(undefined);
    });
  // Port flow (chrome.runtime.connect from a content script). Returns the messages the
  // background posts, a promise resolved on { type: 'end' } (or on disconnect), and disconnect().
  const connect = (msg, sender = { id: 'self' }, name = 'tta-stream') => {
    const received = [];
    const listeners = { message: [], disconnect: [] };
    let resolveEnd;
    const ended = new Promise(r => {
      resolveEnd = r;
    });
    const port = {
      name,
      sender,
      postMessage: m => {
        received.push(structuredClone(m));
        if (m?.type === 'end') resolveEnd(received);
      },
      disconnect: () => {
        port.closedByBackground = true;
        resolveEnd(received);
      },
      onMessage: { addListener: f => listeners.message.push(f) },
      onDisconnect: { addListener: f => listeners.disconnect.push(f) },
    };
    onConnect(port);
    if (msg) for (const f of listeners.message) f(msg);
    return {
      port,
      received,
      ended,
      disconnect: () => {
        for (const f of listeners.disconnect) f();
        resolveEnd(received);
      },
    };
  };
  const fireInstalled = async reason => {
    await onInstalled({ reason });
    await new Promise(r => setTimeout(r, 5));
  };

  // Evaluate an expression inside the background context (reaches top-level const too).
  const run = code => vm.runInContext(code, context);
  return {
    send,
    connect,
    run,
    fireInstalled,
    requests,
    sync: sync.data,
    local: local.data,
    context,
  };
}

export const xTab = (url = 'https://x.com/home', extra = {}) => ({
  id: 7,
  url,
  active: true,
  ...extra,
});
