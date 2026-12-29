import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadContentScript, tweet } from './helpers/dom.mjs';

const payloadOf = (env, i = 0) =>
  JSON.parse(
    JSON.stringify(env.run(`extractTweetPayload(document.querySelectorAll('article')[${i}])`)),
  );

test('extractTweetPayload: original tweet', () => {
  const env = loadContentScript(`<main>${tweet({ text: 'Just shipped v2' })}</main>`);
  assert.deepEqual(payloadOf(env), {
    type: 'original',
    text: 'Just shipped v2',
    quotedText: null,
    thread: null,
  });
});

test('extractTweetPayload: quote tweet separates own text from quoted text', () => {
  const quoted = `<div role="link" tabindex="0"><div data-testid="tweetText" lang="en">Original claim</div></div>`;
  const env = loadContentScript(
    `<main>${tweet({ text: 'Strong disagree', extra: quoted })}</main>`,
  );
  const p = payloadOf(env);
  assert.equal(p.type, 'quote');
  assert.equal(p.text, 'Strong disagree');
  assert.equal(p.quotedText, 'Original claim');
});

test('extractTweetPayload: repost without own words → null (no AI Reply)', () => {
  const env = loadContentScript(`<main>${tweet({ text: '', social: 'Bob reposted' })}</main>`);
  assert.equal(env.run(`extractTweetPayload(document.querySelector('article'))`), null);
});

test('extractTweetPayload: thread context on a status page', () => {
  const env = loadContentScript(
    `<main>${tweet({ handle: 'alice', text: 'First point' })}${tweet({ handle: 'bob', text: 'Reply to it' })}</main>`,
    { url: 'https://x.com/bob/status/123' },
  );
  const p = payloadOf(env, 1);
  assert.equal(p.type, 'thread_reply');
  assert.deepEqual(p.thread, ['@alice: First point']);
});

test('UI is attached to tweets on boot', async () => {
  const env = loadContentScript(
    `<main>${tweet()}${tweet({ handle: 'bob', text: 'Second' })}</main>`,
  );
  await env.tick(20);
  assert.equal(env.document.querySelectorAll('.tta-translation').length, 2);
});

test('a photo without a caption gets no UI, and nothing is sent for translation', async () => {
  const photo = `
    <article data-testid="tweet"><div><div><div></div><div>
      <div data-testid="User-Name"><a href="/bob">Bob</a> @bob · Dec 7</div>
      <div data-testid="tweetPhoto"><img alt=""></div>
      <div role="group"><button data-testid="reply">4</button></div>
    </div></div></div></article>`;
  const env = loadContentScript(`<main>${photo}${tweet()}</main>`, {
    onMessage: msg =>
      msg.type === 'TTA_GET_PREFS'
        ? { ok: true, prefs: { autoTranslateTweets: true }, uiLang: 'ru' }
        : { ok: true, text: 'T' },
  });
  await env.tick(20);
  for (const o of env.observed) o.fire();
  await env.tick(20);
  assert.equal(env.document.querySelectorAll('.tta-translation').length, 1);
  const sent = env.messages.filter(m => m.type === 'TTA_TRANSLATE_TWEET');
  assert.deepEqual(
    sent.map(m => m.payload.text),
    ['Hello world'],
  );
});

test('incremental scan: tweets added later get UI, existing ones are not duplicated', async () => {
  const env = loadContentScript(`<main id="feed">${tweet()}</main>`);
  await env.tick(20);
  const feed = env.document.getElementById('feed');
  const wrap = env.document.createElement('div');
  wrap.innerHTML = tweet({ handle: 'carol', text: 'Lazy loaded' });
  feed.appendChild(wrap);
  await env.tick(300);
  assert.equal(env.document.querySelectorAll('.tta-translation').length, 2);
  assert.equal(env.document.querySelectorAll('article .tta-translation').length, 2);
});

test('incremental scan: text arriving later in an existing article attaches UI', async () => {
  const env = loadContentScript(
    `<main><article data-testid="tweet"><div data-testid="User-Name"><a href="/dave">dave</a></div></article></main>`,
  );
  await env.tick(20);
  assert.equal(env.document.querySelectorAll('.tta-translation').length, 0);
  const text = env.document.createElement('div');
  text.setAttribute('data-testid', 'tweetText');
  text.textContent = 'Now with text';
  env.document.querySelector('article').appendChild(text);
  await env.tick(300);
  assert.equal(env.document.querySelectorAll('.tta-translation').length, 1);
});

test('X "Translate post" labels are removed from added nodes', async () => {
  const env = loadContentScript(`<main id="feed"></main>`);
  await env.tick(20);
  const span = env.document.createElement('span');
  span.textContent = 'Translate post';
  env.document.getElementById('feed').appendChild(span);
  await env.tick(300);
  assert.equal(env.document.querySelector('#feed span'), null);
});

test('translation queue: at most 3 in flight, identical texts share one request', async () => {
  let inFlight = 0;
  let peak = 0;
  let translateCalls = 0;
  const env = loadContentScript(`<main></main>`, {
    onMessage: async msg => {
      if (msg.type !== 'TTA_TRANSLATE_TWEET') return { ok: true };
      translateCalls++;
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise(r => setTimeout(r, 30));
      inFlight--;
      return { ok: true, text: 'T:' + msg.payload.text };
    },
  });
  const results = await env.run(`Promise.all([
    ...Array.from({ length: 8 }, (_, i) => requestTranslation('k' + i, 'text ' + i, 'en')),
    requestTranslation('k0', 'text 0', 'en'),
  ])`);
  assert.equal(peak, 3);
  assert.equal(translateCalls, 8, 'duplicate key reused the in-flight request');
  assert.equal(results[8].text, 'T:text 0');
});

test('reply tone select defaults to formal and saves the choice through background', async () => {
  const env = loadContentScript(`<main>${tweet()}</main>`);
  await env.tick(20);
  const sel = env.document.querySelector('[data-style-select]');
  assert.equal(sel.value, 'formal');
  sel.value = 'casual';
  sel.dispatchEvent(new env.window.Event('change'));
  assert.ok(env.messages.some(m => m.type === 'TTA_SET_REPLY_STYLE' && m.style === 'casual'));
});

test('errors from background are shown with their reason', async () => {
  const env = loadContentScript(`<main>${tweet()}</main>`, {
    onMessage: msg =>
      msg.type === 'TTA_GENERATE_REPLY'
        ? { ok: false, error: 'Error: Missing DeepSeek API key' }
        : undefined,
  });
  await env.tick(20);
  env.document.querySelector('[data-tta-act="reply"]').click();
  await env.tick(20);
  assert.equal(
    env.document.querySelector('[data-tta-section="suggested-reply"]').textContent,
    'Reply failed: Missing DeepSeek API key',
  );
});

test('translation cache is pruned to the newest entries', async () => {
  const env = loadContentScript(`<main></main>`);
  for (let i = 0; i < 2105; i++) env.localData['tta:tr:en:' + i] = { v: 'x', at: i };
  env.localData['tta:tr:en:legacy'] = 'old string entry';
  await env.run('pruneCache()');
  const keys = Object.keys(env.localData).filter(k => k.startsWith('tta:tr:'));
  assert.equal(keys.length, 2000);
  assert.ok(!('tta:tr:en:legacy' in env.localData), 'legacy entries (no timestamp) go first');
  assert.ok('tta:tr:en:2104' in env.localData);
  assert.deepEqual(JSON.parse(JSON.stringify(env.localData['tta:tr:en:2104'])), {
    v: 'x',
    at: 2104,
  });
});
