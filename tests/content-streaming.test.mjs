import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadContentScript, tweet } from './helpers/dom.mjs';

const draftOf = env => env.document.querySelector('[data-tta-section="suggested-reply"]');

test('AI Reply streams deltas into the draft progressively, Stop button only while streaming', async () => {
  let port;
  const env = loadContentScript(`<main>${tweet()}</main>`, {
    onStream: (msg, p) => {
      port = p;
      p.post({ type: 'start', variants: 1 });
    },
  });
  await env.tick(20);
  const stop = env.document.querySelector('[data-tta-act="stop"]');
  assert.equal(stop.hidden, true);
  env.document.querySelector('[data-tta-act="reply"]').click();
  await env.tick(20);
  assert.equal(port.posted[0].type, 'TTA_GENERATE_REPLY');
  assert.equal(port.posted[0].payload.tweetPayload.text, 'Hello world');
  assert.equal(stop.hidden, false);
  assert.equal(draftOf(env).textContent, 'Generating…');
  port.post({ type: 'delta', index: 0, text: '<b>Hi' });
  assert.equal(draftOf(env).textContent, '<b>Hi', 'text, not HTML');
  assert.equal(draftOf(env).querySelector('b'), null);
  port.post({ type: 'delta', index: 0, text: ' there' });
  assert.equal(draftOf(env).textContent, '<b>Hi there');
  port.post({ type: 'done', index: 0, text: '<b>Hi there' });
  port.post({ type: 'end' });
  assert.equal(stop.hidden, true);
  assert.equal(port.disconnected, true);
  assert.equal(env.document.querySelector('[data-tta-act="reply"]').disabled, false);
});

test('Stop closes the port and keeps the partial draft', async () => {
  let port;
  const env = loadContentScript(`<main>${tweet()}</main>`, {
    onStream: (msg, p) => {
      port = p;
      p.post({ type: 'start', variants: 1 });
      p.post({ type: 'delta', index: 0, text: 'Half a' });
    },
  });
  await env.tick(20);
  env.document.querySelector('[data-tta-act="reply"]').click();
  await env.tick(20);
  env.document.querySelector('[data-tta-act="stop"]').click();
  assert.equal(port.disconnected, true);
  assert.equal(draftOf(env).textContent, 'Half a');
  assert.equal(env.document.querySelector('[data-tta-act="stop"]').hidden, true);
});

test('N variants → N cards streamed independently; clicking one fills the draft used by Tweet', async () => {
  const env = loadContentScript(`<main>${tweet()}</main>`, {
    onMessage: m =>
      m.type === 'TTA_DETECT_LANGUAGE'
        ? { ok: true, iso: 'de' }
        : m.type === 'TTA_TRANSLATE_TWEET'
          ? { ok: true, text: m.payload.text }
          : undefined,
    onStream: (msg, p) => {
      p.post({ type: 'start', variants: 3 });
      p.post({ type: 'delta', index: 1, text: 'Second ' });
      p.post({ type: 'delta', index: 0, text: 'First' });
      p.post({ type: 'delta', index: 1, text: 'draft' });
      p.post({ type: 'error', index: 2, error: 'Error: Daily token budget exceeded' });
      p.post({ type: 'done', index: 0, text: 'First' });
      p.post({ type: 'done', index: 1, text: 'Second draft' });
      p.post({ type: 'end' });
    },
  });
  await env.tick(20);
  env.document.querySelector('[data-tta-act="reply"]').click();
  await env.tick(20);
  const cards = [...env.document.querySelectorAll('.tta-variant')];
  assert.deepEqual(
    cards.map(c => c.textContent),
    ['First', 'Second draft', 'Reply failed: Daily token budget exceeded'],
  );
  assert.equal(cards[2].disabled, true);
  assert.equal(draftOf(env).textContent, '', 'nothing selected yet → empty draft');
  cards[1].click();
  assert.equal(draftOf(env).textContent, 'Second draft');
  assert.ok(cards[1].classList.contains('selected'));
  cards[0].click();
  assert.equal(draftOf(env).textContent, 'First');
  assert.ok(!cards[1].classList.contains('selected'));
  cards[2].click();
  assert.equal(draftOf(env).textContent, 'First', 'failed card is not selectable');

  // The Tweet button picks up the selected draft (translated to the tweet language first).
  env.document.querySelector('.tta-copy-reply').click();
  await env.tick(20);
  assert.ok(
    env.messages.some(
      m =>
        m.type === 'TTA_TRANSLATE_TWEET' && m.payload.text === 'First' && m.payload.target === 'de',
    ),
  );
});

test('✍️ custom prompt streams into the prompt box as a single variant', async () => {
  let port;
  const env = loadContentScript(`<main>${tweet()}</main>`, {
    onStream: (msg, p) => {
      port = p;
      p.post({ type: 'start', variants: 1 });
      p.post({ type: 'delta', index: 0, text: 'Sure, ' });
      p.post({ type: 'delta', index: 0, text: 'why not' });
      p.post({ type: 'done', index: 0, text: 'Sure, why not' });
      p.post({ type: 'end' });
    },
  });
  await env.tick(20);
  const input = env.document.querySelector('.tta-compose-input');
  input.value = 'agree politely';
  input.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: 'Enter' }));
  await env.tick(20);
  assert.equal(port.posted[0].variants, 1);
  assert.match(port.posted[0].payload.context, /USER_PROMPT:\nagree politely/);
  assert.equal(input.value, 'Sure, why not');
});

test('port closed without end (service worker restart) → error shown, controls reset', async () => {
  let port;
  const env = loadContentScript(`<main>${tweet()}</main>`, {
    onStream: (msg, p) => {
      port = p;
    },
  });
  await env.tick(20);
  env.document.querySelector('[data-tta-act="reply"]').click();
  await env.tick(20);
  port.drop();
  assert.equal(draftOf(env).textContent, 'Reply failed: Connection to the extension was lost');
  assert.equal(env.document.querySelector('[data-tta-act="stop"]').hidden, true);
});
