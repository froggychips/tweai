import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground, xTab } from './helpers/background.mjs';

// Every secret the extension can hold. Values are long and unique so a partial
// leak (e.g. a provider error echoing the key) is caught by substring search.
const SECRETS = {
  apiKey: 'sk-openai-SECRET-1111111111',
  grokApiKey: 'xai-grok-SECRET-2222222222',
  geminiApiKey: 'AIzaGEMINI-SECRET-3333333333',
  deepseekApiKey: 'sk-deepseek-SECRET-4444444444',
  googleApiKey: 'AIzaGOOGLE-SECRET-5555555555',
  mcpToken: 'mcp-token-SECRET-6666666666',
};
const MCP_URL = 'http://127.0.0.1:3847/private-path?token=URLSECRET7777';
const TWEET_TEXT = 'TWEET-TEXT-SHOULD-NOT-LEAK';

function seeded(area) {
  const settings = {
    ...SECRETS,
    mcpUrl: MCP_URL,
    explainProvider: 'grok',
    replyProvider: 'gemini',
    translateAiProvider: 'deepseek',
  };
  const local = {
    settingsArea: area,
    // Cached translations and profile data hold tweet text — must never be exported.
    ['tta:tr:en:' + TWEET_TEXT]: { v: TWEET_TEXT, at: 1 },
    profileData: { bio: TWEET_TEXT },
    tta_selector_health: {
      tweetText: { l1: 8, l2: 1, l3: 1, miss: 0, n: 10 },
      dmComposer: { l1: 0, l2: 0, l3: 0, miss: 2, n: 2 },
    },
    ...(area === 'local' ? settings : {}),
  };
  return loadBackground({
    sync: area === 'sync' ? settings : {},
    local,
    tabs: [xTab('https://x.com/someone/status/123?token=TABSECRET8888')],
    // Providers echo the key back in their error, as OpenAI does for 401.
    respond: req => ({
      status: 401,
      text: `Incorrect API key provided: ${req.headers.Authorization || req.headers['x-goog-api-key']} at ${req.url}?key=QUERYSECRET9999`,
    }),
  });
}

for (const area of ['sync', 'local']) {
  test(`diagnostics report leaks no secrets, URLs or tweet text (settings in ${area})`, async () => {
    const bg = seeded(area);
    const health = await bg.send({ type: 'TTA_HEALTH_CHECK' });
    assert.equal(health.ok, true);
    // Sanity: the raw health check really did see the echoed keys.
    assert.ok(JSON.stringify(health).includes(SECRETS.apiKey));

    // JSON round-trip: objects from the vm realm fail deepStrictEqual otherwise.
    const r = JSON.parse(JSON.stringify(await bg.send({ type: 'TTA_DIAG_REPORT' })));
    assert.equal(r.ok, true);
    const out = JSON.stringify(r.report);
    for (const [k, v] of Object.entries(SECRETS)) {
      assert.ok(!out.includes(v), `${k} leaked`);
      // No meaningful fragment of it either.
      assert.ok(!out.includes(v.slice(-10)), `${k} tail leaked`);
    }
    for (const needle of [
      'URLSECRET',
      'TABSECRET',
      'QUERYSECRET',
      'private-path',
      TWEET_TEXT,
      'Bearer sk',
      'someone/status',
    ]) {
      assert.ok(!out.includes(needle), `${needle} leaked`);
    }
    for (const k of Object.keys(SECRETS)) assert.ok(!(k in r.report), `field ${k} present`);

    // ...while still being useful.
    assert.equal(r.report.extensionVersion, '0.0.0-test');
    assert.equal(r.report.settingsArea, area);
    const { translate, explain, reply } = r.report.providers;
    assert.deepEqual(
      { translate, explain, reply },
      { translate: 'deepseek', explain: 'grok', reply: 'gemini' },
    );
    assert.deepEqual(r.report.providers.keysConfigured.sort(), [
      'deepseek',
      'gemini',
      'google',
      'grok',
      'openai',
    ]);
    assert.equal(r.report.mcpConfigured, true);
    assert.deepEqual(r.report.selectorHealth.tweetText, {
      l1: 8,
      l2: 1,
      l3: 1,
      miss: 0,
      total: 10,
      l1Rate: 0.8,
    });
    assert.equal(r.report.selectorHealth.dmComposer.l1Rate, 0);
    const checks = r.report.lastHealthCheck.checks;
    assert.ok(checks.some(c => c.name === 'X DOM selectors found' && c.ok));
    assert.ok(checks.some(c => c.name === 'OpenAI reachable' && !c.ok && c.detail));
  });
}

test('options page opened as a tab may ask for the report; other extensions may not', async () => {
  const bg = loadBackground({});
  const tab = { id: 3, url: 'chrome-extension://self/options.html' };
  const own = await bg.send(
    { type: 'TTA_DIAG_REPORT' },
    { id: 'self', tab, url: 'chrome-extension://self/options.html' },
  );
  assert.equal(own.ok, true);
  const other = await bg.send(
    { type: 'TTA_DIAG_REPORT' },
    { id: 'other', tab, url: 'chrome-extension://other/options.html' },
  );
  assert.equal(other.error, 'sender_not_allowed');
});

test('diagnostics report without a previous health check', async () => {
  const bg = loadBackground({});
  const r = JSON.parse(JSON.stringify(await bg.send({ type: 'TTA_DIAG_REPORT' })));
  assert.equal(r.ok, true);
  assert.equal(r.report.lastHealthCheck, null);
  assert.deepEqual(r.report.selectorHealth, {});
  assert.deepEqual(r.report.providers.keysConfigured, []);
});
