// Auto-translate by language: which posts are sent, which get 🌐 for a manual translation.
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadContentScript, loadScripts, tweet } from './helpers/dom.mjs';
import { loadBackground } from './helpers/background.mjs';

// Timeline with one post per language; every block "scrolls into view".
async function timeline(tweets, prefs, opts = {}) {
  const env = loadContentScript(`<main>${tweets.map(tweet).join('')}</main>`, {
    ...opts,
    onMessage: msg => {
      if (msg.type === 'TTA_GET_PREFS')
        return { ok: true, prefs: { autoTranslateTweets: true, ...prefs }, uiLang: 'ru-RU' };
      if (msg.type === 'TTA_TRANSLATE_TWEET')
        return opts.translate?.(msg) || { ok: true, text: 'T:' + msg.payload.text };
      return { ok: true };
    },
  });
  await env.tick(20);
  env.observed.forEach(o => o.fire());
  await env.tick(20);
  const rows = [...env.document.querySelectorAll('.tta-translation')];
  return {
    ...env,
    sent: () => env.messages.filter(m => m.type === 'TTA_TRANSLATE_TWEET').map(m => m.payload.text),
    globe: i => rows[i].querySelector('[data-tta-act="translate"]'),
    text: i => rows[i].querySelector('[data-tta-translation]').textContent,
  };
}
const POSTS = [
  { text: 'hello', lang: 'en' },
  { text: 'สวัสดี', lang: 'th' },
  { text: 'こんにちは', lang: 'ja' },
  { text: 'привет', lang: 'ru' },
];

test('langCode: region dropped, legacy codes renamed, "no language" codes ignored', () => {
  const env = loadContentScript('<main></main>');
  const cases = {
    en: 'en',
    EN: 'en',
    'zh-cn': 'zh',
    'pt-BR': 'pt',
    iw: 'he',
    in: 'id',
    und: null,
    zxx: null,
    qme: null,
    qht: null,
    qam: null,
    art: null,
    '': null,
  };
  for (const [tag, want] of Object.entries(cases))
    assert.equal(env.run(`langCode(${JSON.stringify(tag)})`), want, tag || '(empty)');
  assert.equal(env.run('langCode(null)'), null);
});

test('tweetLang: language of the post itself, not of the quoted one', () => {
  const quoted = `<div role="link" tabindex="0"><div data-testid="tweetText" lang="ja">引用</div></div>`;
  const env = loadContentScript(`<main>${tweet({ lang: 'th', extra: quoted })}</main>`);
  assert.equal(env.run(`tweetLang(document.querySelector('article'))`), 'th');
});

test('nothing ticked: every foreign language is translated, the target language is not sent', async () => {
  for (const autoTranslateMode of ['except', 'only', undefined]) {
    const env = await timeline(POSTS, { autoTranslateMode, autoTranslateLangs: [] });
    assert.deepEqual(env.sent(), ['hello', 'สวัสดี', 'こんにちは'], String(autoTranslateMode));
    assert.equal(env.text(0), 'T:hello');
    assert.equal(env.globe(3).textContent, '🌐');
  }
});

test('settings saved before this option existed keep working', async () => {
  const env = await timeline(POSTS, {});
  assert.equal(env.sent().length, 3);
});

test('"except": ticked languages are left alone and offer 🌐', async () => {
  const env = await timeline(POSTS, {
    autoTranslateMode: 'except',
    autoTranslateLangs: ['en', 'ja'],
  });
  assert.deepEqual(env.sent(), ['สวัสดี']);
  assert.equal(env.globe(0).textContent, '🌐');
  assert.equal(env.text(0), '—', 'no pending "…"');
  assert.equal(env.observed.length, 1, 'skipped posts are not even observed');
});

test('"only": just the ticked languages are translated', async () => {
  const env = await timeline(POSTS, { autoTranslateMode: 'only', autoTranslateLangs: ['th'] });
  assert.deepEqual(env.sent(), ['สวัสดี']);
  assert.equal(env.globe(0).textContent, '🌐');
  assert.equal(env.globe(2).textContent, '🌐');
});

test('explicit target language wins over the browser language', async () => {
  const env = await timeline(POSTS, { targetLanguage: 'en' });
  assert.deepEqual(env.sent(), ['สวัสดี', 'こんにちは', 'привет']);
});

test('🌐 translates a skipped post by hand', async () => {
  const env = await timeline(POSTS, { autoTranslateLangs: ['en'] });
  env.globe(0).click();
  await env.tick(20);
  assert.equal(env.text(0), 'T:hello');
  assert.ok(env.sent().includes('hello'));
});

test('🌐 on a post in the target language gets an answer, not an empty row', async () => {
  const env = await timeline(POSTS, {}, { translate: () => ({ ok: true, skipped: true }) });
  env.globe(3).click();
  await env.tick(20);
  assert.equal(env.text(3), 'Already in your target language');
});

test('no language from X: Chrome decides if it is confident, otherwise the post is translated', async () => {
  const posts = [
    { text: 'no tag, sure', lang: '' },
    { text: 'und, sure', lang: 'und' },
    { text: 'no tag, unsure', lang: '' },
  ];
  const env = await timeline(
    posts,
    { autoTranslateLangs: ['en'] },
    { detect: text => ({ isReliable: /, sure/.test(text), languages: [{ language: 'en' }] }) },
  );
  assert.deepEqual(env.sent(), ['no tag, unsure']);
  assert.equal(env.globe(0).textContent, '🌐');
  assert.equal(env.text(1), '—');
});

test('a failed translation says why and leaves 🌐 to retry', async () => {
  let fail = true;
  const env = await timeline(
    [POSTS[0]],
    {},
    { translate: () => (fail ? { ok: false, error: 'Error: OpenAI HTTP 500' } : undefined) },
  );
  assert.equal(env.text(0), 'Translation failed: OpenAI HTTP 500');
  fail = false;
  env.globe(0).click();
  await env.tick(20);
  assert.equal(env.text(0), 'T:hello');
});

test('auto-translate off: every post waits for 🌐', async () => {
  const env = await timeline(POSTS, { autoTranslateTweets: false, autoTranslateLangs: ['th'] });
  assert.deepEqual(env.sent(), []);
  assert.equal(env.globe(1).textContent, '🌐');
});

// --- Options ---

const HTML = fs.readFileSync(new URL('../options.html', import.meta.url), 'utf8');

async function openOptions(sync = {}) {
  const bg = loadBackground({ sync: { onboardingDone: true, ...sync } });
  const sender = { id: 'self', url: 'chrome-extension://self/options.html' };
  const env = loadScripts(['options.js'], {
    html: HTML,
    url: 'chrome-extension://self/options.html',
    onMessage: msg => bg.send(msg, sender),
  });
  await env.tick(30);
  const $ = id => env.document.getElementById(id);
  const chip = lang => $('autoTranslateLangs').querySelector(`input[value="${lang}"]`);
  return { ...env, sync: bg.sync, $, chip };
}

test('Options offers the "Translate to" languages and saves the choice', async () => {
  let env = await openOptions();
  const offered = [...env.$('targetLanguage').options].map(o => o.value).filter(v => v !== 'auto');
  const chips = [...env.$('autoTranslateLangs').querySelectorAll('input')].map(i => i.value);
  assert.deepEqual(chips, offered);
  assert.equal(env.$('autoTranslateMode').value, 'except');
  assert.equal(env.$('autoTranslateLangs').querySelectorAll('input:checked').length, 0);

  env.$('autoTranslateMode').value = 'only';
  env.chip('th').click();
  env.chip('ja').click();
  env.$('save').click();
  await env.tick(10);
  const saved = env.sync;
  assert.equal(saved.autoTranslateMode, 'only');
  assert.deepEqual([...saved.autoTranslateLangs].sort(), ['ja', 'th']);
  env.close();

  env = await openOptions(saved);
  assert.equal(env.$('autoTranslateMode').value, 'only');
  assert.equal(env.chip('th').checked, true);
  assert.equal(env.chip('en').checked, false);
  env.close();
});

test('Options: "only" with nothing ticked says that everything is still translated', async () => {
  const env = await openOptions();
  const hint = () => env.$('autoTranslateLangsHint').textContent;
  assert.match(hint(), /Tick the languages you read yourself/);

  env.$('autoTranslateMode').value = 'only';
  env.$('autoTranslateMode').dispatchEvent(new env.window.Event('change', { bubbles: true }));
  assert.match(hint(), /every post is translated/);

  env.chip('th').click();
  assert.match(hint(), /Posts in other languages stay as they are/);
  env.close();
});
