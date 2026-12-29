// Token usage by model, its price, and the spending panel on the options page.
import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/background.mjs';
import { loadScripts } from './helpers/dom.mjs';

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const HTML = read('options.html');
const RU = JSON.parse(read('_locales/ru/messages.json'));

const dayKey = daysAgo => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return 'usage:' + d.toLocaleDateString('sv-SE');
};
const MILLION = 1e6;
const explain = { type: 'TTA_EXPLAIN', payload: { text: 'hola' } };
const withUsage = usage => ({ json: { choices: [{ message: { content: 'ok' } }], usage } });
const round = n => Math.round(n * 1e6) / 1e6;

// A day before the breakdown by model, a model with a known price and one without.
const history = () => ({
  [dayKey(0)]: {
    input: MILLION,
    output: MILLION,
    calls: 2,
    models: { 'openai:gpt-6-luna': { input: MILLION, output: MILLION, calls: 2 } },
  },
  [dayKey(6)]: { input: 600, output: 400, calls: 1 },
  [dayKey(29)]: {
    input: MILLION,
    output: 0,
    calls: 1,
    models: { 'custom:my/model:free': { input: MILLION, output: 0, calls: 1 } },
  },
  [dayKey(30)]: { input: 7, output: 7, calls: 7 },
});

test('spending for today, 7 and 30 days; old records and unknown prices are shown as such', async () => {
  const bg = loadBackground({ local: history() });
  const r = await bg.send({ type: 'TTA_GET_USAGE' });
  const totals = r.periods.map(p => [
    p.days,
    p.calls,
    p.input + p.output,
    round(p.usd),
    p.unpriced,
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(totals)), [
    [1, 2, 2 * MILLION, 0.6, 0],
    [7, 3, 2 * MILLION + 1000, 0.6, 1000],
    [30, 4, 3 * MILLION + 1000, 0.6, MILLION + 1000],
  ]);
  assert.deepEqual(
    [...r.models.map(m => m.key)],
    ['openai:gpt-6-luna', 'custom:my/model:free', ''],
  );
});

test("the user's own price replaces the list price and fills in a missing one", async () => {
  const modelPrices = { 'openai:gpt-6-luna': [1, 2], 'custom:my/model:free': [0.5, 0] };
  const bg = loadBackground({ sync: { modelPrices }, local: history() });
  const { periods } = await bg.send({ type: 'TTA_GET_USAGE' });
  assert.deepEqual([...periods.map(p => round(p.usd))], [3, 3, 3.5]);
  assert.equal(periods[2].unpriced, 1000);
});

test('calls add to the day and to their model, also to a record of an older version', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k', replyVariants: 3 },
    local: { [dayKey(0)]: { input: 100, output: 50, calls: 1 } },
    respond: () => withUsage({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }),
  });
  await bg.connect({ type: 'TTA_GENERATE_REPLY', payload: { text: 'hi' } }).ended;
  await bg.send({ type: 'TTA_TEST_KEY', provider: 'openai' });
  assert.deepEqual(bg.local[dayKey(0)], {
    input: 140,
    output: 66,
    calls: 5,
    models: {
      'openai:gpt-6.2-sol': { input: 30, output: 12, calls: 3 },
      'openai:gpt-6-luna': { input: 10, output: 4, calls: 1 },
    },
  });
  const { models } = await bg.send({ type: 'TTA_GET_USAGE' });
  assert.equal(models.find(m => m.key === '').unpriced, 150);
});

test('Custom: the cost reported by OpenRouter, zero for a local server, unknown otherwise', async () => {
  const spent = async (customBaseUrl, usage) => {
    const bg = loadBackground({
      sync: { customBaseUrl, customModel: 'm', explainProvider: 'custom' },
      respond: () => withUsage({ prompt_tokens: 10, completion_tokens: 5, ...usage }),
    });
    await bg.send(explain);
    await bg.send(explain);
    const [{ usd, unpriced }] = (await bg.send({ type: 'TTA_GET_USAGE' })).periods;
    return [round(usd), unpriced];
  };
  assert.deepEqual(await spent('https://openrouter.ai/api/v1', { cost: 0.0042 }), [0.0084, 0]);
  assert.deepEqual(await spent('http://localhost:11434/v1'), [0, 0]);
  assert.deepEqual(await spent('http://127.0.0.1:1234/v1'), [0, 0]);
  assert.deepEqual(await spent('https://localhost.example/v1'), [0, 30]);
});

test('a cost reported for some calls only: the others are estimated or shown as unpriced', async () => {
  const spent = async modelPrices => {
    const costs = [0.5, undefined, 0.25, undefined];
    const bg = loadBackground({
      sync: {
        customBaseUrl: 'https://openrouter.ai/api/v1',
        customModel: 'm',
        explainProvider: 'custom',
        modelPrices,
      },
      respond: () =>
        withUsage({ prompt_tokens: MILLION, completion_tokens: 0, cost: costs.shift() }),
    });
    for (let i = 0; i < 4; i++) await bg.send(explain);
    const { periods, models } = await bg.send({ type: 'TTA_GET_USAGE' });
    return [round(periods[0].usd), periods[0].unpriced, models[0].exact];
  };
  assert.deepEqual(await spent({}), [0.75, 2 * MILLION, false]);
  assert.deepEqual(await spent({ 'custom:m': [1, 1] }), [2.75, 0, false]);
});

test('every default model and every model listed in the settings has a price', () => {
  const bg = loadBackground();
  const prices = bg.run('MODEL_PRICES');
  const keys = Object.entries(bg.run('DEFAULT_MODELS')).map(
    ([k, model]) => `${k.replace(/(Translate|Explain|Reply)$/, '')}:${model}`,
  );
  for (const [, id, options] of HTML.matchAll(/<select id="(\w+)Model"[^>]*>(.*?)<\/select>/gs)) {
    const provider = /^(translate|explain|reply)$/.test(id) ? 'openai' : id;
    for (const [, model] of options.matchAll(/<option\s+value="([^"]+)"/g))
      keys.push(`${provider}:${model}`);
  }
  assert.ok(keys.length > 20, `${keys.length} models found`);
  assert.deepEqual([...new Set(keys)].sort(), Object.keys(prices).sort());
});

test('Reset counter unblocks the daily limit but keeps the spending', async () => {
  const bg = loadBackground({
    sync: { apiKey: 'k', dailyTokenBudget: 1000 },
    local: history(),
    respond: () => withUsage({ prompt_tokens: 10, completion_tokens: 5 }),
  });
  assert.match((await bg.send(explain)).error, /budget exceeded/);
  await bg.send({ type: 'TTA_RESET_USAGE' });
  assert.equal((await bg.send(explain)).ok, true);
  const r = await bg.send({ type: 'TTA_GET_USAGE' });
  assert.deepEqual({ ...r.usage }, { input: 10, output: 5, calls: 1 });
  assert.equal(r.periods[0].calls, 3);
  assert.equal(r.periods[0].input, MILLION + 10);
});

test('records older than 90 days are deleted on the first call of a day', async () => {
  const old = { input: 1, output: 1, calls: 1 };
  const bg = loadBackground({
    sync: { apiKey: 'k' },
    local: { [dayKey(400)]: old, [dayKey(91)]: old, [dayKey(90)]: old, usageTips: 1, apiKey: 'k' },
  });
  await bg.send(explain);
  const left = Object.keys(bg.local).filter(k => /^usage/.test(k));
  assert.deepEqual(left.sort(), [dayKey(90), dayKey(0), 'usageTips']);
});

async function openPanel(opts) {
  const bg = loadBackground(opts);
  const env = loadScripts(['options.js'], {
    html: HTML,
    url: 'chrome-extension://self/options.html',
    onMessage: msg => bg.send(msg, { id: 'self', url: 'chrome-extension://self/options.html' }),
    getMessage: (key, subs) =>
      (RU[key]?.message || '').replace(
        /\$(\w+)\$/g,
        (_, name) => subs[RU[key].placeholders[name.toLowerCase()].content.slice(1) - 1],
      ),
  });
  await env.tick(30);
  const $ = id => env.document.getElementById(id);
  const cells = id => [...$(id).rows].map(row => [...row.cells].map(c => c.textContent.trim()));
  return { ...env, $, cells, sync: bg.sync };
}

test('spending panel: localized totals and models', async () => {
  const env = await openPanel({ sync: { dailyTokenBudget: 50000 }, local: history() });
  const n = x => x.toLocaleString();
  const usd = x => x.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  assert.equal(
    env.$('usagePanel').textContent,
    `В счёт сегодняшнего лимита: ${n(2 * MILLION)} из ${n(50000)} токенов.`,
  );
  assert.equal(env.$('usageReset').hidden, false);
  assert.deepEqual(env.cells('usagePeriods'), [
    ['Сегодня', '2', n(2 * MILLION), usd(0.6)],
    ['7 дней', '3', n(2 * MILLION + 1000), `${usd(0.6)} + ${n(1000)} токенов по неизвестной цене`],
    [
      '30 дней',
      '4',
      n(3 * MILLION + 1000),
      `${usd(0.6)} + ${n(MILLION + 1000)} токенов по неизвестной цене`,
    ],
  ]);
  assert.deepEqual(env.cells('usageModels'), [
    ['gpt-6-luna', '2', `${n(MILLION)} / ${n(MILLION)}`, usd(0.6), ''],
    [`${RU.tab_custom.message}: my/model:free`, '1', `${n(MILLION)} / 0`, 'цена неизвестна', ''],
    ['Старые данные без разбивки по моделям', '1', '600 / 400', 'цена неизвестна', '—'],
  ]);
  assert.match(env.$('usageNote').textContent, /^Оценка: .*2026/);
  env.close();
});

test('spending panel: own prices are saved, applied and removed', async () => {
  const env = await openPanel({
    sync: { onboardingDone: true, modelPrices: { 'openai:other': [3, 4] } },
    local: history(),
  });
  const fields = () => [...env.$('usageModels').querySelectorAll('input')];
  const save = async () => {
    env.$('save').click();
    await env.tick(30);
  };
  assert.deepEqual(
    fields().map(el => [el.value, el.placeholder]),
    [
      ['', '0.1'],
      ['', '0.5'],
      ['', '?'],
      ['', '?'],
    ],
  );
  fields()[0].value = '2'; // the output price stays at the list price
  fields()[2].value = '1.5';
  await save();
  assert.deepEqual(env.sync.modelPrices, {
    'openai:other': [3, 4],
    'openai:gpt-6-luna': [2, 0.5],
    'custom:my/model:free': [1.5, 0],
  });
  const cost = env.cells('usageModels').map(row => row[3]);
  assert.match(cost[0], /2[.,]50/);
  assert.match(cost[1], /1[.,]50/);

  for (const el of fields()) el.value = '';
  await save();
  assert.deepEqual(env.sync.modelPrices, { 'openai:other': [3, 4] });
  env.close();
});
