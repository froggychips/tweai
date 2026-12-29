import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/background.mjs';

const today = () => 'usage:' + new Date().toLocaleDateString('sv-SE');
const plain = v => JSON.parse(JSON.stringify(v));
const reply = { type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } };

// OpenAI-style SSE body: one event per delta, then a usage-only event, then [DONE].
const openAiSse = (deltas, usage = { prompt_tokens: 5, completion_tokens: 7 }) => [
  ...deltas.map(d => `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`),
  `data: ${JSON.stringify({ choices: [], usage })}\n\n`,
  'data: [DONE]\n\n',
];

function sseEvents(bg, chunks) {
  const out = [];
  bg.run('(onData => { globalThis.__p = createSseParser(onData); })')(d => out.push(d));
  for (const c of chunks) bg.run('__p').push(c);
  bg.run('__p').flush();
  return out;
}

test('SSE parser: events split at arbitrary chunk boundaries', () => {
  const bg = loadBackground();
  const whole = 'data: {"a":1}\n\ndata: {"b":2}\n\n';
  const expected = ['{"a":1}', '{"b":2}'];
  // Every possible split point of the stream gives the same events.
  for (let i = 0; i <= whole.length; i++) {
    assert.deepEqual(sseEvents(bg, [whole.slice(0, i), whole.slice(i)]), expected, 'split at ' + i);
  }
  // One character per chunk.
  assert.deepEqual(sseEvents(bg, whole.split('')), expected);
});

test('SSE parser: CRLF split between \\r and \\n, comments, multi-line data, missing final blank line', () => {
  const bg = loadBackground();
  assert.deepEqual(sseEvents(bg, ['data: x\r', '\n\r', '\ndata: y\r\n\r\n']), ['x', 'y']);
  assert.deepEqual(
    sseEvents(bg, [': keep-alive\n\n', 'event: msg\ndata: line1\ndata: line2\n\n']),
    ['line1\nline2'],
  );
  assert.deepEqual(sseEvents(bg, ['data:nospace\n\n', 'data: tail']), ['nospace', 'tail']);
  assert.deepEqual(sseEvents(bg, ['data: a\r\rdata: b\r\r']), ['a', 'b'], 'bare CR line endings');
});

test('readSse: multi-byte UTF-8 split across network chunks', async () => {
  const bg = loadBackground();
  const bytes = new TextEncoder().encode('data: привет 👋\n\n');
  const body = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3));
      c.close();
    },
  });
  const out = [];
  await bg.context.readSse(body, d => out.push(d));
  assert.deepEqual(out, ['привет 👋']);
});

test('OpenAI-compatible parseStreamEvent: delta, usage, [DONE], error', () => {
  const bg = loadBackground();
  const parse = bg.run('PROVIDERS.openai.parseStreamEvent');
  assert.deepEqual(plain(parse('{"choices":[{"delta":{"content":"He"}}]}')), { delta: 'He' });
  assert.deepEqual(plain(parse('{"choices":[{"delta":{"role":"assistant"}}]}')), { delta: '' });
  assert.deepEqual(
    plain(parse('{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4}}')),
    {
      delta: '',
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    },
  );
  assert.deepEqual(plain(parse('[DONE]')), { done: true });
  assert.throws(
    () => parse('{"error":{"message":"overloaded"}}'),
    /OpenAI stream error: overloaded/,
  );
});

test('Gemini parseStreamEvent: joins text parts, skips thoughts, keeps usageMetadata', () => {
  const bg = loadBackground();
  const parse = bg.run('PROVIDERS.gemini.parseStreamEvent');
  const ev = parse(
    JSON.stringify({
      candidates: [
        { content: { parts: [{ text: 'hmm', thought: true }, { text: 'Hel' }, { text: 'lo' }] } },
      ],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
    }),
  );
  assert.deepEqual(plain(ev), {
    delta: 'Hello',
    usage: { promptTokenCount: 4, candidatesTokenCount: 2 },
  });
});

test('port: OpenAI reply streams deltas, request has stream + include_usage, usage counted', async () => {
  const bg = loadBackground({
    sync: { grokApiKey: 'g', replyProvider: 'grok' },
    respond: () => ({ sse: openAiSse(['Hel', 'lo', ' there']) }),
  });
  const received = plain(await bg.connect(reply, { tab: { url: 'https://x.com/home' } }).ended);
  assert.deepEqual(received, [
    { type: 'start', variants: 1 },
    { type: 'delta', index: 0, text: 'Hel' },
    { type: 'delta', index: 0, text: 'lo' },
    { type: 'delta', index: 0, text: ' there' },
    { type: 'done', index: 0, text: 'Hello there' },
    { type: 'end' },
  ]);
  const { body, url } = bg.requests[0];
  assert.equal(url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal(body.temperature, 0.7);
  assert.deepEqual(bg.local[today()].models, {
    'grok:grok-4.3': { input: 5, output: 7, calls: 1 },
  });
});

test('port: Gemini reply uses streamGenerateContent?alt=sse and counts usageMetadata', async () => {
  const ev = (text, usage) =>
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], ...(usage ? { usageMetadata: usage } : {}) })}\r\n\r\n`;
  const bg = loadBackground({
    sync: { geminiApiKey: 'AIza', replyProvider: 'gemini' },
    respond: () => ({
      sse: [ev('Bon'), ev('jour', { promptTokenCount: 9, candidatesTokenCount: 3 })],
    }),
  });
  const received = plain(await bg.connect(reply).ended);
  assert.deepEqual(
    received.find(m => m.type === 'done'),
    { type: 'done', index: 0, text: 'Bonjour' },
  );
  assert.equal(
    bg.requests[0].url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse',
  );
  assert.equal(bg.requests[0].headers['x-goog-api-key'], 'AIza');
  assert.deepEqual(bg.local[today()].models, {
    'gemini:gemini-3.5-flash-lite': { input: 9, output: 3, calls: 1 },
  });
});

test('port: senders from other sites are rejected before any AI call', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' } });
  const c = bg.connect(reply, { tab: { url: 'https://evil.example/' } });
  assert.deepEqual(plain(await c.ended), [{ type: 'error', error: 'sender_not_allowed' }]);
  assert.equal(c.port.closedByBackground, true);
  assert.equal(bg.requests.length, 0);
});

test('port: daily budget is enforced for streaming', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k', dailyTokenBudget: 100 },
    local: { [today()]: { input: 90, output: 20, calls: 3 } },
  });
  const received = plain(await bg.connect(reply).ended);
  const err = received.find(m => m.type === 'error');
  assert.equal(err.index, 0);
  assert.match(err.error, /budget exceeded/);
  assert.equal(received.at(-1).type, 'end');
  assert.equal(bg.requests.length, 0);
});

test('port: replyVariants = 3 → 3 parallel calls, each streamed and counted', async () => {
  let n = 0;
  const bg = loadBackground({
    sync: { apiKey: 'k', replyVariants: 3 },
    respond: () => ({ sse: openAiSse(['draft ' + ++n]) }),
  });
  const received = plain(await bg.connect(reply).ended);
  assert.deepEqual(received[0], { type: 'start', variants: 3 });
  assert.equal(bg.requests.length, 3);
  const done = received.filter(m => m.type === 'done').sort((a, b) => a.index - b.index);
  assert.deepEqual(
    done.map(m => m.index),
    [0, 1, 2],
  );
  assert.deepEqual(done.map(m => m.text).sort(), ['draft 1', 'draft 2', 'draft 3']);
  assert.equal(bg.local[today()].calls, 3);
  // Out-of-range settings are clamped.
  const big = loadBackground({
    sync: { apiKey: 'k', replyVariants: 9 },
    respond: () => ({ sse: openAiSse(['x']) }),
  });
  assert.deepEqual(plain((await big.connect(reply).ended)[0]), { type: 'start', variants: 3 });
});

test('port: disconnect (Stop) aborts the provider request', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k' },
    respond: () => ({ sse: openAiSse(['partial']).slice(0, 1), hang: true }),
  });
  const c = bg.connect(reply);
  for (let i = 0; i < 50 && !c.received.some(m => m.type === 'delta'); i++)
    await new Promise(r => setTimeout(r, 5));
  assert.ok(
    c.received.some(m => m.type === 'delta'),
    'got the first delta',
  );
  c.disconnect();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(bg.requests[0].aborted, true);
  assert.ok(!c.received.some(m => m.type === 'done'));
});

test('port: provider without a stream hook falls back to one chunk', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k' },
    respond: () => ({ json: { choices: [{ message: { content: 'whole' } }] } }),
  });
  bg.run('delete PROVIDERS.openai.parseStreamEvent');
  const received = plain(await bg.connect(reply).ended);
  assert.deepEqual(received, [
    { type: 'start', variants: 1 },
    { type: 'delta', index: 0, text: 'whole' },
    { type: 'done', index: 0, text: 'whole' },
    { type: 'end' },
  ]);
  assert.ok(!('stream' in bg.requests[0].body));
});

test('port: HTTP 400 on the streaming request falls back to the non-streaming path (temperature retry)', async () => {
  const bg = loadBackground({
    sync: { grokApiKey: 'g', replyProvider: 'grok' },
    respond: req =>
      'temperature' in req.body
        ? { status: 400, text: 'Unsupported parameter: temperature' }
        : { json: { choices: [{ message: { content: 'fine' } }] } },
  });
  const received = plain(await bg.connect(reply).ended);
  assert.deepEqual(
    received.find(m => m.type === 'done'),
    { type: 'done', index: 0, text: 'fine' },
  );
  assert.equal(bg.requests[0].body.stream, true);
  assert.ok(!('temperature' in bg.requests.at(-1).body));
});

// Anthropic Messages API SSE: named events, input usage in message_start,
// cumulative output usage in message_delta.
const claudeSse = (deltas, { input = 11, output = 4 } = {}) => {
  const ev = (type, body) => `event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;
  return [
    ev('message_start', { message: { usage: { input_tokens: input, output_tokens: 1 } } }),
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
    ev('ping', {}),
    ...deltas.map(d =>
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: d } }),
    ),
    ev('content_block_stop', { index: 0 }),
    ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: output } }),
    ev('message_stop', {}),
  ];
};

test('Claude parseStreamEvent: text deltas, skips thinking, usage split, error', () => {
  const bg = loadBackground();
  const parse = bg.run('PROVIDERS.anthropic.parseStreamEvent');
  assert.deepEqual(
    plain(
      parse(
        JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } }),
      ),
    ),
    { delta: 'Hi' },
  );
  assert.equal(
    parse(
      JSON.stringify({
        type: 'content_block_delta',
        delta: { type: 'thinking_delta', thinking: 'hmm' },
      }),
    ),
    null,
  );
  assert.deepEqual(
    plain(
      parse(
        JSON.stringify({
          type: 'message_start',
          message: { usage: { input_tokens: 3, output_tokens: 1 } },
        }),
      ),
    ),
    { usage: { input_tokens: 3 } },
  );
  assert.deepEqual(plain(parse(JSON.stringify({ type: 'message_stop' }))), { done: true });
  assert.equal(parse(JSON.stringify({ type: 'ping' })), null);
  assert.throws(
    () =>
      parse(
        JSON.stringify({
          type: 'error',
          error: { type: 'overloaded_error', message: 'Overloaded' },
        }),
      ),
    /Claude stream error: Overloaded/,
  );
});

test('port: Claude reply streams, request has stream:true and no temperature, usage merged', async () => {
  const bg = loadBackground({
    local: { anthropicApiKey: 'sk-ant', syncSecrets: false },
    sync: { replyProvider: 'anthropic' },
    respond: () => ({ sse: claudeSse(['Hel', 'lo']) }),
  });
  const received = plain(await bg.connect(reply).ended);
  assert.deepEqual(
    received.filter(m => m.type === 'delta').map(m => m.text),
    ['Hel', 'lo'],
  );
  assert.deepEqual(
    received.find(m => m.type === 'done'),
    { type: 'done', index: 0, text: 'Hello' },
  );
  const { url, headers, body } = bg.requests[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(headers['x-api-key'], 'sk-ant');
  assert.equal(body.stream, true);
  assert.equal('temperature' in body, false);
  assert.deepEqual(bg.local[today()].models, {
    'anthropic:claude-haiku-5-5': { input: 11, output: 4, calls: 1 },
  });
});

test('port: Stop also aborts the one-shot fallback (provider without a stream hook)', async () => {
  const bg = loadBackground({ sync: { apiKey: 'k' }, respond: () => ({ pending: true }) });
  bg.run('delete PROVIDERS.openai.parseStreamEvent');
  const c = bg.connect(reply);
  for (let i = 0; i < 50 && !bg.requests.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(bg.requests.length, 1, 'fallback request started');
  c.disconnect();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(bg.requests[0].aborted, true);
  assert.ok(!c.received.some(m => m.type === 'done'));
});
