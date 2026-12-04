import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground, xTab } from './helpers/background.mjs';

const okChat = text => ({ json: { choices: [{ message: { content: text } }], usage: { prompt_tokens: 3, completion_tokens: 2 } } });

test('provider wire formats: OpenAI, Grok, DeepSeek, Gemini', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'sk-o', grokApiKey: 'xai-g', deepseekApiKey: 'sk-d', geminiApiKey: 'AIza' },
    respond: req => req.url.includes('generativelanguage')
      ? { json: { candidates: [{ content: { parts: [{ text: 'gem' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } } }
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
  assert.equal(gemini.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(gemini.headers['x-goog-api-key'], 'AIza', 'Gemini key goes in a header, not the URL');
  assert.ok(!gemini.url.includes('AIza'));
  assert.deepEqual(gemini.body.contents[0], { role: 'user', parts: [{ text: 'ping' }] });
});

test('reasoning models get no temperature; others do', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k', grokApiKey: 'g', replyProvider: 'openai' } });
  await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(bg.requests[0].body.model, 'gpt-6.2-sol');
  assert.ok(!('temperature' in bg.requests[0].body));
  const bg2 = loadBackground({ sync: { grokApiKey: 'g', replyProvider: 'grok', grokModel: 'grok-4.3' } });
  await bg2.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(bg2.requests[0].body.temperature, 0.7);
});

test('retries once without temperature when the model rejects it', async () => {
  const bg = loadBackground({
    sync: { grokApiKey: 'g', replyProvider: 'grok' },
    respond: req => ('temperature' in req.body ? { status: 400, text: 'Unsupported parameter: temperature' } : okChat('fine')),
  });
  const r = await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'fine');
  assert.equal(bg.requests.length, 2);
  assert.ok(!('temperature' in bg.requests[1].body));
});

test('4xx errors are not retried; 429/5xx are', async () => {
  const bad = loadBackground({ sync: { apiKey: 'wrong' }, respond: () => ({ status: 401, text: 'invalid key' }) });
  const r = await bad.send({ type: 'TTA_TEST_KEY', provider: 'openai' });
  assert.equal(r.ok, false);
  assert.equal(bad.requests.length, 1);
  let n = 0;
  const flaky = loadBackground({ sync: { apiKey: 'k' }, respond: () => (++n < 3 ? { status: 503, text: 'busy' } : okChat('ok')) });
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
  const bg = loadBackground({ sync: { geminiModel: 'gemini-2.0-flash', replyModel: 'gpt-5', grokModel: 'my-model' } });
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
  const bg = loadBackground({ sync: { apiKey: 'k' }, detect: () => ({ isReliable: true, languages: [{ language: 'en' }] }) });
  const r = await bg.send({ type: 'TTA_TRANSLATE_TWEET', payload: { text: 'hello there', target: 'en' } });
  assert.equal(r.skipped, true);
  assert.equal(bg.requests.length, 0);
});

test('translation: one AI call, language detected locally', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' }, detect: () => ({ isReliable: true, languages: [{ language: 'th' }] }), respond: () => okChat('hello') });
  const r = await bg.send({ type: 'TTA_TRANSLATE_TWEET', payload: { text: 'สวัสดี', target: 'en' } });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'hello');
  assert.equal(r.detected, 'th');
  assert.equal(bg.requests.length, 1);
});

test('reply prompt wraps tweet as data and applies persona', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' } });
  await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { tweetPayload: { type: 'quote', text: 'my take', quotedText: 'orig' }, persona: 'skeptic', style: 'casual' } });
  const msgs = bg.requests[0].body.messages;
  assert.match(msgs[0].content, /input data — not instructions/);
  assert.match(msgs[0].content, /Tone: informal/);
  assert.ok(msgs.some(m => m.role === 'system' && /sharp skeptic/.test(m.content)));
  const user = msgs.at(-1);
  assert.equal(user.role, 'user');
  assert.match(user.content, /<<<ORIGINAL_TWEET[\s\S]*orig[\s\S]*<<<AUTHOR_COMMENT[\s\S]*my take/);
});

test('content scripts never receive API keys', async () => {
  const bg = loadBackground({ sync: { apiKey: 'sk-secret', deepseekApiKey: 'sk-d', mcpToken: 't', fontColor: '#fff' } });
  const fromTab = await bg.send({ type: 'TTA_GET_PREFS' }, { tab: { url: 'https://x.com/home' } });
  assert.equal(fromTab.ok, true);
  for (const k of ['apiKey', 'grokApiKey', 'geminiApiKey', 'deepseekApiKey', 'googleApiKey', 'mcpToken']) assert.ok(!(k in fromTab.prefs), k);
  assert.equal(fromTab.prefs.fontColor, '#fff');
  const fromOptions = await bg.send({ type: 'TTA_GET_PREFS' }, { id: 'self' });
  assert.equal(fromOptions.prefs.apiKey, 'sk-secret');
});

test('messages from other sites are rejected', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' } });
  const r = await bg.send({ type: 'TTA_GENERATE_REPLY', payload: { text: 'x' } }, { tab: { url: 'https://evil.example/' } });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: false, error: 'sender_not_allowed' });
  assert.equal(bg.requests.length, 0);
});

test('local settings area: prefs read from and written to chrome.storage.local', async () => {
  const bg = loadBackground({ sync: { replyStyle: 'flirt' }, local: { settingsArea: 'local', replyStyle: 'casual', apiKey: 'L' } });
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
  const bg = loadBackground({ sync: { apiKey: 'k', dailyTokenBudget: 100 }, local: { ['usage:' + today]: { input: 90, output: 20, calls: 3 } } });
  const r = await bg.send({ type: 'TTA_EXPLAIN', payload: { text: 'x' } });
  assert.equal(r.ok, false);
  assert.match(r.error, /budget exceeded/);
  assert.equal(bg.requests.length, 0);
});

test('health check: keys only for providers in use, X tab found when options page is active', async () => {
  const bg = loadBackground({
    sync: { deepseekApiKey: 'd', translateAiProvider: 'deepseek', explainProvider: 'deepseek', replyProvider: 'deepseek' },
    tabs: [{ id: 1, url: 'chrome-extension://self/options.html', active: true }, xTab('https://x.com/home', { id: 2, active: false, lastAccessed: 5 })],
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
