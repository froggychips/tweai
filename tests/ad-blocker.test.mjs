import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/dom.mjs';

const AD = '<article id="ad"><span>Promoted</span><div>Buy now</div></article>';
const POST = '<article id="post"><div data-testid="tweetText">Hello</div></article>';

async function setup(local = {}, body = `<main id="feed">${POST}${AD}</main>`) {
  const env = loadScripts(['selectors.js', 'ad-blocker.js'], { body, local });
  await env.tick(10);
  const $ = id => env.document.getElementById(id);
  return { ...env, $ };
}

const FRAME = 50; // longer than one animation frame in jsdom

const post = (id, header = '') =>
  `<article id="${id}"><div class="header">${header}</div><div data-testid="tweetText">Hello</div></article>`;

// Loads the blocker into a page where everything it keeps running can be counted.
async function setupWatched(local = {}, body = '') {
  const env = loadScripts(['selectors.js'], { body: `<main id="feed">${body}</main>`, local });
  const { window } = env;
  const running = { observers: new Set(), timers: 0, frames: new Set() };
  const NativeObserver = window.MutationObserver;
  window.MutationObserver = class extends NativeObserver {
    observe(...args) {
      running.observers.add(this);
      super.observe(...args);
    }
    disconnect() {
      running.observers.delete(this);
      super.disconnect();
    }
  };
  const nativeFrame = window.requestAnimationFrame;
  const nativeCancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = fn => {
    const id = nativeFrame(() => {
      running.frames.delete(id);
      fn();
    });
    running.frames.add(id);
    return id;
  };
  window.cancelAnimationFrame = id => {
    running.frames.delete(id);
    nativeCancel(id);
  };
  for (const name of ['setInterval', 'setTimeout']) {
    window[name] = () => {
      running.timers++;
      return 0;
    };
  }
  window.navigation = new window.EventTarget(); // jsdom has no Navigation API
  window.eval(fs.readFileSync(new URL('../ad-blocker.js', import.meta.url), 'utf8'));
  await env.tick(10);

  // Every post the blocker looks at, and how many times it walked the whole page.
  const S = window.TTASelectors;
  const checked = [];
  const { isPromotedPost, findPostArticles } = S;
  S.isPromotedPost = a => {
    checked.push(a.id);
    return isPromotedPost(a);
  };
  let fullPasses = 0;
  S.findPostArticles = root => {
    if (root === env.document) fullPasses++;
    return findPostArticles(root);
  };
  const $ = id => env.document.getElementById(id);
  const add = (html, parent = $('feed')) => parent.insertAdjacentHTML('beforeend', html);
  const send = (name, extra) => env.dispatch({ type: 'TTA_ADBLOCK', name, ...extra });
  // Until the blocker has nothing left to do, however slow the machine is.
  const settle = async () => {
    do await env.tick(5);
    while (running.frames.size);
  };
  return { ...env, $, add, send, settle, running, checked, fullPasses: () => fullPasses };
}

test('disabled by default: ads are left alone and nothing is counted', async () => {
  const env = await setup();
  assert.equal(env.$('ad').classList.contains('tta-ad-blocked'), false);
  assert.equal(env.$('ad').style.display, '');
  assert.equal(env.local.blockedAdsCount, undefined);
  const r = await env.dispatch({ type: 'TTA_ADBLOCK', name: 'GET_STATS' });
  assert.equal(r.settings.enabled, false);
  env.close();
});

test('enabled (remove mode, the default): promoted post is hidden, ordinary post untouched', async () => {
  const env = await setup({ adBlockerEnabled: true });
  assert.equal(env.$('ad').style.display, 'none');
  assert.equal(env.$('ad').getAttribute('data-tta-mode'), 'removed');
  assert.equal(env.$('post').classList.contains('tta-ad-blocked'), false);
  assert.equal(env.$('post').style.display, '');
  env.close();
});

test('stats: each ad is counted once and persisted', async () => {
  const env = await setup({ adBlockerEnabled: true, blockedAdsCount: 4 });
  assert.equal(env.local.blockedAdsCount, 5);
  assert.match(env.local.lastBlockedTime, /^\d{4}-\d\d-\d\dT/);

  // Another ad arrives; re-scans of the old one do not count it again.
  const cell = env.document.createElement('div');
  cell.setAttribute('data-testid', 'cellInnerDiv');
  cell.id = 'ad2';
  const badge = env.document.createElement('div');
  badge.setAttribute('data-testid', 'promoted-badge');
  cell.append(badge);
  env.$('feed').append(cell);
  await env.tick(FRAME);

  const r = await env.dispatch({ type: 'TTA_ADBLOCK', name: 'GET_STATS' });
  assert.equal(r.stats.blocked, 6);
  assert.equal(env.local.blockedAdsCount, 6);
  assert.equal(env.$('ad2').getAttribute('data-tta-mode'), 'removed');
  env.close();
});

test('chill mode: a cat picture instead of the ad', async () => {
  const env = await setup({
    adBlockerEnabled: true,
    removeAdsCompletely: false,
    chillModeEnabled: true,
  });
  const ad = env.$('ad');
  assert.equal(ad.getAttribute('data-tta-mode'), 'chill');
  assert.ok(ad.classList.contains('tta-chill'));
  const img = ad.querySelector('.tta-cat-box img');
  assert.match(img.src, /^https:\/\/i\.pinimg\.com\//);
  assert.equal(img.alt, 'Cute cat');
  assert.match(ad.querySelector('.tta-cat-overlay').textContent, /cute cat/);
  env.close();
});

test('placeholder mode: a text notice instead of the ad, drawn by the styles', async () => {
  const env = await setup({ adBlockerEnabled: true, removeAdsCompletely: false });
  const ad = env.$('ad');
  assert.equal(ad.getAttribute('data-tta-mode'), 'blocked');
  assert.ok(ad.classList.contains('tta-ad-blocked'));
  assert.equal(ad.classList.contains('tta-chill'), false);
  assert.match(env.$('tta-adblock-styles').textContent, /content: 'THIS AD HAS BEEN BLOCKED'/);
  env.close();
});

test('messages from Options: enable at runtime, switch mode, disable unmarks', async () => {
  const env = await setup();
  await env.dispatch({ type: 'TTA_ADBLOCK', name: 'TOGGLE_ENABLED', enabled: true });
  assert.equal(env.$('ad').getAttribute('data-tta-mode'), 'removed');
  assert.equal(env.local.adBlockerEnabled, true);

  await env.dispatch({
    type: 'TTA_ADBLOCK',
    name: 'UPDATE_SETTINGS',
    removeCompletely: false,
    chillMode: true,
  });
  assert.equal(env.$('ad').getAttribute('data-tta-mode'), 'chill');
  assert.equal(env.local.chillModeEnabled, true);

  await env.dispatch({ type: 'TTA_ADBLOCK', name: 'TOGGLE_ENABLED', enabled: false });
  assert.equal(env.$('ad').classList.contains('tta-ad-blocked'), false);
  assert.equal(env.$('ad').hasAttribute('data-tta-mode'), false);
  env.close();
});

test('panel: built from DOM nodes, shows state and count, toggles the blocker', async () => {
  const env = await setup({ adBlockerEnabled: true, adBlockerPanelEnabled: true });
  const panel = env.$('tta-ad-panel');
  assert.equal(panel.querySelector('.card').getAttribute('aria-label'), 'Ad Blocker');
  assert.equal(panel.querySelector('.counter').textContent, '1');
  const toggle = panel.querySelector('.toggle');
  assert.equal(toggle.textContent, 'ON');
  toggle.click();
  await env.tick(5);
  assert.equal(toggle.textContent, 'OFF');
  assert.equal(env.local.adBlockerEnabled, false);
  assert.equal(env.$('ad').classList.contains('tta-ad-blocked'), false);

  await env.dispatch({ type: 'TTA_ADBLOCK', name: 'TOGGLE_PANEL', visible: false });
  assert.equal(env.$('tta-ad-panel'), null);
  env.close();
});

test('load: a new post is the only one checked, the rest of the timeline is not', async () => {
  const timeline = Array.from({ length: 60 }, (_, i) => post(`p${i}`)).join('');
  const env = await setupWatched({ adBlockerEnabled: true }, timeline);
  env.add(`<div data-testid="cellInnerDiv">${post('organic')}</div>`);
  await env.settle();
  assert.deepEqual(env.checked, ['organic']);
  env.add(`<div data-testid="cellInnerDiv">${post('promoted', '<span>Реклама</span>')}</div>`);
  await env.settle();
  assert.deepEqual(env.checked, ['organic', 'promoted']);
  assert.equal(env.fullPasses(), 0);
  assert.equal(env.$('promoted').style.display, 'none');
  assert.equal(env.$('organic').style.display, '');
  env.close();
});

test('load: many changes in one post are one check; a big burst is one pass over the page', async () => {
  const env = await setupWatched({ adBlockerEnabled: true }, post('a') + post('b'));
  for (let i = 0; i < 30; i++) env.add(`<i>${i}</i>`, env.$('a'));
  await env.settle();
  assert.deepEqual(env.checked, ['a']);
  assert.equal(env.fullPasses(), 0);

  for (let i = 0; i < 300; i++) env.add(post(`n${i}`, i === 299 ? '<span>Ad</span>' : ''));
  await env.settle();
  assert.equal(env.fullPasses(), 1);
  assert.equal(env.$('n299').getAttribute('data-tta-mode'), 'removed');
  env.close();
});

test('a label that arrives after the post is caught, only that post is re-checked', async () => {
  const env = await setupWatched({ adBlockerEnabled: true }, post('a') + post('late') + post('b'));
  assert.equal(env.$('late').style.display, '');
  env.add('<div dir="ltr"><span>Ad</span></div>', env.$('late').querySelector('.header'));
  await env.settle();
  assert.equal(env.$('late').getAttribute('data-tta-mode'), 'removed');
  assert.deepEqual(env.checked, ['late']);
  env.close();
});

test('switched off, the blocker keeps nothing running', async () => {
  const env = await setupWatched({}, post('ad', '<span>Ad</span>'));
  const { running } = env;
  assert.deepEqual([running.observers.size, running.timers, running.frames.size], [0, 0, 0]);

  await env.send('TOGGLE_ENABLED', { enabled: true });
  assert.equal(running.observers.size, 1);
  await env.send('TOGGLE_ENABLED', { enabled: true }); // Options sends it on every save
  assert.equal(running.observers.size, 1, 'a repeated switch-on adds nothing');

  env.add(post('ad2', '<span>Ad</span>'));
  await null; // the observer has fired, the frame is still pending
  assert.equal(running.frames.size, 1);
  await env.send('TOGGLE_ENABLED', { enabled: false });
  assert.deepEqual([running.observers.size, running.frames.size], [0, 0]);

  const passes = env.fullPasses();
  env.add(post('ad3', '<span>Ad</span>'));
  env.window.navigation.dispatchEvent(new env.window.Event('navigatesuccess'));
  env.window.dispatchEvent(new env.window.Event('popstate'));
  await env.settle();
  assert.equal(env.fullPasses(), passes);
  for (const id of ['ad', 'ad2', 'ad3']) assert.equal(env.$(id).style.display, '', id);
  env.close();
});

test('navigation: one full pass, with the Navigation API and with popstate', async () => {
  const env = await setupWatched({ adBlockerEnabled: true }, post('a'));
  env.window.navigation.dispatchEvent(new env.window.Event('navigatesuccess'));
  await env.settle();
  assert.equal(env.fullPasses(), 1);
  // The back button fires both events.
  env.window.dispatchEvent(new env.window.Event('popstate'));
  env.window.navigation.dispatchEvent(new env.window.Event('navigatesuccess'));
  await env.settle();
  assert.equal(env.fullPasses(), 2);
  env.close();
});

test('changing the mode redraws the ads already on the page', async () => {
  const env = await setupWatched({ adBlockerEnabled: true }, post('ad', '<span>Ad</span>'));
  const ad = env.$('ad');
  const cats = () => ad.querySelectorAll('.tta-cat-box').length;
  const setMode = (removeCompletely, chillMode) =>
    env.send('UPDATE_SETTINGS', { removeCompletely, chillMode });

  await setMode(false, false);
  assert.equal(ad.style.display, '', 'the notice is visible');
  assert.equal(ad.getAttribute('data-tta-mode'), 'blocked');

  await setMode(false, true);
  assert.equal(cats(), 1);

  await setMode(false, false);
  assert.equal(ad.classList.contains('tta-chill'), false);
  assert.equal(cats(), 0);

  await setMode(false, true);
  await setMode(true, false);
  // .tta-chill sets display: block !important and would keep the ad visible.
  assert.equal(ad.classList.contains('tta-chill'), false);
  assert.equal(ad.style.display, 'none');
  env.window.navigation.dispatchEvent(new env.window.Event('navigatesuccess'));
  await env.settle();
  assert.equal(ad.style.display, 'none');
  assert.equal(env.local.blockedAdsCount, 1);
  env.close();
});

test('stats: switching off and on, a refresh or a new mode never count an ad again', async () => {
  const env = await setupWatched({ adBlockerEnabled: true }, post('ad', '<span>Ad</span>'));
  assert.equal(env.local.blockedAdsCount, 1);
  await env.send('TOGGLE_ENABLED', { enabled: false });
  await env.send('TOGGLE_ENABLED', { enabled: true });
  await env.send('FORCE_REFRESH');
  assert.equal(env.$('ad').style.display, 'none');
  await env.send('UPDATE_SETTINGS', { removeCompletely: false, chillMode: true });
  await env.send('FORCE_REFRESH');
  assert.equal(env.$('ad').getAttribute('data-tta-mode'), 'chill');
  const r = await env.send('GET_STATS');
  assert.equal(r.stats.blocked, 1);
  assert.equal(env.local.blockedAdsCount, 1);
  env.close();
});

const MODES = {
  removed: { removeAdsCompletely: true },
  blocked: { removeAdsCompletely: false },
  chill: { removeAdsCompletely: false, chillModeEnabled: true },
};

for (const [mode, settings] of Object.entries(MODES)) {
  test(`mode "${mode}": X's own nodes stay, switching off gives the post back`, async () => {
    const env = await setupWatched(
      { adBlockerEnabled: true, ...settings },
      post('ad', '<span>Ad</span>'),
    );
    const ad = env.$('ad');
    const own = [...ad.querySelectorAll('*')].filter(n => !n.closest('.tta-cat-box'));
    assert.equal(ad.getAttribute('data-tta-mode'), mode);
    await env.send('TOGGLE_ENABLED', { enabled: false });
    assert.deepEqual([...ad.querySelectorAll('*')], own);
    assert.equal(own.length, 3);
    assert.equal(ad.getAttribute('style') || '', '');
    assert.equal(ad.className, '');
    env.close();
  });

  test(`mode "${mode}": an element X reuses for an ordinary post is shown again`, async () => {
    const env = await setupWatched(
      { adBlockerEnabled: true, ...settings },
      post('row', '<span>Ad</span>'),
    );
    const row = env.$('row');
    row.querySelector('.header').textContent = '';
    await env.settle();
    assert.equal(row.className, '');
    assert.equal(row.style.display, '');
    assert.equal(row.querySelector('.tta-cat-box'), null);
    // ...and hidden and counted when the next ad lands in it.
    env.add('<span>Ad</span>', row.querySelector('.header'));
    await env.settle();
    assert.equal(row.getAttribute('data-tta-mode'), mode);
    assert.equal(env.local.blockedAdsCount, 2);
    env.close();
  });
}

test('a cell marked by an explicit ad marker is shown again when the marker goes', async () => {
  const cell = '<div data-testid="cellInnerDiv" id="cell"><i data-ad="true"></i><p></p></div>';
  const env = await setupWatched({ adBlockerEnabled: true }, cell);
  const el = env.$('cell');
  assert.equal(el.style.display, 'none');
  env.add('<b>text</b>', el.querySelector('p')); // a change next to the marker
  await env.settle();
  assert.equal(el.style.display, 'none');
  el.innerHTML = post('organic');
  await env.settle();
  assert.equal(el.style.display, '');
  env.close();
});

test('panel: put back when the page drops it, without a timer', async () => {
  const env = await setupWatched({ adBlockerEnabled: true, adBlockerPanelEnabled: true });
  env.$('tta-ad-panel').remove();
  env.add(post('a'));
  await env.settle();
  assert.ok(env.$('tta-ad-panel'));
  assert.equal(env.running.timers, 0);
  env.close();
});

test('unrelated messages are ignored', async () => {
  const env = await setup();
  assert.equal(await env.dispatch({ type: 'TTA_OTHER' }), undefined);
  assert.equal(await env.dispatch({ type: 'TTA_ADBLOCK', name: 'NOPE' }), undefined);
  env.close();
});
