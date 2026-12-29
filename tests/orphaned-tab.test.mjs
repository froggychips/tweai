// The extension was updated, reloaded or removed while an x.com tab stayed open: the old
// content script keeps running without chrome.*. It must say so once and stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadContentScript, tweet } from './helpers/dom.mjs';

// What Chromium does to such a script: runtime.id disappears, every chrome.* call throws.
function orphan(env) {
  const dead = () => {
    throw new Error('Extension context invalidated.');
  };
  const { chrome } = env.window;
  chrome.runtime.id = undefined;
  Object.assign(chrome.runtime, { sendMessage: dead, connect: dead });
  Object.assign(chrome.i18n, { getMessage: dead, detectLanguage: dead });
  Object.assign(chrome.storage.local, { get: dead, set: dead, remove: dead });
}

async function openTab(opts = {}) {
  const env = loadContentScript(`<main id="feed">${tweet()}</main>`, opts);
  await env.tick(20);
  const $ = sel => env.document.querySelector(sel);
  return {
    ...env,
    $,
    notices: () => env.document.querySelectorAll('.tta-reload-notice').length,
    addPost: async text => {
      $('#feed').insertAdjacentHTML('beforeend', tweet({ text }));
      await env.tick(300);
      return $('#feed').lastElementChild;
    },
  };
}

test('live extension: no notice, buttons work', async () => {
  const env = await openTab({ onMessage: () => ({ ok: true, text: 'gist' }) });
  env.$('[data-tta-act="explain"]').click();
  await env.tick(20);
  assert.equal(env.$('[data-tta-section="ai-analysis"]').textContent, 'gist');
  await env.addPost('second');
  assert.equal(env.notices(), 0);
});

test('next page change: one notice, nothing more is added to the page', async () => {
  const env = await openTab();
  const sent = env.messages.length;
  orphan(env);
  const post = await env.addPost('after the update');
  assert.equal(env.notices(), 1);
  assert.equal(post.querySelector('.tta-translation'), null);
  assert.equal(env.messages.length, sent);

  env.$('.tta-reload-close').click();
  await env.addPost('one more');
  env.window.dispatchEvent(new env.window.Event('popstate'));
  await env.tick(300);
  assert.equal(env.notices(), 0, 'dismissed notice does not come back by itself');
});

test('a click on our controls shows the notice instead of an error or silence', async () => {
  const env = await openTab();
  orphan(env);
  env.$('[data-tta-act="explain"]').click();
  assert.equal(env.notices(), 1);
  assert.equal(env.$('.tta-submenu').hidden, true);
  assert.equal(env.$('[data-tta-section="ai-analysis"]').textContent, '');

  env.$('.tta-reload-close').click();
  assert.equal(env.notices(), 0);
  env.$('[data-tta-act="reply"]').click();
  assert.equal(env.notices(), 1, 'dismissed notice returns on a click');
  assert.equal(env.$('[data-tta-section="suggested-reply"]').textContent, '');
});

test('Enter in the prompt box keeps the text; typing is not blocked', async () => {
  const env = await openTab();
  orphan(env);
  const input = env.$('.tta-compose-input');
  input.value = 'a long prompt';
  const press = init => {
    const e = new env.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    input.dispatchEvent(e);
    return e.defaultPrevented;
  };
  assert.equal(press({ key: 'a' }), false);
  assert.equal(press({ key: 'Enter', shiftKey: true }), false);
  assert.equal(press({ key: 'Enter' }), true);
  await env.tick(20);
  assert.equal(input.value, 'a long prompt');
  assert.equal(env.notices(), 1);
});

test('notice texts are read while chrome.i18n still works', async () => {
  const env = await openTab({ getMessage: key => `T(${key})` });
  orphan(env);
  await env.addPost('x');
  assert.equal(env.$('.tta-reload-notice span').textContent, 'T(cs_reload_notice)');
  assert.equal(env.$('.tta-reload-btn').textContent, 'T(cs_reload)');
});

const autoTranslate = {
  onMessage: msg =>
    msg.type === 'TTA_GET_PREFS'
      ? { ok: true, prefs: { autoTranslateTweets: true }, uiLang: 'ru' }
      : new Promise(() => {}),
};

test('a post that scrolls into view afterwards gets 🌐, not an endless "…"', async () => {
  const env = await openTab(autoTranslate);
  assert.equal(env.$('[data-tta-translation]').textContent, '…');
  orphan(env);
  env.observed[0].fire();
  await env.tick(20);
  assert.equal(env.$('[data-tta-act="translate"]').textContent, '🌐');
  assert.equal(env.$('[data-tta-translation]').textContent, '—');
  assert.equal(env.notices(), 1);
});

test('a translation cut off by the update is not reported as failed', async () => {
  let cut;
  const env = await openTab({
    onMessage: msg =>
      msg.type === 'TTA_GET_PREFS'
        ? autoTranslate.onMessage(msg)
        : new Promise((_, reject) => {
            cut = () => reject(new Error('Extension context invalidated.'));
          }),
  });
  env.observed[0].fire();
  await env.tick(20);
  assert.equal(env.$('[data-tta-translation]').textContent, 'Translating…');
  orphan(env);
  cut();
  await env.tick(20);
  assert.equal(env.$('[data-tta-translation]').textContent, '—');
  assert.equal(env.notices(), 1);
});
