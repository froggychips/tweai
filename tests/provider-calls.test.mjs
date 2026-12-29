// How background.js calls AI providers: what is retried, how long it waits, how the service
// worker stays alive, what counts as output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/background.mjs';

// The extension's clock runs 1000 times faster, so its real limits take milliseconds.
const wait = seconds => new Promise(r => setTimeout(r, seconds));
function load(respond, sync = { apiKey: 'k' }) {
  const bg = loadBackground({ sync, respond });
  bg.context.setTimeout = (fn, ms) => setTimeout(fn, ms / 1000);
  bg.context.setInterval = (fn, ms) => setInterval(fn, ms / 1000).unref();
  return bg;
}

const event = data => `data: ${JSON.stringify(data)}\n\n`;
const textEvent = content => event({ choices: [{ delta: { content } }] });
const answer = content => ({ json: { choices: [{ message: { content } }] } });

const testKey = { type: 'TTA_TEST_KEY', provider: 'openai' };
const explain = { type: 'TTA_EXPLAIN', payload: { text: 'hola' } };
const translate = { type: 'TTA_TRANSLATE_TWEET', payload: { text: 'hola', target: 'en' } };
const usageToday = bg => bg.local['usage:' + new Date().toLocaleDateString('sv-SE')].models;

test('a timeout is final: the provider may already be billing the request', async () => {
  // No response at all; headers without a body.
  for (const respond of [() => ({ pending: true }), () => ({ hang: true })]) {
    const bg = load(respond);
    const r = await bg.send(testKey);
    assert.match(r.error, /OpenAI: no response in 60 s/);
    assert.equal(bg.requests.length, 1);
    assert.equal(bg.requests[0].aborted, true);
  }
});

test('a network failure before the response is retried, a broken body is not', async () => {
  let n = 0;
  const offline = load(() => {
    if (++n < 3) throw new TypeError('Failed to fetch');
    return answer('ok');
  });
  assert.equal((await offline.send(testKey)).ok, true);
  assert.equal(offline.requests.length, 3);

  const broken = load(() => ({
    get json() {
      throw new SyntaxError('Unexpected end of JSON input');
    },
  }));
  assert.match((await broken.send(testKey)).error, /Unexpected end/);
  assert.equal(broken.requests.length, 1);
});

test('Explain streams: long reasoning and a long answer are not cut off', async () => {
  const bg = load(() => ({
    sse: (async function* () {
      // 200 s of reasoning events without text, then 160 s of text.
      for (let i = 0; i < 4; i++) {
        await wait(50);
        yield event({ choices: [{ delta: { reasoning: '…' } }] });
      }
      for (const word of 'one two three four five six seven eight'.split(' ')) {
        await wait(20);
        yield textEvent(word + ' ');
      }
    })(),
  }));
  const r = await bg.send(explain);
  assert.equal(r.text, 'one two three four five six seven eight', r.error);
  assert.equal(bg.requests[0].body.stream, true);
});

test('a silent stream: 120 s for the first text, 30 s after that', async () => {
  for (const [sse, error] of [
    [[], /OpenAI: no response in 120 s/],
    [[textEvent('Half an ')], /OpenAI: the answer stalled, nothing new in 30 s/],
  ]) {
    const bg = load(() => ({ sse, hang: true }));
    assert.match((await bg.send(explain)).error, error);
    assert.equal(bg.requests.length, 1);
  }
});

test('the answer is complete at [DONE], even if the server keeps the connection open', async () => {
  const bg = load(() => ({
    sse: [textEvent('all of it') + 'data: [DONE]\n\n' + textEvent(' and noise')],
    hang: true,
  }));
  const r = await bg.send(explain);
  assert.equal(r.text, 'all of it', r.error);
});

test('Explain works with a server that ignores stream: true', async () => {
  const bg = load(() => answer('whole'), {
    customBaseUrl: 'https://llm.example/v1',
    customModel: 'm',
    explainProvider: 'custom',
  });
  assert.equal((await bg.send(explain)).text, 'whole');
  assert.equal(bg.requests.length, 1);
});

test('the worker is kept alive while any request runs, and not after', async () => {
  let n = 0;
  const bg = load(
    () => ({
      sse: (async function* (seconds) {
        await wait(seconds);
        yield textEvent('x');
      })(++n === 1 ? 5 : 110),
    }),
    { apiKey: 'k', replyVariants: 2 },
  );
  let pings = 0;
  bg.context.chrome.runtime.getPlatformInfo = () => pings++;
  const { setInterval, clearInterval } = bg.context;
  const timers = { running: new Set(), most: 0 };
  bg.context.setInterval = (fn, ms) => {
    const id = setInterval(fn, ms);
    timers.running.add(id);
    timers.most = Math.max(timers.most, timers.running.size);
    return id;
  };
  bg.context.clearInterval = id => {
    timers.running.delete(id);
    clearInterval(id);
  };
  await bg.connect({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } }).ended;
  assert.ok(pings >= 3, `${pings} pings in 110 s`);
  assert.equal(timers.most, 1, 'one timer for both requests');
  assert.equal(timers.running.size, 0);
  const after = pings;
  await wait(60);
  assert.equal(pings, after);
});

test('Gemini: reasoning is left out of the answer and counted as output', async () => {
  const response = {
    candidates: [
      {
        content: { parts: [{ text: 'THOUGHT', thought: true }, { text: 'an' }, { text: 'swer' }] },
      },
    ],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 500 },
  };
  const bg = load(
    req => (/stream/.test(req.url) ? { sse: [event(response)] } : { json: response }),
    {
      geminiApiKey: 'g',
      translateAiProvider: 'gemini',
      explainProvider: 'gemini',
    },
  );
  assert.equal((await bg.send(translate)).text, 'answer');
  assert.equal((await bg.send(explain)).text, 'answer');
  assert.deepEqual(usageToday(bg), {
    'gemini:gemini-3.5-flash-lite': { input: 20, output: 1010, calls: 2 },
  });
});

// xAI doesn't include reasoning in completion_tokens. The numbers are from its docs:
// https://docs.x.ai/developers/rest-api-reference/inference/chat-completions
test('Grok: reasoning tokens and the reported cost are counted', async () => {
  const usage = {
    prompt_tokens: 32,
    completion_tokens: 9,
    total_tokens: 135,
    completion_tokens_details: { reasoning_tokens: 94 },
    cost_in_usd_ticks: 37756000,
  };
  const bg = load(
    req =>
      req.body.stream
        ? { sse: [textEvent('hi'), event({ choices: [], usage })] }
        : { json: { choices: [{ message: { content: 'hi' } }], usage } },
    { grokApiKey: 'x', translateAiProvider: 'grok', explainProvider: 'grok' },
  );
  await bg.send(translate);
  await bg.send(explain);
  assert.deepEqual(usageToday(bg), {
    'grok:grok-4.3': {
      input: 64,
      output: 206,
      calls: 2,
      exact: { input: 64, output: 206, usd: 0.0075512 },
    },
  });
});

test('Google Translate gets plain text and has a time limit', async () => {
  const sync = { translationProvider: 'google', googleApiKey: 'g', apiKey: 'k' };
  const google = load(
    () => ({ json: { data: { translations: [{ translatedText: `it's & ok` }] } } }),
    sync,
  );
  assert.equal((await google.send(translate)).text, `it's & ok`);
  assert.deepEqual(google.requests[0].body, { q: 'hola', target: 'en', format: 'text' });

  const stuck = load(req => (/google/.test(req.url) ? { pending: true } : answer('by AI')), sync);
  assert.equal((await stuck.send(translate)).text, 'by AI');
  assert.equal(stuck.requests.length, 2);
  // Less than the worker's 30 s: these requests run without the keep-alive.
  await assert.rejects(stuck.run("translateViaGoogle('hola', 'en', 'g')"), /no response in 15 s/);
});
