// Shared Playwright fixtures for the selector canary: a persistent Chromium context
// with the unpacked extension loaded, its service worker, and helpers to probe
// selectors.js and read the extension's selector-health ring buffer.
import { test as base, chromium, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const DIST = fileURLToPath(new URL('../../dist', import.meta.url));
export const SELECTORS_JS = fileURLToPath(new URL('../../selectors.js', import.meta.url));

export const AI_HOSTS = [
  'https://api.openai.com/**',
  'https://api.x.ai/**',
  'https://generativelanguage.googleapis.com/**',
  'https://api.deepseek.com/**',
  'https://translation.googleapis.com/**',
];

export const test = base.extend({
  context: async ({}, use) => {
    // Extensions need the full Chromium build ("new" headless), not chromium-headless-shell.
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: !process.env.HEADED,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    });
    await use(context);
    await context.close();
  },
  sw: async ({ context }, use) => {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
    await use(sw);
  },
  extensionId: async ({ sw }, use) => {
    await use(new URL(sw.url()).host);
  },
});

export { expect };

/**
 * The MV3 service worker is stopped after ~30 s idle and the old handle dies with it.
 * Return a live handle, waking the worker by opening an extension page if needed.
 */
export async function liveWorker(context, extensionId) {
  const prefix = `chrome-extension://${extensionId}/`;
  const current = context.serviceWorkers().find(w => w.url().startsWith(prefix));
  if (current && (await current.evaluate(() => true).catch(() => false))) return current;
  const started = context.waitForEvent('serviceworker', w => w.url().startsWith(prefix));
  const page = await context.newPage();
  await page.goto(prefix + 'options.html');
  const sw = await started;
  await page.close();
  return sw;
}

/**
 * Seed extension settings (always fake keys) before the first x.com page loads.
 * Goes through the background's own setPrefs, so secrets land where the extension
 * keeps them (local by default, see docs/adr/0001-secrets-storage.md).
 */
export async function seedSettings(sw, settings) {
  // eslint-disable-next-line no-undef -- setPrefs lives in the service worker scope
  await sw.evaluate(s => setPrefs(s), settings);
}

/**
 * Every AI provider answers with a canned OpenAI/Gemini-shaped response, so no
 * network or real key is needed. Service-worker fetches go through context routes.
 */
export async function stubProviders(context, text = 'STUB-AI-ANSWER') {
  const calls = [];
  for (const host of AI_HOSTS) {
    await context.route(host, route => {
      const req = route.request();
      calls.push(req.url());
      const gemini = req.url().includes('generativelanguage');
      // Streaming replies (port tta-stream) ask for SSE: OpenAI-style `stream: true`
      // or Gemini's `:streamGenerateContent?alt=sse`.
      let streaming = gemini ? req.url().includes('streamGenerateContent') : false;
      if (!gemini) {
        try {
          streaming = JSON.parse(req.postData() || '{}').stream === true;
        } catch {
          streaming = false;
        }
      }
      if (streaming) {
        const events = gemini
          ? [{ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: {} }]
          : [
              { choices: [{ delta: { content: text } }] },
              { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
            ];
        const sse =
          events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') +
          (gemini ? '' : 'data: [DONE]\n\n');
        return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
      }
      const body = gemini
        ? { candidates: [{ content: { parts: [{ text }] } }], usageMetadata: {} }
        : {
            choices: [{ message: { content: text } }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    });
  }
  return calls;
}

/**
 * Read tta_selector_health as written by the extension's own content script
 * (selectors.js flushes it ~2 s after the first lookup).
 */
export async function readSelectorHealth(sw, { until = () => true, timeout = 10_000 } = {}) {
  const deadline = Date.now() + timeout;
  let health = {};
  while (Date.now() < deadline) {
    health = await sw.evaluate(
      async () => (await chrome.storage.local.get('tta_selector_health')).tta_selector_health || {},
    );
    if (until(health)) return health;
    await new Promise(r => setTimeout(r, 250));
  }
  return health;
}

export async function clearSelectorHealth(sw) {
  await sw.evaluate(() => chrome.storage.local.remove('tta_selector_health'));
}

/**
 * Run selectors.js in the page's main world and call every finder against the
 * current DOM; returns its ring buffer: { name: { l1, l2, l3, miss, n } }.
 * The extension's own copy runs in an isolated world we can't call into.
 */
export async function probeSelectors(page, names) {
  await page.addScriptTag({ path: SELECTORS_JS });
  return page.evaluate(names => {
    const S = window.TTASelectors;
    const articles = Array.from(document.querySelectorAll('article'));
    const run = {
      tweetText: () => articles.forEach(a => S.findTweetText(a)),
      authorLink: () => articles.forEach(a => S.findAuthorLink(a)),
      accountSwitcher: () => S.findAccountSwitcher(),
      profileLink: () => S.findProfileLink(),
      composeBox: () => S.findComposeBox(),
      dmComposer: () => S.findDmComposers(),
    };
    for (const n of names) run[n]();
    return S._getHealth();
  }, names);
}

/** Which level a selector resolved at, given its ring-buffer slot. */
export function levelOf(slot) {
  if (!slot) return 'none';
  const hit = ['l1', 'l2', 'l3', 'miss'].filter(k => slot[k] > 0);
  return hit.length === 1 ? hit[0] : hit.join('+');
}
