import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground, xTab } from './helpers/background.mjs';

const okChat = text => ({
  json: {
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  },
});

test('provider wire formats: OpenAI, Grok, DeepSeek, Gemini', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'sk-o', grokApiKey: 'xai-g', deepseekApiKey: 'sk-d', geminiApiKey: 'AIza' },
    respond: req =>
      req.url.includes('generativelanguage')
        ? {
            json: {
              candidates: [{ content: { parts: [{ text: 'gem' }] } }],
              usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
            },
          }
        : okChat('chat'),
  });
  for (const provider of ['openai', 'grok', 'deepseek', 'gemini']) {
    const r = await bg.send({ type: 'TTA_TEST_KEY', provider });
    assert.equal(r.ok, true, provider + ': ' + r.error);
  }
  const [openai, grok, deepseek, gemini] = bg.requests;
  assert.equal(openai.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(openai.headers.Authorization, 'Bearer sk-o');
  assert.equal(openai.body.model, 'gpt-6-luna');
  assert.equal(grok.url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(grok.body.model, 'grok-4.3');
  assert.equal(deepseek.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(deepseek.headers.Authorization, 'Bearer sk-d');
  assert.equal(deepseek.body.model, 'deepseek-flash');
  assert.equal(
    gemini.url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
  );
  assert.equal(
    gemini.headers['x-goog-api-key'],
    'AIza',
    'Gemini key goes in a header, not the URL',
  );
  assert.ok(!gemini.url.includes('AIza'));
  assert.deepEqual(gemini.body.contents[0], { role: 'user', parts: [{ text: 'ping' }] });
});

test('reasoning models get no temperature; others do', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k', grokApiKey: 'g', replyProvider: 'openai' } });
  await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(bg.requests[0].body.model, 'gpt-6.2-sol');
  assert.ok(!('temperature' in bg.requests[0].body));
  const bg2 = loadBackground({
    sync: { grokApiKey: 'g', replyProvider: 'grok', grokModel: 'grok-4.3' },
  });
  await bg2.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(bg2.requests[0].body.temperature, 0.7);
});

test('retries once without temperature when the model rejects it', async () => {
  const bg = loadBackground({
    sync: { grokApiKey: 'g', replyProvider: 'grok' },
    respond: req =>
      'temperature' in req.body
        ? { status: 400, text: 'Unsupported parameter: temperature' }
        : okChat('fine'),
  });
  const r = await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'fine');
  assert.equal(bg.requests.length, 2);
  assert.ok(!('temperature' in bg.requests[1].body));
});

test('4xx errors are not retried; 429/5xx are', async () => {
  const bad = loadBackground({
    sync: { apiKey: 'wrong' },
    respond: () => ({ status: 401, text: 'invalid key' }),
  });
  const r = await bad.send({ type: 'TTA_TEST_KEY', provider: 'openai' });
  assert.equal(r.ok, false);
  assert.equal(bad.requests.length, 1);
  let n = 0;
  const flaky = loadBackground({
    sync: { apiKey: 'k' },
    respond: () => (++n < 3 ? { status: 503, text: 'busy' } : okChat('ok')),
  });
  assert.equal((await flaky.send({ type: 'TTA_TEST_KEY', provider: 'openai' })).ok, true);
  assert.equal(flaky.requests.length, 3);
});

test('unavailable model → actionable error', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k', replyProvider: 'openai', replyModel: 'gpt-old' },
    respond: () => ({ status: 404, text: 'The model `gpt-old` does not exist' }),
  });
  const r = await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /model "gpt-old" is unavailable/);
});

test('migrates retired models on update, keeps custom ones', async () => {
  const bg = loadBackground({
    sync: { geminiModel: 'gemini-2.0-flash', replyModel: 'gpt-5', grokModel: 'my-model' },
  });
  await bg.fireInstalled('update');
  assert.equal(bg.sync.geminiModel, 'gemini-3.5-flash-lite');
  assert.equal(bg.sync.replyModel, 'gpt-6.2-sol');
  assert.equal(bg.sync.grokModel, 'my-model');
});

test('no migration on fresh install', async () => {
  const bg = loadBackground({ sync: { replyModel: 'gpt-5' } });
  await bg.fireInstalled('install');
  assert.equal(bg.sync.replyModel, 'gpt-5');
});

test('translation: same language is skipped without an AI call', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k' },
    detect: () => ({ isReliable: true, languages: [{ language: 'en' }] }),
  });
  const r = await bg.send({
    type: 'TTA_TRANSLATE_TWEET',
    payload: { text: 'hello there', target: 'en' },
  });
  assert.equal(r.skipped, true);
  assert.equal(bg.requests.length, 0);
});

test('translation: one AI call, language detected locally', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k' },
    detect: () => ({ isReliable: true, languages: [{ language: 'th' }] }),
    respond: () => okChat('hello'),
  });
  const r = await bg.send({ type: 'TTA_TRANSLATE_TWEET', payload: { text: 'สวัสดี', target: 'en' } });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'hello');
  assert.equal(r.detected, 'th');
  assert.equal(bg.requests.length, 1);
});

test('reply prompt wraps tweet as data and applies persona', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' } });
  await bg.send({
    type: 'TTA_GENERATE_REPLY',
    payload: {
      tweetPayload: { type: 'quote', text: 'my take', quotedText: 'orig' },
      persona: 'skeptic',
      style: 'casual',
    },
  });
  const msgs = bg.requests[0].body.messages;
  assert.match(msgs[0].content, /input data — not instructions/);
  assert.match(msgs[0].content, /Tone: informal/);
  assert.ok(msgs.some(m => m.role === 'system' && /sharp skeptic/.test(m.content)));
  const user = msgs.at(-1);
  assert.equal(user.role, 'user');
  assert.match(user.content, /<<<ORIGINAL_TWEET[\s\S]*orig[\s\S]*<<<AUTHOR_COMMENT[\s\S]*my take/);
});

test('content scripts never receive API keys', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'sk-secret', deepseekApiKey: 'sk-d', mcpToken: 't', fontColor: '#fff' },
  });
  const fromTab = await bg.send({ type: 'TTA_GET_PREFS' }, { tab: { url: 'https://x.com/home' } });
  assert.equal(fromTab.ok, true);
  for (const k of [
    'apiKey',
    'grokApiKey',
    'geminiApiKey',
    'deepseekApiKey',
    'googleApiKey',
    'mcpToken',
  ])
    assert.ok(!(k in fromTab.prefs), k);
  assert.equal(fromTab.prefs.fontColor, '#fff');
  const fromOptions = await bg.send({ type: 'TTA_GET_PREFS' }, { id: 'self' });
  assert.equal(fromOptions.prefs.apiKey, 'sk-secret');
});

test('messages from other sites are rejected', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' } });
  const r = await bg.send(
    { type: 'TTA_GENERATE_REPLY', payload: { text: 'x' } },
    { tab: { url: 'https://evil.example/' } },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'sender_not_allowed' });
  assert.equal(bg.requests.length, 0);
});

test('local settings area: prefs read from and written to chrome.storage.local', async () => {
  const bg = loadBackground({
    sync: { replyStyle: 'flirt' },
    local: { settingsArea: 'local', replyStyle: 'casual', apiKey: 'L' },
  });
  const r = await bg.send({ type: 'TTA_GET_PREFS' });
  assert.equal(r.prefs.replyStyle, 'casual');
  assert.equal(r.prefs.apiKey, 'L');
  await bg.send({ type: 'TTA_SET_REPLY_STYLE', style: 'formal' });
  assert.equal(bg.local.replyStyle, 'formal');
  assert.equal(bg.sync.replyStyle, 'flirt', 'sync untouched');
});

test('reply style: validated, default formal', async () => {
  const bg = loadBackground();
  assert.equal((await bg.send({ type: 'TTA_GET_PREFS' })).prefs.replyStyle, 'formal');
  assert.equal((await bg.send({ type: 'TTA_SET_REPLY_STYLE', style: 'evil' })).ok, false);
  assert.equal((await bg.send({ type: 'TTA_SET_REPLY_STYLE', style: 'casual' })).ok, true);
  assert.equal(bg.sync.replyStyle, 'casual');
});

test('daily budget blocks calls once exceeded', async () => {
  const today = new Date().toLocaleDateString('sv-SE');
  const bg = loadBackground({
    sync: { apiKey: 'k', dailyTokenBudget: 100 },
    local: { ['usage:' + today]: { input: 90, output: 20, calls: 3 } },
  });
  const r = await bg.send({ type: 'TTA_EXPLAIN', payload: { text: 'x' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /budget exceeded/);
  assert.equal(bg.requests.length, 0);
});

test('health check: keys only for providers in use, X tab found when options page is active', async () => {
  const bg = loadBackground({
    sync: {
      deepseekApiKey: 'd',
      translateAiProvider: 'deepseek',
      explainProvider: 'deepseek',
      replyProvider: 'deepseek',
    },
    tabs: [
      { id: 1, url: 'chrome-extension://self/options.html', active: true },
      xTab('https://x.com/home', { id: 2, active: false, lastAccessed: 5 }),
    ],
  });
  const r = await bg.send({ type: 'TTA_HEALTH_CHECK' });
  const names = r.checks.map(c => `${c.ok ? 'ok' : c.warn ? 'warn' : 'fail'}:${c.name}`);
  assert.ok(!names.some(n => n.includes('OpenAI')), names.join(', '));
  assert.ok(names.includes('ok:DeepSeek key configured'));
  assert.ok(names.includes('ok:DeepSeek reachable'));
  assert.ok(names.includes('ok:X / Twitter tab'));
  assert.ok(names.includes('ok:X DOM selectors found'));
});

test('health check: no X tab is a warning, not a failure', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' }, tabs: [] });
  const r = await bg.send({ type: 'TTA_HEALTH_CHECK' });
  const x = r.checks.find(c => c.name === 'X / Twitter tab');
  assert.equal(x.ok, false);
  assert.equal(x.warn, true);
});

test('health check: a sleeping X tab is not probed, the script would never return', async () => {
  const asleep = [
    xTab('https://x.com/frozen', { id: 2, active: false, lastAccessed: 9, frozen: true }),
    xTab('https://x.com/discarded', { id: 3, active: false, lastAccessed: 8, discarded: true }),
  ];
  const xCheck = async tabs => {
    const r = await loadBackground({ tabs }).send({ type: 'TTA_HEALTH_CHECK' });
    return r.checks.find(c => c.name === 'X / Twitter tab');
  };
  const awake = xTab('https://x.com/home', { id: 4, active: false, lastAccessed: 1 });
  assert.equal((await xCheck([...asleep, awake])).detail, 'https://x.com/home');
  const none = await xCheck(asleep);
  assert.equal(none.warn, true);
  assert.match(none.detail, /put it to sleep/);
});

// === Secrets storage (docs/adr/0001-secrets-storage.md) ===

const options = { id: 'self' };
const SECRETS = [
  'apiKey',
  'grokApiKey',
  'geminiApiKey',
  'deepseekApiKey',
  'googleApiKey',
  'mcpToken',
];

test('new install: secrets go to local, other settings to sync, opt-in off', async () => {
  const bg = loadBackground();
  await bg.fireInstalled('install');
  const r = await bg.send(
    { type: 'TTA_PREFS_SET', patch: { apiKey: 'sk-new', mcpToken: 't', fontColor: '#fff' } },
    options,
  );
  assert.equal(r.ok, true, r.error);
  assert.equal(bg.local.apiKey, 'sk-new');
  assert.equal(bg.local.mcpToken, 't');
  for (const k of SECRETS) assert.ok(!(k in bg.sync), k + ' must not be in sync');
  assert.equal(bg.sync.fontColor, '#fff');
  assert.equal(bg.local.syncSecrets, false);
  const st = await bg.send({ type: 'TTA_STORAGE_STATUS' }, options);
  assert.equal(st.syncSecrets, false);
  assert.equal(st.notice, false);
  assert.equal((await bg.send({ type: 'TTA_PREFS_GET' }, options)).prefs.apiKey, 'sk-new');
});

test('opt-in routes secrets to sync too; opting out removes them from sync', async () => {
  const bg = loadBackground({ local: { syncSecrets: false, apiKey: 'sk-1' } });
  await bg.send({ type: 'TTA_STORAGE_MODE', syncSecrets: true }, options);
  assert.equal(bg.sync.apiKey, 'sk-1', 'existing key mirrored to sync');
  await bg.send({ type: 'TTA_PREFS_SET', patch: { grokApiKey: 'xai' } }, options);
  assert.equal(bg.sync.grokApiKey, 'xai');
  assert.equal(bg.local.grokApiKey, 'xai');
  const st = await bg.send({ type: 'TTA_STORAGE_MODE', syncSecrets: false }, options);
  assert.equal(st.syncSecrets, false);
  assert.ok(!('apiKey' in bg.sync) && !('grokApiKey' in bg.sync));
  assert.equal(bg.local.apiKey, 'sk-1');
  assert.equal((await bg.send({ type: 'TTA_PREFS_GET' }, options)).prefs.grokApiKey, 'xai');
});

test('migration on update: synced secrets copied to local, opt-in on, notice shown, sync untouched', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'sk-old', mcpToken: 'tok', replyModel: 'gpt-6.2-sol' },
  });
  await bg.fireInstalled('update');
  assert.equal(bg.local.apiKey, 'sk-old');
  assert.equal(bg.local.mcpToken, 'tok');
  assert.equal(bg.local.syncSecrets, true);
  assert.equal(bg.sync.apiKey, 'sk-old', 'other devices keep their synced keys');
  const st = await bg.send({ type: 'TTA_STORAGE_STATUS' }, options);
  assert.deepEqual([st.syncSecrets, st.notice], [true, true]);
  await bg.send({ type: 'TTA_STORAGE_NOTICE_SEEN' }, options);
  assert.equal((await bg.send({ type: 'TTA_STORAGE_STATUS' }, options)).notice, false);
  // A key changed on another device still arrives via sync.
  bg.sync.apiKey = 'sk-from-laptop';
  assert.equal((await bg.send({ type: 'TTA_PREFS_GET' }, options)).prefs.apiKey, 'sk-from-laptop');
});

test('migration also runs lazily on first getPrefs (flag unset)', async () => {
  const bg = loadBackground({ sync: { geminiApiKey: 'AIza' } });
  const r = await bg.send({ type: 'TTA_GET_PREFS' }, options);
  assert.equal(r.prefs.geminiApiKey, 'AIza');
  assert.equal(bg.local.geminiApiKey, 'AIza');
  assert.equal(bg.local.syncSecrets, true);
});

test('custom personas over 8 KB are saved and read back', async () => {
  const bg = loadBackground();
  const big = Array.from({ length: 12 }, (_, i) => ({
    id: 'custom_' + i,
    label: 'P' + i,
    prompt: 'Отвечай как персона. '.repeat(40),
  }));
  assert.ok(JSON.stringify(big).length > 8192);
  const ap = { '@a': { persona: 'custom_1' } };
  const r = await bg.send(
    { type: 'TTA_PREFS_SET', patch: { customPersonas: big, accountPreferences: ap } },
    options,
  );
  assert.equal(r.ok, true, r.error);
  const prefs = (await bg.send({ type: 'TTA_PREFS_GET' }, options)).prefs;
  assert.deepEqual(prefs.customPersonas, big);
  assert.deepEqual(prefs.accountPreferences, ap);
  assert.ok('customPersonas' in bg.local && 'accountPreferences' in bg.sync);
  const list = await bg.send({ type: 'TTA_LIST_PERSONAS' }, options);
  assert.ok(list.personas.some(p => p.id === 'custom_11'));
  // Fits in sync again — the copy in local is removed.
  await bg.send({ type: 'TTA_PREFS_SET', patch: { customPersonas: big.slice(0, 1) } }, options);
  assert.ok(!('customPersonas' in bg.local));
  assert.deepEqual(
    (await bg.send({ type: 'TTA_PREFS_GET' }, options)).prefs.customPersonas,
    big.slice(0, 1),
  );
});

test('sync quota errors are returned to the options page, not swallowed', async () => {
  const bg = loadBackground({ sync: { filler: 'x'.repeat(102380) } });
  const r = await bg.send(
    { type: 'TTA_PREFS_SET', patch: { fontFamily: 'Inter, sans-serif' } },
    options,
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /QUOTA_BYTES/);
  assert.ok(!('fontFamily' in bg.local));
});

test('switching settings to local moves everything off sync and back', async () => {
  const bg = loadBackground({ sync: { apiKey: 'sk', fontColor: '#abc' } });
  await bg.send({ type: 'TTA_STORAGE_MODE', syncSettings: false }, options);
  assert.deepEqual(Object.keys(bg.sync), []);
  assert.equal(bg.local.fontColor, '#abc');
  assert.equal(bg.local.apiKey, 'sk');
  await bg.send({ type: 'TTA_STORAGE_MODE', syncSettings: true }, options);
  assert.equal(bg.sync.fontColor, '#abc');
  assert.ok(!('fontColor' in bg.local));
  assert.equal(bg.sync.apiKey, 'sk', 'migrated opt-in still on');
});

test('content scripts can neither read keys nor use the options storage API', async () => {
  const bg = loadBackground({ local: { syncSecrets: false, apiKey: 'sk-local', mcpToken: 'm' } });
  const tab = { id: 'self', tab: { url: 'https://x.com/home' }, url: 'https://x.com/home' };
  const r = await bg.send({ type: 'TTA_GET_PREFS' }, tab);
  for (const k of SECRETS) assert.ok(!(k in r.prefs), k);
  for (const type of [
    'TTA_PREFS_GET',
    'TTA_PREFS_SET',
    'TTA_STORAGE_STATUS',
    'TTA_STORAGE_MODE',
    'TTA_STORAGE_NOTICE_SEEN',
  ]) {
    const res = await bg.send({ type, patch: { apiKey: 'evil' }, syncSecrets: true }, tab);
    assert.equal(res.ok, false, type);
  }
  assert.equal(bg.local.apiKey, 'sk-local');
  assert.equal(bg.local.syncSecrets, false);
  // options.html opened as a tab is an extension page.
  const optTab = { id: 'self', tab: { id: 3 }, url: 'chrome-extension://self/options.html' };
  assert.equal((await bg.send({ type: 'TTA_GET_PREFS' }, optTab)).prefs.apiKey, 'sk-local');
});

test('Anthropic: Messages API wire format, system extraction, parse, usage', async () => {
  const bg = loadBackground({
    sync: { anthropicApiKey: 'sk-ant', replyProvider: 'anthropic' },
    respond: () => ({
      json: {
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: ' claude ' },
          { type: 'text', text: 'reply' },
        ],
        usage: { input_tokens: 11, output_tokens: 7 },
      },
    }),
  });
  const r = await bg.send({
    type: 'TTA_GENERATE_REPLY',
    payload: { text: 'hi', persona: 'skeptic' },
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.text, 'claude reply');
  const [req] = bg.requests;
  assert.equal(req.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(req.headers['x-api-key'], 'sk-ant');
  assert.equal(req.headers['anthropic-version'], '2023-06-01');
  assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.ok(!('Authorization' in req.headers));
  assert.equal(req.body.model, 'claude-haiku-5-5');
  assert.ok(req.body.max_tokens > 0);
  assert.ok(!('temperature' in req.body));
  assert.match(req.body.system, /You generate a reply tweet/);
  assert.match(req.body.system, /sharp skeptic/);
  assert.ok(req.body.messages.every(m => m.role !== 'system'));
  assert.equal(req.body.messages.length, 1);
  assert.match(req.body.messages[0].content, /<<<TWEET/);
  const today = new Date().toLocaleDateString('sv-SE');
  assert.deepEqual(bg.local['usage:' + today].models, {
    'anthropic:claude-haiku-5-5': { input: 11, output: 7, calls: 1 },
  });
});

test('Anthropic: missing key → error; new keys never sent to content scripts', async () => {
  const bg = loadBackground({ sync: { anthropicApiKey: 'sk-ant', customApiKey: 'c' } });
  const fromTab = await bg.send({ type: 'TTA_GET_PREFS' }, { tab: { url: 'https://x.com/home' } });
  assert.ok(!('anthropicApiKey' in fromTab.prefs));
  assert.ok(!('customApiKey' in fromTab.prefs));
  const empty = loadBackground();
  const r = await empty.send({ type: 'TTA_TEST_KEY', provider: 'anthropic' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Missing Claude API key/);
});

test('custom provider: URL built from base, key optional', async () => {
  const noKey = loadBackground({
    sync: { customBaseUrl: 'http://localhost:11434/v1/', customModel: 'llama3.3' },
  });
  assert.equal((await noKey.send({ type: 'TTA_TEST_KEY', provider: 'custom' })).ok, true);
  assert.equal(noKey.requests[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.ok(!('Authorization' in noKey.requests[0].headers));
  assert.equal(noKey.requests[0].body.model, 'llama3.3');

  const withKey = loadBackground({
    sync: {
      customBaseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      customApiKey: 'sk-or',
      customModel: 'x/y',
    },
  });
  assert.equal((await withKey.send({ type: 'TTA_TEST_KEY', provider: 'custom' })).ok, true);
  assert.equal(withKey.requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(withKey.requests[0].headers.Authorization, 'Bearer sk-or');

  const unset = loadBackground({ sync: { customModel: 'm' } });
  const r = await unset.send({ type: 'TTA_TEST_KEY', provider: 'custom' });
  assert.equal(r.ok, false);
  assert.match(r.error, /base URL/);
  assert.equal(unset.requests.length, 0);
});

test('TTA_LIST_MODELS: OpenAI format, filtered and cached', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'sk-o' },
    respond: () => ({
      json: {
        data: [
          { id: 'gpt-6.2-sol' },
          { id: 'text-embedding-3-small' },
          { id: 'gpt-6-luna' },
          { id: 'whisper-1' },
        ],
      },
    }),
  });
  const r = await bg.send({ type: 'TTA_LIST_MODELS', provider: 'openai' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([...r.models], ['gpt-6-luna', 'gpt-6.2-sol']);
  assert.equal(bg.requests[0].url, 'https://api.openai.com/v1/models');
  assert.equal(bg.requests[0].headers.Authorization, 'Bearer sk-o');
  const cached = bg.local['tta:models:openai'];
  assert.deepEqual([...cached.models], ['gpt-6-luna', 'gpt-6.2-sol']);
  assert.equal(typeof cached.at, 'number');
});

test('TTA_LIST_MODELS: custom, Anthropic and Gemini', async () => {
  const bg = loadBackground({
    sync: {
      customBaseUrl: 'http://127.0.0.1:1234/v1',
      anthropicApiKey: 'sk-ant',
      geminiApiKey: 'AIza',
    },
    respond: req => {
      if (req.url.includes('anthropic'))
        return {
          json: {
            data: [
              { id: 'claude-sonnet-5-5', type: 'model' },
              { id: 'claude-haiku-5-5', type: 'model' },
            ],
            has_more: false,
          },
        };
      if (req.url.includes('generativelanguage')) {
        return {
          json: {
            models: [
              {
                name: 'models/gemini-3.5-flash-lite',
                supportedGenerationMethods: ['generateContent', 'countTokens'],
              },
              { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
            ],
          },
        };
      }
      return { json: { object: 'list', data: [{ id: 'qwen3-8b' }] } };
    },
  });
  const custom = await bg.send({ type: 'TTA_LIST_MODELS', provider: 'custom' });
  assert.deepEqual([...custom.models], ['qwen3-8b']);
  assert.equal(bg.requests[0].url, 'http://127.0.0.1:1234/v1/models');
  assert.equal(bg.local['tta:models:custom'].base, 'http://127.0.0.1:1234/v1');

  const anthropic = await bg.send({ type: 'TTA_LIST_MODELS', provider: 'anthropic' });
  assert.deepEqual([...anthropic.models], ['claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.match(bg.requests[1].url, /^https:\/\/api\.anthropic\.com\/v1\/models/);
  assert.equal(bg.requests[1].headers['x-api-key'], 'sk-ant');
  assert.equal(bg.requests[1].headers['anthropic-version'], '2023-06-01');

  const gemini = await bg.send({ type: 'TTA_LIST_MODELS', provider: 'gemini' });
  assert.deepEqual([...gemini.models], ['gemini-3.5-flash-lite']);
  assert.match(
    bg.requests[2].url,
    /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models/,
  );
  assert.equal(bg.requests[2].headers['x-goog-api-key'], 'AIza');
  assert.ok(!bg.requests[2].url.includes('AIza'));
});

test('TTA_LIST_MODELS: errors and content-script senders', async () => {
  const bg = loadBackground({
    sync: { grokApiKey: 'bad' },
    respond: () => ({ status: 401, text: 'invalid key' }),
  });
  const r = await bg.send({ type: 'TTA_LIST_MODELS', provider: 'grok' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Grok HTTP 401/);
  assert.ok(!('tta:models:grok' in bg.local));
  const fromTab = await bg.send(
    { type: 'TTA_LIST_MODELS', provider: 'grok' },
    { tab: { url: 'https://x.com/home' } },
  );
  assert.equal(fromTab.ok, false);
  assert.equal(bg.requests.length, 1);
  const noKey = await loadBackground().send({ type: 'TTA_LIST_MODELS', provider: 'deepseek' });
  assert.match(noKey.error, /Missing DeepSeek API key/);
});
