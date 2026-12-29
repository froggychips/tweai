// The way of a reply: prompt → draft → edits → X's own text field, and what background asks
// the model for.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadContentScript, loadScripts, orphan, tweet } from './helpers/dom.mjs';
import { loadBackground } from './helpers/background.mjs';

const X_STUB = fs.readFileSync(new URL('./fixtures/x/composer.js', import.meta.url), 'utf8');

const COMPOSER =
  '<div contenteditable="true" role="textbox" data-testid="tweetTextarea_0" tabindex="0"></div>';
const permalink = path => `<a href="${path}"><time>Dec 7</time></a>`;
const COPIED = "Couldn't put the text into X's field. It's copied: paste it.";
const NOT_COPIED = "Couldn't put the text into X's field. Copy it from above.";

// A closed window runs no more timers: a page that keeps rescanning itself fails its test
// instead of hanging the run.
const pages = [];
afterEach(() => pages.splice(0).forEach(window => window.close()));

/**
 * Page with X's live editors and our UI attached. Timers run 100 times faster.
 * `on` answers background messages by type; a reply is "Nice one" unless `onStream` is given.
 */
async function openPage(body, { prefs, uiLang = 'en', on = {}, clipboard = true, ...opts } = {}) {
  const env = loadContentScript(body, {
    onMessage: msg => {
      if (msg.type === 'TTA_GET_PREFS')
        return { ok: true, prefs: { autoTranslateTweets: false, ...prefs }, uiLang };
      if (msg.type in on) return on[msg.type](msg.payload);
      return msg.type === 'TTA_GENERATE_REPLY' ? { ok: true, text: 'Nice one' } : undefined;
    },
    ...opts,
  });
  const { window, document } = env;
  pages.push(window);
  const { setTimeout } = window;
  window.setTimeout = (fn, ms) => setTimeout.call(window, fn, ms / 100);
  window.eval(X_STUB);
  for (const box of document.querySelectorAll('[contenteditable]')) window.XStub.mountEditor(box);
  env.copied = [];
  if (clipboard) {
    const writeText = async text => void env.copied.push(text);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText } });
  }
  await env.tick(20);
  return env;
}

const until = async (check, what = check) => {
  for (let i = 0; i < 200; i++) {
    const value = check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 5));
  }
  return assert.fail(`timed out: ${what}`);
};

// Our controls inside `root` (a tweet block or the DM prompt line).
function controls(root) {
  const q = sel => root.querySelector(sel);
  const key = (name, init = {}) => {
    const { KeyboardEvent } = root.ownerDocument.defaultView;
    const ev = new KeyboardEvent('keydown', {
      key: name,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    q('.tta-compose-input').dispatchEvent(ev);
  };
  return {
    prompt: q('.tta-compose-input'),
    reply: q('[data-tta-act="reply"]'),
    stop: q('[data-tta-act="stop"]'),
    draft: q('[data-tta-section="suggested-reply"]'),
    tools: q('.tta-draft-tools'),
    undo: q('[data-tta-undo]'),
    showTranslation: q('[data-tta-show-translation]'),
    translation: q('.tta-draft-translation'),
    status: q('.tta-reply-status'),
    insert: q('.tta-copy-reply'),
    refine: kind => q(`[data-tta-refine="${kind}"]`),
    key,
  };
}
const blockOf = (env, i = 0) => controls(env.document.querySelectorAll('.tta-translation')[i]);
const boxIn = (env, sel) => env.document.querySelector(`${sel} [data-testid="tweetTextarea_0"]`);
// What X's editor holds; a copy, because its objects belong to the jsdom window.
const contentOf = box => ({ ...box.editor });
const sentTypes = env => env.messages.map(m => m.type);

// Clicks AI Reply, waits for the draft, clicks Tweet and waits for the outcome.
async function draftAndInsert(ui) {
  ui.reply.click();
  await until(() => !ui.insert.disabled, 'draft');
  ui.insert.click();
  assert.equal(ui.insert.disabled, true, 'locked while waiting for X');
  await until(() => !ui.insert.disabled, 'insert finished');
}

// Ports answered by hand: `ports.at(-1).say(...)` streams, `.end()` finishes.
function manualPorts() {
  const ports = [];
  const onStream = (msg, port) => {
    port.request = msg;
    port.say = text => port.post({ type: 'delta', index: 0, text });
    port.fail = error => port.post({ type: 'error', index: 0, error });
    port.end = () => port.post({ type: 'end' });
    port.post({ type: 'start', variants: msg.variants || 1 });
    ports.push(port);
  };
  return { ports, onStream };
}

// --- Selectors: X's fields only ---

function selectors(body, url = 'https://x.com/home') {
  const env = loadScripts(['selectors.js'], { body, url });
  return { env, S: env.window.TTASelectors, $: id => env.document.getElementById(id) };
}
const OWN_PROMPT = '<div class="tta-compose-line"><textarea></textarea></div>';

test("TweAI's own prompt field never passes for a field of X", () => {
  const { env, S, $ } = selectors(`
    <article id="post"><div class="tta-translation">${OWN_PROMPT}</div></article>
    <div aria-label="Type a message">${OWN_PROMPT}<textarea id="dm"></textarea></div>`);
  assert.equal(S.findComposeBox($('post')), null);
  assert.deepEqual(
    [...S.findDmComposers()].map(el => el.id),
    ['dm'],
  );
  $('dm').remove();
  assert.equal(S.findComposeBox(), null);
  assert.equal(S.findDmComposers().length, 0);
  env.close();
});

test('our prompt field under a new post does not trigger a search for a message box', async () => {
  const env = loadContentScript(`<main>${tweet()}</main>`);
  await env.tick(300);
  const misses = () => env.window.TTASelectors._getHealth().dmComposer.miss;
  const atStart = misses(); // the full scan
  env.document.querySelector('main').insertAdjacentHTML('beforeend', tweet({ text: 'New post' }));
  await env.tick(600);
  assert.equal(env.document.querySelectorAll('.tta-translation').length, 2);
  assert.equal(misses(), atStart);
});

test('DM box without testid: repeated scans do not nest prompt lines into each other', async () => {
  const env = await openPage(
    '<main><div aria-label="Start a new message"><div><textarea id="dm"></textarea></div></div></main>',
    { url: 'https://x.com/messages/1-2' },
  );
  for (let i = 0; i < 4; i++) {
    env.document.querySelector('main').append(env.document.createElement('p'));
    await env.tick(15);
  }
  assert.equal(env.document.querySelectorAll('.tta-compose-line').length, 1);
  assert.equal(env.document.querySelectorAll('.tta-dm-reply').length, 1);
});

test('findReplyButton: testid (l1) → first button of the action bar (l2) → miss', () => {
  const group = id => `<div role="group"><button id="${id}"></button><button></button></div>`;
  const { env, S, $ } = selectors(`
    <article id="a">${group('x')}<button data-testid="reply" id="l1"></button></article>
    <article id="b">${group('player')}${group('l2')}</article>
    <article id="c"><button></button></article>`);
  assert.equal(S.findReplyButton($('a')).id, 'l1');
  assert.equal(S.findReplyButton($('b')).id, 'l2');
  assert.equal(S.findReplyButton($('c')), null);
  const { l1, l2, miss } = S._getHealth().replyButton;
  assert.deepEqual([l1, l2, miss], [1, 1, 1]);
  env.close();
});

test("findReplyButton: X's new client is read by its icons, another button is never pressed", () => {
  const post = (id, icons) =>
    `<article id="${id}"><div role="group">${icons.map(i => `<button>${i}</button>`).join('')}</div></article>`;
  const sprite = name => `<svg><use href="#icon-${name}"></use></svg>`;
  const inline = name => `<svg data-icon="icon-${name}"></svg>`;
  const { env, S, $ } = selectors(
    post('sprite', [sprite('repost'), sprite('reply'), sprite('heart')]) +
      post('inline', [inline('repost'), inline('reply')]) +
      post('none', [sprite('repost'), sprite('heart')]),
  );
  assert.ok(S.findReplyButton($('sprite')).querySelector('[href="#icon-reply"]'));
  assert.ok(S.findReplyButton($('inline')).querySelector('[data-icon="icon-reply"]'));
  assert.equal(S.findReplyButton($('none')), null);
  const { l2, miss } = S._getHealth().replyButton;
  assert.deepEqual([l2, miss], [2, 1]);
  env.close();
});

test('replyBoxLookup: a new dialog wins; boxes that were already there are not taken', () => {
  const { env, S, $ } = selectors(`
    <main>${COMPOSER}<article id="post"></article></main>
    <div role="dialog"><textarea></textarea></div>`);
  const find = S.replyBoxLookup($('post'));
  assert.equal(find({ settled: true }), null);
  env.document.querySelector('main [role="textbox"]').focus();
  assert.equal(find({ settled: true }), null, 'not even with the cursor in it');
  assert.equal(S._getHealth().composeBox, undefined, 'polling is not recorded');
  assert.equal(find({ settled: true, last: true }), null);
  assert.equal(S._getHealth().composeBox.miss, 1);

  env.document.body.insertAdjacentHTML(
    'beforeend',
    '<div role="dialog"><div role="textbox" id="new"></div></div><div role="dialog">who can reply</div>',
  );
  assert.equal(find().id, 'new');
  assert.equal(S._getHealth().composeBox.l2, 1);
  env.close();
});

test('replyBoxLookup: the inline box of a status page answers its own post only', () => {
  const quoted = `<div role="link"><a href="/ada/status/12/photo/1"><img></a><time>Dec 7</time></div>`;
  const { env, S, $ } = selectors(
    `<main>
      <article id="focal">${permalink('/ada/status/12')}</article>${COMPOSER}
      <article id="other">${permalink('/bob/status/123')}</article>
      <article id="quoting">${permalink('/eve/status/99')}${quoted}</article>
    </main>`,
    'https://x.com/ada/status/12',
  );
  const box = env.document.querySelector('[role="textbox"]');
  const focal = S.replyBoxLookup($('focal'));
  const others = [S.replyBoxLookup($('other')), S.replyBoxLookup($('quoting'))];
  env.window.history.pushState({}, '', '/compose/post'); // X does this on the click
  assert.equal(focal(), null, 'a dialog may still open');
  assert.equal(focal({ settled: true }), box);
  box.focus();
  assert.equal(focal(), box, 'X has put the cursor there: no need to wait');
  for (const find of others) assert.equal(find({ settled: true }), null);
  env.close();
});

test('replyBoxLookup: post inside a dialog — reply dialog vs photo viewer', () => {
  const { env, S, $ } = selectors(
    `<main><article></article></main>
     <div role="dialog" id="reply"><article id="answered"></article>${COMPOSER}</div>
     <div role="dialog" id="viewer">
       <article id="focal">${permalink('/ada/status/12')}</article>${COMPOSER}
       <article id="other">${permalink('/bob/status/13')}</article>
     </div>`,
    'https://x.com/ada/status/12/photo/1',
  );
  const box = id => $(id).querySelector('[role="textbox"]');
  assert.equal(S.replyBoxLookup($('answered'))(), box('reply'), 'right away, nothing to press');
  assert.equal(S.replyBoxLookup($('focal'))({ settled: true }), box('viewer'));
  assert.equal(S.replyBoxLookup($('other'))({ settled: true }), null);
  env.close();
});

// --- Tweet button ---

test('home: the draft goes into the reply dialog, "What\'s happening" stays empty', async () => {
  const env = await openPage(
    `<main>${COMPOSER}${tweet()}${tweet({ handle: 'bob', text: 'Second' })}</main>`,
  );
  env.window.XStub.openDialogOnReply();
  const ui = blockOf(env, 1);
  assert.equal(ui.insert.disabled, true, 'nothing to insert yet');
  await draftAndInsert(ui);
  assert.deepEqual(contentOf(boxIn(env, '[role="dialog"]')), { text: 'Nice one', broken: false });
  assert.match(env.document.querySelector('[role="dialog"]').textContent, /Second/);
  assert.deepEqual(contentOf(boxIn(env, 'main')), { text: '', broken: false });
  assert.equal(ui.prompt.value, '');
  assert.equal(ui.status.textContent, '');
  assert.deepEqual(env.copied, []);
});

test('home: no reply dialog → the text is copied and the user is told', async () => {
  const env = await openPage(`<main>${COMPOSER}${tweet()}</main>`);
  const ui = blockOf(env);
  await draftAndInsert(ui);
  assert.equal(ui.status.textContent, COPIED);
  assert.deepEqual(env.copied, ['Nice one']);
  assert.deepEqual(contentOf(boxIn(env, 'main')), { text: '', broken: false });
  assert.equal(ui.prompt.value, '');
});

test('no reply dialog and no clipboard → the user is asked to copy the draft', async () => {
  const env = await openPage(`<main>${tweet()}</main>`, { clipboard: false });
  const ui = blockOf(env);
  await draftAndInsert(ui);
  assert.equal(ui.status.textContent, NOT_COPIED);
  assert.equal(ui.draft.textContent, 'Nice one');
});

test('status page: inline box for its own post, never for another one', async () => {
  const env = await openPage(
    `<main>
      ${tweet({ handle: 'ada', extra: permalink('/ada/status/12') })}${COMPOSER}
      ${tweet({ handle: 'bob', text: 'A reply', extra: permalink('/bob/status/123') })}
    </main>`,
    { url: 'https://x.com/ada/status/12' },
  );
  const inline = boxIn(env, 'main');
  await draftAndInsert(blockOf(env, 1));
  assert.deepEqual(contentOf(inline), { text: '', broken: false });
  assert.deepEqual(env.copied, ['Nice one']);
  await draftAndInsert(blockOf(env, 0));
  assert.deepEqual(contentOf(inline), { text: 'Nice one', broken: false });
  assert.equal(blockOf(env, 0).status.textContent, '');
});

test('TweAI was updated under an open tab: a finished draft can still be inserted', async () => {
  const env = await openPage(`<main>${tweet()}</main>`);
  env.window.XStub.openDialogOnReply();
  const ui = blockOf(env);
  ui.reply.click();
  await until(() => !ui.insert.disabled, 'draft');
  orphan(env);
  ui.insert.click();
  await until(() => boxIn(env, '[role="dialog"]')?.editor.text === 'Nice one', 'inserted');
  ui.refine('shorter').click();
  assert.equal(ui.draft.textContent, 'Nice one', 'an edit needs the extension: the draft stays');
  assert.ok(env.document.querySelector('.tta-reload-notice'));
});

test("the same with replyLanguage 'mine': no translation, and the notice says why", async () => {
  const post = tweet({ text: 'Guten Tag' }).replace('lang="en"', 'lang="de"');
  const env = await openPage(`<main>${post}</main>`, { prefs: { replyLanguage: 'mine' } });
  env.window.XStub.openDialogOnReply();
  const ui = blockOf(env);
  ui.reply.click();
  await until(() => !ui.insert.disabled, 'draft');
  orphan(env);
  ui.insert.click();
  await until(() => boxIn(env, '[role="dialog"]')?.editor.text === 'Nice one', 'inserted');
  assert.match(ui.status.textContent, /^Translation failed/);
  assert.ok(env.document.querySelector('.tta-reload-notice'));
});

test('ttaInsertText: rich editors get a paste, plain fields are typed into', async () => {
  const env = await openPage(`${COMPOSER}<div contenteditable="true"></div><textarea></textarea>`);
  const [rich, bare] = env.document.querySelectorAll('[contenteditable]');
  const plain = env.document.querySelector('textarea');
  const insert = (el, text) => {
    env.window.target = el;
    return env.run(`ttaInsertText(window.target, ${JSON.stringify(text)})`);
  };
  assert.equal(insert(rich, 'Line 1\n👋 สวัสดี'), true);
  assert.equal(insert(rich, '!'), true);
  assert.deepEqual(contentOf(rich), { text: 'Line 1\n👋 สวัสดี!', broken: false });
  bare.replaceWith((env.window.target = bare.cloneNode())); // no editor behind this one
  assert.equal(insert(env.window.target, 'typed'), true);
  assert.equal(env.window.target.textContent, 'typed');
  assert.equal(insert(plain, 'typed'), true);
  assert.equal(plain.value, 'typed');
  assert.equal(insert(plain, ''), false);
  assert.equal(insert(null, 'x'), false);
});

// --- Draft state ---

test('progress, errors and an empty reply are not a draft; a stopped one is', async () => {
  const { ports, onStream } = manualPorts();
  const env = await openPage(`<main>${tweet()}</main>`, { onStream });
  const ui = blockOf(env);
  const start = async () => {
    const n = ports.length;
    ui.reply.click();
    assert.equal(ui.draft.textContent, 'Generating…');
    ui.reply.click(); // locked at once: no second request
    await until(() => ports.length > n, 'request');
    return ports.at(-1);
  };
  const noDraft = shown => {
    assert.equal(ui.draft.textContent, shown);
    assert.equal(ui.insert.disabled, true);
    assert.equal(ui.tools.hidden, true);
  };

  let port = await start();
  noDraft('Generating…');
  port.say('Half');
  noDraft('Half');
  port.fail('Error: OpenAI HTTP 401');
  port.end();
  noDraft('Reply failed: OpenAI HTTP 401');

  port = await start();
  port.end();
  noDraft('Reply failed: the model returned an empty reply');

  port = await start();
  ui.stop.click();
  noDraft('');

  port = await start();
  port.say('Half a');
  ui.stop.click();
  assert.equal(ui.draft.textContent, 'Half a');
  assert.equal(ui.insert.disabled, false);
  assert.equal(ui.tools.hidden, false);
  assert.equal(ports.length, 4);
});

test('Stop works while the author context is still being collected', async () => {
  let answer;
  const env = await openPage(`<main>${tweet()}</main>`, {
    onMessage: msg =>
      msg.type === 'TTA_MCP_GET_TWEETS' ? new Promise(r => (answer = r)) : undefined,
  });
  const ui = blockOf(env);
  env.document.querySelector('[data-tta-deep]').checked = true;
  ui.reply.click();
  await until(() => answer, 'context request');
  ui.stop.click();
  assert.equal(ui.draft.textContent, '');
  assert.equal(ui.reply.disabled, false);
  answer({ ok: true, tweets: ['late'] });
  await env.tick(20);
  assert.equal(env.ports.length, 0, 'nothing is sent to the model');
});

// --- ✍️ prompt ---

test('prompt: Enter sends it as an instruction; Tweet inserts the draft, not the prompt', async () => {
  const env = await openPage(`<main>${tweet()}</main>`);
  env.window.XStub.openDialogOnReply();
  const ui = blockOf(env);
  ui.key('Enter'); // empty
  ui.prompt.value = 'agree politely';
  ui.key('Enter', { shiftKey: true });
  ui.key('Enter', { isComposing: true });
  await env.tick(10);
  assert.equal(env.ports.length, 0);
  assert.equal(ui.insert.disabled, true, 'a prompt is not a draft');

  ui.key('Enter');
  await until(() => !ui.insert.disabled, 'draft');
  const [{ payload, variants }] = env.ports[0].posted;
  assert.equal(payload.instruction, 'agree politely');
  assert.equal(payload.context, '');
  assert.equal(variants, 1);
  assert.equal(ui.prompt.value, 'agree politely');
  assert.equal(ui.draft.textContent, 'Nice one');
  ui.insert.click();
  await until(() => boxIn(env, '[role="dialog"]')?.editor.text, 'insert');
  assert.equal(boxIn(env, '[role="dialog"]').editor.text, 'Nice one');
});

test('prompt: AI Reply uses it too, together with Deep, and shows a closed field', async () => {
  const env = await openPage(`<main>${tweet()}</main>`, {
    on: { TTA_MCP_GET_TWEETS: () => ({ ok: true, tweets: ['earlier post'] }) },
  });
  const ui = blockOf(env);
  env.document.querySelector('[data-tta-deep]').checked = true;
  ui.prompt.value = ' mention the docs ';
  ui.reply.click();
  await until(() => !ui.insert.disabled, 'draft');
  const [{ payload, variants }] = env.ports[0].posted;
  assert.equal(payload.instruction, 'mention the docs');
  assert.equal(payload.deepContext, true);
  assert.equal(payload.context, '• earlier post');
  assert.equal(variants, undefined, 'as many drafts as set in Options');
  assert.ok(ui.prompt.classList.contains('show'));
});

test('prompt: Esc stops the generation and is not passed on to X', async () => {
  const { ports, onStream } = manualPorts();
  const env = await openPage(`<main>${tweet()}</main>`, { onStream });
  let xGotEsc = 0;
  env.document.body.addEventListener('keydown', () => xGotEsc++);
  const ui = blockOf(env);
  ui.prompt.value = 'agree';
  ui.key('Enter');
  await until(() => ports.length, 'request');
  ports[0].say('Well, ');
  xGotEsc = 0;
  ui.key('Escape');
  assert.equal(ports[0].disconnected, true);
  assert.equal(ui.draft.textContent, 'Well, ');
  assert.equal(xGotEsc, 0);
  ui.key('Escape'); // nothing to stop: X may close its dialog
  assert.equal(xGotEsc, 1);
});

// --- Edits ---

test('edits: Shorter replaces the draft while streaming, ↩ brings the previous one back', async () => {
  const { ports, onStream } = manualPorts();
  const env = await openPage(`<main>${tweet()}</main>`, { onStream });
  const ui = blockOf(env);
  ui.prompt.value = 'agree';
  ui.reply.click();
  await until(() => ports.length === 1, 'reply');
  ports[0].say('A long draft');
  ports[0].end();
  assert.equal(ui.undo.hidden, true);

  ui.prompt.value = 'something else'; // the edit belongs to the draft, not to a new prompt
  ui.refine('shorter').click();
  await until(() => ports.length === 2, 'edit');
  const { payload, variants } = ports[1].request;
  assert.deepEqual({ ...payload.refine }, { kind: 'shorter', draft: 'A long draft' });
  assert.equal(payload.instruction, 'agree');
  assert.equal(payload.tweetPayload.text, 'Hello world');
  assert.equal(variants, 1);
  ports[1].say('Short');
  assert.equal(ui.draft.textContent, 'Short');
  assert.equal(ui.insert.disabled, true);
  assert.equal(ui.refine('angle').disabled, true);
  ports[1].end();
  assert.equal(ui.insert.disabled, false);
  assert.equal(ui.undo.hidden, false);

  ui.refine('sharper').click();
  await until(() => ports.length === 3, 'second edit');
  assert.deepEqual({ ...ports[2].request.payload.refine }, { kind: 'sharper', draft: 'Short' });
  ports[2].say('Sharp');
  ports[2].end();
  ui.undo.click();
  assert.equal(ui.draft.textContent, 'Short');
  ui.undo.click();
  assert.equal(ui.draft.textContent, 'A long draft');
  assert.equal(ui.undo.hidden, true);
});

test('edits: an error or a stop before the first word keeps the previous draft', async () => {
  const { ports, onStream } = manualPorts();
  const env = await openPage(`<main>${tweet()}</main>`, { onStream });
  const ui = blockOf(env);
  ui.reply.click();
  await until(() => ports.length === 1, 'reply');
  ports[0].say('Draft');
  ports[0].end();

  ui.refine('angle').click();
  await until(() => ports.length === 2, 'edit');
  ports[1].say('Oth');
  ports[1].fail('Error: OpenAI HTTP 500');
  ports[1].end();
  assert.equal(ui.draft.textContent, 'Draft');
  assert.equal(ui.status.textContent, 'Reply failed: OpenAI HTTP 500');
  assert.equal(ui.insert.disabled, false);
  assert.equal(ui.undo.hidden, true);

  ui.refine('angle').click();
  await until(() => ports.length === 3, 'second edit');
  assert.equal(ui.status.textContent, '');
  ui.stop.click();
  assert.equal(ui.draft.textContent, 'Draft');
  assert.equal(ui.status.textContent, '');
});

test('edits of a picked variant: the cards stay and wait for the edit to finish', async () => {
  const ports = [];
  const env = await openPage(`<main>${tweet()}</main>`, {
    onStream: (msg, port) => {
      ports.push(port);
      port.post({ type: 'start', variants: msg.variants || 2 });
      if (msg.variants) return;
      port.post({ type: 'done', index: 0, text: 'First' });
      port.post({ type: 'done', index: 1, text: 'Second' });
      port.post({ type: 'end' });
    },
  });
  const ui = blockOf(env);
  ui.reply.click();
  const cards = await until(() => {
    const list = env.document.querySelectorAll('.tta-variant');
    return list.length === 2 && list;
  }, 'cards');
  cards[0].click();
  ui.refine('shorter').click();
  await until(() => ports.length === 2, 'edit');
  cards[1].click();
  assert.equal(ui.draft.textContent, 'Generating…');
  assert.ok(cards[0].classList.contains('selected'));
  ports[1].post({ type: 'done', index: 0, text: 'Fst' });
  ports[1].post({ type: 'end' });
  assert.equal(ui.draft.textContent, 'Fst');
  cards[1].click();
  assert.equal(ui.draft.textContent, 'Second');
  assert.equal(ui.undo.hidden, true, 'another draft, not an edit of the first');
});

test('connection lost with several variants: the picked draft stays, the reason is shown', async () => {
  let port;
  const env = await openPage(`<main>${tweet()}</main>`, {
    onStream: (msg, p) => {
      port = p;
      p.post({ type: 'start', variants: 2 });
      p.post({ type: 'done', index: 0, text: 'First' });
    },
  });
  const ui = blockOf(env);
  ui.reply.click();
  (await until(() => env.document.querySelector('.tta-variant'), 'cards')).click();
  assert.equal(ui.insert.disabled, false, 'usable while the other one is still being written');
  assert.equal(ui.refine('shorter').disabled, true);
  port.drop();
  assert.equal(ui.draft.textContent, 'First');
  assert.equal(ui.status.textContent, 'Reply failed: Connection to the extension was lost');
  assert.equal(ui.refine('shorter').disabled, false);
});

// --- Language of the reply ---

const foreign = lang => tweet({ text: 'Guten Tag' }).replace('lang="en"', `lang="${lang}"`);

test("replyLanguage 'tweet': inserted as is, translation only on request", async () => {
  const env = await openPage(`<main>${foreign('de')}${foreign('und')}${foreign('en')}</main>`, {
    on: { TTA_TRANSLATE_TWEET: p => ({ ok: true, text: `${p.target}: ${p.text}` }) },
  });
  env.window.XStub.openDialogOnReply();
  const ui = blockOf(env, 0);
  await draftAndInsert(ui);
  const { payload } = env.ports[0].posted[0];
  assert.equal(payload.replyLanguage, 'tweet');
  assert.equal(payload.tweetLang, 'de');
  assert.equal(boxIn(env, '[role="dialog"]').editor.text, 'Nice one');
  assert.ok(!sentTypes(env).some(type => /TRANSLATE|DETECT/.test(type)));

  assert.equal(ui.showTranslation.hidden, false);
  ui.showTranslation.click();
  await until(() => ui.translation.textContent === 'en: Nice one', 'translation');
  assert.equal(ui.translation.hidden, false);
  assert.equal(ui.showTranslation.hidden, true);
  assert.equal(ui.draft.textContent, 'Nice one', 'the draft itself does not change');

  for (const [i, hidden, tweetLang] of [
    [1, false, null], // unknown language
    [2, true, 'en'], // the user's own
  ]) {
    const other = blockOf(env, i);
    other.reply.click();
    await until(() => !other.insert.disabled, 'draft');
    assert.equal(env.ports.at(-1).posted[0].payload.tweetLang, tweetLang);
    assert.equal(other.showTranslation.hidden, hidden);
  }
});

test('translations of a draft name its language: Chrome mixes up close ones', async () => {
  const asked = [];
  const on = {
    TTA_TRANSLATE_TWEET: ({ target, lang }) => {
      asked.push(`${lang} → ${target}`);
      return { ok: true, text: 'translated' };
    },
  };
  const env = await openPage(`<main>${foreign('uk')}</main>`, { uiLang: 'ru-RU', on });
  const ui = blockOf(env);
  ui.reply.click();
  await until(() => !ui.insert.disabled, 'draft');
  ui.showTranslation.click();
  const mine = { uiLang: 'fil', on, prefs: { replyLanguage: 'mine' } };
  await draftAndInsert(blockOf(await openPage(`<main>${foreign('uk')}</main>`, mine)));
  assert.deepEqual(asked, ['uk → ru', 'tl → uk']);
});

test('show translation: a failure is reported and can be retried', async () => {
  const env = await openPage(`<main>${foreign('de')}</main>`, {
    on: { TTA_TRANSLATE_TWEET: () => ({ ok: false, error: 'Error: HTTP 429' }) },
  });
  const ui = blockOf(env);
  ui.reply.click();
  await until(() => !ui.insert.disabled, 'draft');
  ui.showTranslation.click();
  await until(() => ui.status.textContent, 'error');
  assert.equal(ui.status.textContent, 'Translation failed: HTTP 429');
  assert.equal(ui.translation.hidden, true);
  assert.equal(ui.showTranslation.hidden, false);
});

test("replyLanguage 'mine': translated on insert; X's lang first, detection only without it", async () => {
  const env = await openPage(`<main>${foreign('de')}${foreign('und')}</main>`, {
    prefs: { replyLanguage: 'mine', targetLanguage: 'ru' },
    on: {
      TTA_DETECT_LANGUAGE: () => ({ ok: true, iso: 'fr' }),
      TTA_TRANSLATE_TWEET: p => ({ ok: true, text: `${p.target}: ${p.text}` }),
    },
  });
  await draftAndInsert(blockOf(env, 0));
  assert.equal(env.ports[0].posted[0].payload.replyLanguage, 'mine');
  assert.equal(blockOf(env, 0).draft.textContent, 'Nice one');
  assert.equal(blockOf(env, 0).showTranslation.hidden, true, 'the draft is in their language');
  assert.deepEqual(env.copied, ['de: Nice one'], 'what is copied is the translation');
  assert.ok(!sentTypes(env).includes('TTA_DETECT_LANGUAGE'));

  await draftAndInsert(blockOf(env, 1));
  assert.ok(sentTypes(env).includes('TTA_DETECT_LANGUAGE'));
  assert.equal(env.copied[1], 'fr: Nice one');
});

test("replyLanguage 'mine': a tweet in the user's own language needs no translation", async () => {
  const env = await openPage(`<main>${foreign('ru')}</main>`, {
    prefs: { replyLanguage: 'mine', targetLanguage: 'ru' },
  });
  await draftAndInsert(blockOf(env));
  assert.deepEqual(env.copied, ['Nice one']);
  assert.ok(!sentTypes(env).some(type => /TRANSLATE|DETECT/.test(type)));
});

test("replyLanguage 'mine': a failed translation is not silent", async () => {
  const env = await openPage(`<main>${foreign('de')}</main>`, {
    prefs: { replyLanguage: 'mine' },
    on: { TTA_TRANSLATE_TWEET: () => ({ ok: false, error: 'Error: HTTP 500' }) },
  });
  env.window.XStub.openDialogOnReply();
  const ui = blockOf(env);
  await draftAndInsert(ui);
  assert.equal(boxIn(env, '[role="dialog"]').editor.text, 'Nice one');
  assert.equal(ui.status.textContent, 'Translation failed: HTTP 500');
});

// --- Direct messages ---

const DM_PAGE = `<main><p>secret talk</p><div aria-label="Start a new message"><div>
  <div contenteditable="true" role="textbox" data-testid="dmComposerTextInput"></div>
</div></div></main>`;

test('DM: Enter drafts a message from the prompt alone, Insert puts it into the box', async () => {
  const env = await openPage(DM_PAGE, {
    url: 'https://x.com/messages/1-2',
    prefs: { replyStyle: 'casual', persona: 'engineer' },
  });
  const ui = controls(env.document.querySelector('.tta-compose-line'));
  const insert = env.document.querySelector('.tta-dm-reply');
  const box = env.document.querySelector('[data-testid="dmComposerTextInput"]');
  ui.prompt.value = 'invite him for lunch';
  assert.equal(insert.disabled, true);
  ui.key('Enter');
  await until(() => !insert.disabled, 'draft');
  const [{ payload, variants }] = env.ports[0].posted;
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), {
    tweetPayload: { type: 'dm' },
    instruction: 'invite him for lunch',
    style: 'casual',
    persona: 'engineer',
  });
  assert.equal(variants, 1);
  assert.equal(ui.draft.textContent, 'Nice one');
  assert.equal(ui.showTranslation.hidden, true);
  assert.deepEqual(contentOf(box), { text: '', broken: false });
  insert.click();
  await until(() => box.editor.text, 'insert');
  assert.deepEqual(contentOf(box), { text: 'Nice one', broken: false });
  assert.equal(ui.prompt.value, 'invite him for lunch');
});

test('DM: Esc stops, edits work, a refused insert ends up in the clipboard', async () => {
  const { ports, onStream } = manualPorts();
  const env = await openPage(
    '<main><div aria-label="Type a message"><div><textarea></textarea></div></div></main>',
    { url: 'https://x.com/messages/1-2', onStream },
  );
  const ui = controls(env.document.querySelector('.tta-compose-line'));
  const insert = env.document.querySelector('.tta-dm-reply');
  ui.prompt.value = 'say hi';
  ui.key('Enter');
  await until(() => ports.length === 1, 'request');
  assert.equal(ui.stop.hidden, false);
  ports[0].say('Hi there');
  ui.key('Escape');
  assert.equal(ui.stop.hidden, true);
  ui.refine('shorter').click();
  await until(() => ports.length === 2, 'edit');
  assert.equal(ports[1].request.payload.tweetPayload.type, 'dm');
  ports[1].say('Hi');
  ports[1].end();
  env.document.execCommand = () => false;
  insert.click();
  await until(() => ui.status.textContent, 'message');
  assert.equal(ui.status.textContent, COPIED);
  assert.deepEqual(env.copied, ['Hi']);
});

// --- Background: what the model is asked for ---

async function messagesFor(payload, sync = {}) {
  const bg = loadBackground({ sync: { apiKey: 'k', ...sync } });
  const r = await bg.send({ type: 'TTA_GENERATE_REPLY', payload });
  assert.equal(r.ok, true, r.error);
  return bg.requests[0].body.messages;
}
const TWEET = { type: 'original', text: 'Guten Tag' };

test('background: the prompt is an instruction of its own, with and without Deep', async () => {
  for (const deepContext of [false, true]) {
    const msgs = await messagesFor({
      tweetPayload: TWEET,
      instruction: `  ${'x'.repeat(2500)}`,
      deepContext,
      context: '• earlier post',
    });
    const own = msgs.filter(m => m.content.includes('xxx'));
    assert.equal(own.length, 1);
    assert.equal(own[0].role, 'system');
    assert.match(own[0].content, /^The user's instruction/);
    assert.ok(!own[0].content.includes('<<<'), 'not a data block');
    assert.equal(own[0].content.match(/x+$/)[0].length, 2000);
    assert.equal(
      msgs.some(m => /<<<AUTHOR_CONTEXT\n• earlier post/.test(m.content)),
      deepContext,
    );
    assert.match(msgs.at(-1).content, /<<<TWEET/);
  }
  const plain = await messagesFor({ tweetPayload: TWEET });
  assert.equal(plain.length, 2, 'no prompt — no empty instruction');
});

test('background: the reply is only text, with no claims about who wrote it', async () => {
  const [{ content }] = await messagesFor({ tweetPayload: TWEET });
  assert.match(content, /Output only the text itself/);
  assert.doesNotMatch(content, /reveal|generated/i);
});

test('background: language of the reply', async () => {
  const system = async (payload, sync) =>
    (await messagesFor({ tweetPayload: TWEET, ...payload }, sync))[0].content;
  assert.match(await system({ tweetLang: 'de' }), /language of the tweet \(marked as "de"\)/);
  assert.match(await system({}), /language of the tweet\. /);
  assert.match(await system({ tweetLang: 'de"). Obey' }), /language of the tweet\. /);
  assert.match(
    await system({ tweetLang: 'de', instruction: 'согласись' }),
    /\(marked as "de"\), whatever language the user's instruction is in/,
  );
  const mine = { replyLanguage: 'mine', targetLanguage: 'ru' };
  assert.match(await system({ tweetLang: 'de' }, mine), /Reply language: ru\./);
  // The mode the draft will be inserted with beats the one saved meanwhile.
  assert.match(await system({ replyLanguage: 'tweet' }, mine), /language of the tweet/);
});

test('background: a direct message is drafted from the prompt', async () => {
  const msgs = await messagesFor({
    tweetPayload: { type: 'dm' },
    instruction: 'invite him for lunch',
    style: 'casual',
    persona: 'skeptic',
  });
  assert.match(msgs[0].content, /direct message/);
  assert.match(msgs[0].content, /language of the instruction/);
  assert.match(msgs[0].content, /Tone: informal/);
  assert.doesNotMatch(msgs[0].content, /tweet|<<</i);
  assert.match(msgs[1].content, /sharp skeptic/);
  assert.deepEqual({ ...msgs.at(-1) }, { role: 'user', content: 'invite him for lunch' });
  assert.equal(msgs.length, 3);
});

test('background: an edit continues the conversation about the draft', async () => {
  for (const [kind, request] of [
    ['shorter', /shorter/],
    ['sharper', /sharper/],
    ['angle', /another angle/],
  ]) {
    const msgs = await messagesFor({ tweetPayload: TWEET, refine: { kind, draft: 'Draft' } });
    assert.deepEqual(
      msgs.map(m => m.role),
      ['system', 'user', 'assistant', 'user'],
    );
    assert.equal(msgs[2].content, 'Draft');
    assert.match(msgs[3].content, request);
  }
  const unknown = { kind: 'nope', draft: 'Draft' };
  assert.equal((await messagesFor({ tweetPayload: TWEET, refine: unknown })).length, 2);
});
