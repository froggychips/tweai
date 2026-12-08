// Live selector canary: real https://x.com/home with a throwaway account.
// Runs only when X_STORAGE_STATE_PATH points to a Playwright storageState JSON
// (nightly in .github/workflows/canary.yml, from the X_STORAGE_STATE secret).
// Fails when the level-1 (data-testid) hit rate drops below CANARY_MIN_L1.
// The report holds counts only — no tweet text, handles or URLs — because the
// workflow posts it to a public issue.
import fs from 'node:fs';
import { test, expect, AI_HOSTS, readSelectorHealth, liveWorker } from './extension.mjs';

const STATE = process.env.X_STORAGE_STATE_PATH;
const MIN_L1 = Number(process.env.CANARY_MIN_L1 || 0.75);
const REPORT = process.env.CANARY_REPORT || 'test-results/canary-report.md';

test.skip(!STATE, 'X_STORAGE_STATE_PATH not set — live canary disabled');

const ratio = (a, b) => (b ? Math.round((a / b) * 100) / 100 : 0);

test('x.com/home: level-1 selector hit rate stays above threshold', async ({
  context,
  sw,
  extensionId,
}) => {
  test.setTimeout(180_000);
  // Never call real AI providers from CI.
  for (const host of AI_HOSTS) await context.route(host, route => route.abort('blockedbyclient'));
  const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  await context.addCookies(state.cookies || []);
  await sw.evaluate(() =>
    chrome.storage.sync.set({ autoTranslateTweets: false, onboardingDone: true }),
  );

  const page = await context.newPage();
  // A non-2xx answer (bot check, expired session) must still produce a report.
  let navError = '';
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded' }).catch(e => {
    navError = String(e.message).split('\n')[0];
  });
  const loggedOut = await page
    .waitForSelector('article', { timeout: 45_000 })
    .then(() => false)
    .catch(() => /\/(login|i\/flow)/.test(new URL(page.url()).pathname));
  // Scroll a few screens so the probe sees a realistic mix of posts.
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 2500);
    await page.waitForTimeout(1500);
  }

  // The same probe Options → Diagnostics → Run health check executes in the X tab.
  await page.bringToFront();
  sw = await liveWorker(context, extensionId);
  const hc = await sw.evaluate(() => handlers.TTA_HEALTH_CHECK());
  const probe = hc.checks.find(c => c.name === 'X DOM selectors found')?.probe || null;
  const ring = await readSelectorHealth(sw, { until: h => Object.keys(h).length > 0 });

  const rates = probe
    ? {
        tweetText: ratio(probe.l1.tweetText, probe.articles),
        authorLink: ratio(probe.l1.authorLink, probe.articles),
      }
    : { tweetText: 0, authorLink: 0 };
  // Media-only posts have no tweetText, so the gate averages both finders.
  const l1Rate = Math.round(((rates.tweetText + rates.authorLink) / 2) * 100) / 100;
  const ok = !loggedOut && !!probe && probe.articles > 0 && l1Rate >= MIN_L1;

  const ringRows = Object.entries(ring)
    .map(([name, s]) => `| ${name} | ${s.l1 | 0} | ${s.l2 | 0} | ${s.l3 | 0} | ${s.miss | 0} |`)
    .join('\n');
  const report = [
    `**Selector canary ${ok ? 'passed' : 'FAILED'}** on x.com/home — ${new Date().toISOString()}`,
    '',
    loggedOut
      ? '> The storage state is no longer logged in: refresh the `X_STORAGE_STATE` secret.'
      : '',
    navError ? `> Navigation failed: \`${navError.replace(/https?:\/\/\S+/g, '<url>')}\`` : '',
    `- articles probed: ${probe?.articles ?? 0}`,
    `- level-1 hit rate: **${l1Rate}** (tweetText ${rates.tweetText}, authorLink ${rates.authorLink}); threshold ${MIN_L1}`,
    `- other data-testid counts: reply ${probe?.replyBtn ?? 0}, composer ${probe?.composer ?? 0}, dm ${probe?.dmInput ?? 0}`,
    '',
    'Extension ring buffer (`tta_selector_health`) after the run:',
    '',
    '| selector | l1 | l2 | l3 | miss |',
    '|---|---|---|---|---|',
    ringRows || '| (empty) | | | | |',
    '',
    'Fix: update the matching `find*` in `selectors.js` and the snapshots in `tests/fixtures/x/`.',
  ].join('\n');
  fs.mkdirSync(REPORT.replace(/[^/]+$/, '') || '.', { recursive: true });
  fs.writeFileSync(REPORT, report + '\n');
  console.log(report);

  expect(loggedOut, 'storage state is logged out').toBe(false);
  expect(probe?.articles ?? 0, 'no <article> found on x.com/home').toBeGreaterThan(0);
  expect(l1Rate, `level-1 hit rate ${l1Rate} < ${MIN_L1}`).toBeGreaterThanOrEqual(MIN_L1);
});
