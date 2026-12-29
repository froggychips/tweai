// Options page tests. Black-box on purpose: they drive options.html through the
// DOM and check chrome.storage, so they survive refactors of options.js.
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/dom.mjs';
import { loadBackground } from './helpers/background.mjs';

const HTML = fs.readFileSync(new URL('../options.html', import.meta.url), 'utf8');
const EN = JSON.parse(
  fs.readFileSync(new URL('../_locales/en/messages.json', import.meta.url), 'utf8'),
);

async function openOptions(opts = {}) {
  // Options reads and writes settings through background messages (TTA_PREFS_*),
  // so the page talks to the real background.js with the same storage.
  const bg = loadBackground({ sync: opts.sync, local: opts.local });
  const sender = { id: 'self', url: 'chrome-extension://self/options.html' };
  // jsdom fires DOMContentLoaded after this synchronous eval, like a real page load.
  const env = loadScripts(['options.js'], {
    html: HTML,
    url: 'chrome-extension://self/options.html',
    onMessage: msg => bg.send(msg, sender),
    ...opts,
  });
  await env.tick(30);
  const $ = id => env.document.getElementById(id);
  return { ...env, sync: bg.sync, local: bg.local, $ };
}

test('applyI18n fills data-i18n text, placeholders, aria-labels and <html lang>', async () => {
  const env = await openOptions({
    getMessage: key => (key in EN ? `T(${key})` : ''),
    uiLanguage: 'ru',
  });
  const doc = env.document;
  assert.equal(doc.querySelector('[data-i18n="btn_save"]').textContent, 'T(btn_save)');
  assert.equal(env.$('cpLabel').getAttribute('placeholder'), 'T(ph_persona_name)');
  assert.equal(env.$('tta-onboarding').getAttribute('aria-label'), 'T(onboarding_aria)');
  assert.equal(doc.documentElement.lang, 'ru');
  const translated = [...doc.querySelectorAll('[data-i18n]')].filter(el =>
    el.textContent.startsWith('T('),
  );
  assert.ok(translated.length > 50, `${translated.length} elements localized`);
  env.close();
});

test('applyI18n keeps the built-in English text when a message is missing', async () => {
  const env = await openOptions();
  assert.equal(env.document.querySelector('[data-i18n="btn_save"]').textContent, 'Save');
  env.close();
});

test('a saved model id that is not in the dropdown is kept, not overwritten', async () => {
  const env = await openOptions({
    sync: { translateModel: 'my-finetune-2026', onboardingDone: true },
  });
  const sel = env.$('translateModel');
  assert.equal(sel.value, 'my-finetune-2026');
  assert.ok([...sel.options].some(o => o.value === 'my-finetune-2026'));

  env.$('save').click();
  await env.tick(10);
  assert.equal(env.sync.translateModel, 'my-finetune-2026');
  env.close();
});

test('onboarding wizard shows on first run and not after it was completed', async () => {
  let env = await openOptions();
  assert.equal(env.$('tta-onboarding').style.display, 'flex');
  env.$('ob-skip').click();
  await env.tick(10);
  assert.equal(env.sync.onboardingDone, true);
  assert.equal(env.$('tta-onboarding').style.display, 'none');
  env.close();

  env = await openOptions({ sync: { onboardingDone: true } });
  assert.notEqual(env.$('tta-onboarding').style.display, 'flex');
  env.close();
});

test('Save writes settings to sync and API keys to local (secrets never sync by default)', async () => {
  const env = await openOptions({ sync: { onboardingDone: true } });
  env.$('apiKey').value = '  sk-test  ';
  env.$('dailyTokenBudget').value = '-5';
  env.$('mcpUrl').value = ' http://127.0.0.1:3000 ';
  env.$('save').click();
  await env.tick(10);

  const expected = [
    'apiKey',
    'translateModel',
    'explainModel',
    'replyModel',
    'grokApiKey',
    'grokModel',
    'geminiApiKey',
    'geminiModel',
    'deepseekApiKey',
    'deepseekModel',
    'translateAiProvider',
    'explainProvider',
    'replyProvider',
    'autoTranslateTweets',
    'targetLanguage',
    'translationProvider',
    'googleApiKey',
    'fontFamily',
    'fontColor',
    'bgStyle',
    'persona',
    'dailyTokenBudget',
    'replyLanguage',
    'mcpUrl',
    'mcpToken',
  ];
  const SECRETS = [
    'apiKey',
    'grokApiKey',
    'geminiApiKey',
    'deepseekApiKey',
    'googleApiKey',
    'mcpToken',
  ];
  for (const key of expected) {
    const area = SECRETS.includes(key) ? env.local : env.sync;
    assert.ok(key in area, `saved ${key}`);
  }
  for (const key of SECRETS) assert.equal(key in env.sync, false, `${key} not in sync`);
  assert.equal(env.local.apiKey, 'sk-test');
  assert.equal(env.sync.dailyTokenBudget, 0);
  assert.equal(env.sync.mcpUrl, 'http://127.0.0.1:3000');
  assert.equal(env.sync.persona, 'default');
  assert.equal(env.sync.replyProvider, 'openai');
  env.close();
});

test('with sync turned off, Save writes to chrome.storage.local instead', async () => {
  const env = await openOptions({ local: { settingsArea: 'local', onboardingDone: true } });
  env.$('apiKey').value = 'sk-local';
  env.$('save').click();
  await env.tick(10);
  assert.equal(env.local.apiKey, 'sk-local');
  assert.equal('apiKey' in env.sync, false);
  env.close();
});

test('Save asks for host access to the Custom provider URL', async () => {
  const env = await openOptions({ sync: { onboardingDone: true } });
  const asked = [];
  env.window.chrome.permissions.request = async q => {
    asked.push(q);
    return true;
  };
  env.$('customBaseUrl').value = 'https://openrouter.ai/api/v1';
  env.$('save').click();
  await env.tick(10);
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [{ origins: ['https://openrouter.ai/*'] }]);
  assert.equal(env.sync.customBaseUrl, 'https://openrouter.ai/api/v1');
  env.close();
});
