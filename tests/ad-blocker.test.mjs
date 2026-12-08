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
  await env.tick(10);
  env.window.dispatchEvent(new env.window.Event('scroll'));
  await env.tick(350);

  const r = await env.dispatch({ type: 'TTA_ADBLOCK', name: 'GET_STATS' });
  assert.equal(r.stats.blocked, 6);
  assert.equal(env.local.blockedAdsCount, 6);
  assert.equal(env.$('ad2').getAttribute('data-tta-mode'), 'removed');
  env.close();
});

test('chill mode: the ad is replaced with a cat picture', async () => {
  const env = await setup({
    adBlockerEnabled: true,
    removeAdsCompletely: false,
    chillModeEnabled: true,
  });
  const ad = env.$('ad');
  assert.equal(ad.getAttribute('data-tta-mode'), 'chill');
  assert.ok(ad.classList.contains('tta-chill'));
  assert.equal(ad.textContent.includes('Buy now'), false, 'ad content is gone');
  const img = ad.querySelector('.tta-cat-box img');
  assert.match(img.src, /^https:\/\/i\.pinimg\.com\//);
  assert.equal(img.alt, 'Cute cat');
  assert.match(ad.querySelector('.tta-cat-overlay').textContent, /cute cat/);
  env.close();
});

test('placeholder mode: the ad is replaced with a text notice', async () => {
  const env = await setup({ adBlockerEnabled: true, removeAdsCompletely: false });
  const ad = env.$('ad');
  assert.equal(ad.getAttribute('data-tta-mode'), 'blocked');
  assert.equal(ad.children.length, 1);
  assert.equal(ad.textContent, 'THIS AD HAS BEEN BLOCKED');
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

test('unrelated messages are ignored', async () => {
  const env = await setup();
  assert.equal(await env.dispatch({ type: 'TTA_OTHER' }), undefined);
  assert.equal(await env.dispatch({ type: 'TTA_ADBLOCK', name: 'NOPE' }), undefined);
  env.close();
});
