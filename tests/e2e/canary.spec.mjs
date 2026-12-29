// Selector canary on saved X snapshots (tests/fixtures/x). Loads the real unpacked
// extension, serves the snapshots for https://x.com/*, stubs AI providers and blocks
// everything else — no network, no keys.
//
// Three DOM variants guard the fallback chain in selectors.js:
//   testid    — X as it is today: every finder must resolve at level 1;
//   no-testid — all data-testid attributes stripped (X renamed them): level 2;
//   bare      — data-testid and lang stripped: tweet text falls to level 3.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  test,
  expect,
  seedSettings,
  stubProviders,
  readSelectorHealth,
  probeSelectors,
  levelOf,
} from './extension.mjs';

const FIXTURES = fileURLToPath(new URL('../fixtures/x/', import.meta.url));

const PAGES = {
  home: {
    url: 'https://x.com/home',
    file: 'home.html',
    articles: 3,
    selectors: ['tweetText', 'authorLink', 'accountSwitcher', 'profileLink', 'composeBox'],
  },
  status: {
    url: 'https://x.com/ada_ships/status/1865000000000000012',
    file: 'status.html',
    articles: 4,
    selectors: ['tweetText', 'authorLink', 'accountSwitcher', 'profileLink', 'composeBox'],
  },
  profile: {
    url: 'https://x.com/grace_dev',
    file: 'profile.html',
    articles: 2,
    selectors: ['tweetText', 'authorLink', 'accountSwitcher', 'profileLink'],
  },
  dm: {
    url: 'https://x.com/messages/1111-2222',
    file: 'messages.html',
    articles: 0,
    selectors: ['dmComposer', 'accountSwitcher', 'profileLink'],
  },
};

const VARIANTS = {
  testid: { transform: html => html, expected: () => 'l1' },
  'no-testid': {
    transform: html => html.replace(/\sdata-testid="[^"]*"/g, ''),
    expected: () => 'l2',
  },
  bare: {
    transform: html => html.replace(/\sdata-testid="[^"]*"/g, '').replace(/\slang="[^"]*"/g, ''),
    expected: name => (name === 'tweetText' ? 'l3' : 'l2'),
  },
};

async function openFixture({ context, sw }, pageName, variant) {
  const spec = PAGES[pageName];
  const html = VARIANTS[variant].transform(fs.readFileSync(FIXTURES + spec.file, 'utf8'));
  // Later routes win: block everything, then allow AI stubs and the x.com snapshot.
  await context.route(/^https?:\/\//, route => route.abort('blockedbyclient'));
  const aiCalls = await stubProviders(context);
  await context.route(/^https:\/\/(x|twitter)\.com\//, route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().resourceType() === 'document' && pathname === new URL(spec.url).pathname) {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await seedSettings(sw, {
    apiKey: 'sk-e2e-fake-key',
    translateAiProvider: 'openai',
    explainProvider: 'openai',
    replyProvider: 'openai',
    autoTranslateTweets: false,
    onboardingDone: true,
  });
  const page = await context.newPage();
  await page.goto(spec.url);
  return { page, spec, aiCalls };
}

for (const [pageName, spec] of Object.entries(PAGES)) {
  for (const [variant, v] of Object.entries(VARIANTS)) {
    test(`${pageName} [${variant}]: UI attaches and selectors resolve at the expected level`, async ({
      context,
      sw,
    }) => {
      const { page } = await openFixture({ context, sw }, pageName, variant);

      // 1. The extension's UI is attached to every article / the DM composer.
      if (spec.articles) {
        await expect(page.locator('article')).toHaveCount(spec.articles);
        // Inside the article while tweet text resolves (levels 1–2); at level 3 the
        // anchor is the article itself and the block goes right after it.
        const scope = variant === 'bare' ? '' : 'article ';
        for (const act of ['explain', 'reply']) {
          await expect(
            page.locator(`${scope}.tta-translation [data-tta-act="${act}"]`),
          ).toHaveCount(spec.articles);
        }
      } else {
        await expect(page.locator('.tta-compose-line')).toHaveCount(1);
        await expect(page.locator('.tta-dm-reply')).toHaveCount(1);
      }

      // 2. Every finder resolves at exactly the expected level (no misses, no mixing).
      const probe = await probeSelectors(page, spec.selectors);
      const levels = Object.fromEntries(spec.selectors.map(n => [n, levelOf(probe[n])]));
      const expected = Object.fromEntries(spec.selectors.map(n => [n, v.expected(n)]));
      expect(levels).toEqual(expected);

      // 3. The extension's own ring buffer (what users dump for bug reports) agrees.
      // accountSwitcher is looked up on every page with tweets (per-account persona);
      // tweet text mostly bypasses findTweetText at attach time, so it can't be used here.
      const main = spec.articles ? 'accountSwitcher' : 'dmComposer';
      const want = v.expected(main);
      const health = await readSelectorHealth(sw, { until: h => h[main]?.[want] > 0 });
      expect(health[main]?.[want] ?? 0, JSON.stringify(health)).toBeGreaterThan(0);
      if (want !== 'l1') expect(health[main].l1, JSON.stringify(health)).toBe(0);
    });
  }
}

test('in-app navigation: profile data follows the profile on the page', async ({ context, sw }) => {
  const { page } = await openFixture({ context, sw }, 'home', 'testid');
  await expect(page.locator('article .tta-translation')).toHaveCount(3);
  const stored = () =>
    sw.evaluate(async () => (await chrome.storage.local.get('profileData')).profileData);
  // X calls pushState() in the page's own world and draws the profile later.
  await page.evaluate(() => history.pushState({}, '', '/grace_dev'));
  await page.waitForTimeout(300);
  expect(await stored()).toBeUndefined();
  const [main] = fs
    .readFileSync(FIXTURES + PAGES.profile.file, 'utf8')
    .match(/<main[\s\S]*<\/main>/);
  await page.evaluate(html => {
    document.querySelector('main').outerHTML = html;
  }, main);
  await expect.poll(stored).toMatchObject({
    username: 'grace_dev',
    name: 'Grace',
    followers: 12400,
    following: 412,
    bio: 'Building browser things. Opinions are cached for 5 minutes.',
  });
  // The next profile's URL over the same page: nothing of Grace's goes under that handle.
  await page.evaluate(() => history.pushState({}, '', '/ada_ships'));
  await page.waitForTimeout(300);
  expect((await stored()).username).toBe('grace_dev');
});

test('ad blocker: hides ads added to the timeline, leaves ordinary posts alone', async ({
  context,
  sw,
}) => {
  await sw.evaluate(() => chrome.storage.local.set({ adBlockerEnabled: true }));
  const { page } = await openFixture({ context, sw }, 'home', 'testid');
  await expect(page.locator('article .tta-translation')).toHaveCount(3);
  await page.evaluate(() => {
    // Copies of an ordinary post turned into ads: X's tracking wrapper around the post,
    // and a label in the header that shows up after the post itself.
    const cell = document.querySelector('[data-testid="cellInnerDiv"]');
    const copy = id => {
      const clone = cell.cloneNode(true);
      clone.querySelector('.tta-translation')?.remove();
      clone.querySelector('article').id = id;
      cell.after(clone);
      return clone.querySelector('article');
    };
    const wrapped = copy('wrapped');
    const wrapper = document.createElement('div');
    wrapper.dataset.testid = 'placementTracking';
    wrapped.replaceWith(wrapper);
    wrapper.append(wrapped);
    const labelled = copy('labelled');
    setTimeout(() => {
      const label = document.createElement('div');
      label.innerHTML = '<span>Реклама</span>';
      labelled.querySelector('[data-testid="User-Name"]').after(label);
    }, 200);
  });
  await expect(page.locator('#wrapped')).toBeHidden();
  await expect(page.locator('#labelled')).toBeHidden();
  const ordinary = page.locator('article:not([id])');
  await expect(ordinary).toHaveCount(3);
  for (const post of await ordinary.all()) await expect(post).toBeVisible();
  const { blockedAdsCount } = await sw.evaluate(() => chrome.storage.local.get('blockedAdsCount'));
  expect(blockedAdsCount).toBe(2);

  // The other two modes hide the ad's content too, and switching off gives it back.
  const send = msg =>
    sw.evaluate(async msg => {
      const [tab] = await chrome.tabs.query({ url: 'https://x.com/*' });
      await chrome.tabs.sendMessage(tab.id, { type: 'TTA_ADBLOCK', ...msg });
    }, msg);
  const ad = page.locator('#labelled');
  const text = ad.locator('[data-testid="tweetText"]');
  await send({ name: 'UPDATE_SETTINGS', removeCompletely: false, chillMode: true });
  await expect(ad.locator('.tta-cat-box')).toBeVisible();
  await expect(text).toBeHidden();
  await send({ name: 'UPDATE_SETTINGS', removeCompletely: false, chillMode: false });
  await expect(ad).toBeVisible();
  await expect(ad.locator('.tta-cat-box')).toHaveCount(0);
  await expect(text).toBeHidden();
  await send({ name: 'TOGGLE_ENABLED', enabled: false });
  await expect(text).toBeVisible();
});

test('Explain and AI Reply work end-to-end with stubbed providers (quote tweet)', async ({
  context,
  sw,
}) => {
  const { page, aiCalls } = await openFixture({ context, sw }, 'home', 'testid');
  const quote = page.locator('article').nth(1);
  await expect(quote.locator('.tta-translation')).toHaveCount(1);

  await quote.locator('[data-tta-act="explain"]').click();
  await expect(quote.locator('[data-tta-section="ai-analysis"]')).toHaveText('STUB-AI-ANSWER');

  const replyBody = new Promise(resolve =>
    context.on('request', r => {
      if (
        r.url().startsWith('https://api.openai.com/') &&
        /distributed system/.test(r.postData() || '')
      ) {
        resolve(r.postData());
      }
    }),
  );
  await quote.locator('[data-tta-act="reply"]').click();
  await expect(quote.locator('[data-tta-section="suggested-reply"]')).toHaveText('STUB-AI-ANSWER');
  // The quoted post made it into the prompt — quote extraction works on this DOM.
  expect(await replyBody).toContain('keep-alive alarms');
  expect(aiCalls.every(u => u.startsWith('https://api.openai.com/'))).toBe(true);
});

// --- The way of a reply: draft → X's own text field ---
// The snapshots get X's live parts from tests/fixtures/x/composer.js: an editor that breaks
// when its DOM is changed from outside, and the dialog X opens on reply.

const DRAFT = { text: 'STUB-AI-ANSWER', broken: false };
const EMPTY = { text: '', broken: false };
const editorState = box => box.evaluate(el => ({ ...el.editor }));

async function openLive({ context, sw }, pageName) {
  const { page } = await openFixture({ context, sw }, pageName, 'testid');
  // The log panel of dev builds floats over the bottom of the page and takes the clicks.
  await page.addStyleTag({ content: '#tta-dev-logger { display: none }' });
  await page.addScriptTag({ path: FIXTURES + 'composer.js' });
  await page.evaluate(() =>
    document.querySelectorAll('[contenteditable]').forEach(window.XStub.mountEditor),
  );
  return page;
}

async function replyWithAi(post) {
  await post.locator('[data-tta-act="explain"]').click();
  await expect(post.locator('.tta-copy-reply')).toBeDisabled();
  await post.locator('[data-tta-act="reply"]').click();
  await expect(post.locator('[data-tta-section="suggested-reply"]')).toHaveText(DRAFT.text);
  await post.locator('.tta-copy-reply').click();
}

test('home: AI Reply → Tweet fills the reply dialog, not "What\'s happening"', async ({
  context,
  sw,
}) => {
  const page = await openLive({ context, sw }, 'home');
  await page.evaluate(() => window.XStub.openDialogOnReply());
  await replyWithAi(page.locator('main article').first());
  const box = page.locator('[role="dialog"] [data-testid="tweetTextarea_0"]');
  await expect.poll(() => editorState(box)).toEqual(DRAFT);
  await expect(box).toHaveText(DRAFT.text);
  expect(await editorState(page.locator('main [data-testid="tweetTextarea_0"]'))).toEqual(EMPTY);
  await expect(page.locator('main .tta-compose-input').first()).toHaveValue('');
});

test('status: AI Reply → Tweet uses the inline box for the focal post, a dialog for others', async ({
  context,
  sw,
}) => {
  const page = await openLive({ context, sw }, 'status');
  const inline = page.locator('main [data-testid="tweetTextarea_0"]');
  await replyWithAi(page.locator('main article').nth(2));
  await expect.poll(() => editorState(inline)).toEqual(DRAFT);

  await page.evaluate(() => window.XStub.openDialogOnReply());
  await replyWithAi(page.locator('main article').nth(3));
  const box = page.locator('[role="dialog"] [data-testid="tweetTextarea_0"]');
  await expect.poll(() => editorState(box)).toEqual(DRAFT);
  expect(await editorState(inline)).toEqual(DRAFT); // still the first reply only
});

test('DM: prompt → draft → Insert; the conversation is not sent', async ({ context, sw }) => {
  const page = await openLive({ context, sw }, 'dm');
  const request = context.waitForEvent('request', r => r.url().includes('api.openai.com'));
  await page.locator('.tta-compose-btn').click();
  await page.locator('.tta-compose-input').fill('invite them for lunch');
  await expect(page.locator('.tta-dm-reply')).toBeDisabled();
  await page.locator('.tta-compose-input').press('Enter');
  await expect(page.locator('[data-tta-section="suggested-reply"]')).toHaveText(DRAFT.text);
  const sent = (await request).postData();
  expect(sent).toContain('invite them for lunch');
  expect(sent).not.toContain('does the reply helper work');

  const box = page.locator('[data-testid="dmComposerTextInput"]');
  expect(await editorState(box)).toEqual(EMPTY);
  await page.locator('.tta-dm-reply').click();
  await expect.poll(() => editorState(box)).toEqual(DRAFT);
});

test('health-check DOM probe reports level-1 hits on the snapshot', async ({ context, sw }) => {
  const { page } = await openFixture({ context, sw }, 'home', 'testid');
  await expect(page.locator('article .tta-translation')).toHaveCount(3);
  await page.bringToFront();
  const r = await sw.evaluate(() => handlers.TTA_HEALTH_CHECK());
  const dom = r.checks.find(c => c.name === 'X DOM selectors found');
  expect(dom?.ok).toBe(true);
  expect(dom.probe).toMatchObject({ articles: 3, l1: { tweetText: 3, authorLink: 3 } });

  const report = await sw.evaluate(() => handlers.TTA_DIAG_REPORT());
  expect(report.report.lastHealthCheck.checks.some(c => c.probe?.articles === 3)).toBe(true);
  expect(JSON.stringify(report)).not.toContain('sk-e2e-fake-key');
});

test('Options → Diagnostics → Export report downloads a report without secrets', async ({
  context,
  sw,
  extensionId,
}) => {
  await seedSettings(sw, { apiKey: 'sk-e2e-fake-key', mcpToken: 'e2e-mcp-token' });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  const download = page.waitForEvent('download');
  // The section sits in collapsed <details>; the click handler is what matters.
  await page.locator('#diagExport').dispatchEvent('click');
  const file = await (await download).path();
  const md = fs.readFileSync(file, 'utf8');
  expect(md).toContain('### TweAI diagnostics report');
  expect(md).toContain('"extensionVersion"');
  expect(md).not.toContain('sk-e2e-fake-key');
  expect(md).not.toContain('e2e-mcp-token');
  await expect(page.locator('#diagExportStatus')).not.toHaveText('');
});

test('no "tabs" permission needed: Options still finds and messages the open X tab', async ({
  context,
  sw,
  extensionId,
}) => {
  const { page: x } = await openFixture({ context, sw }, 'home', 'testid');
  await expect(x.locator('article .tta-translation')).toHaveCount(3);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);

  // chrome.tabs.query({ url }) + scripting.executeScript: host access to x.com is enough.
  await options.locator('#healthRun').dispatchEvent('click');
  await expect(options.locator('#healthResult .health-ok')).toContainText([
    'X / Twitter tab — https://x.com/home',
    'X DOM selectors found',
  ]);

  // chrome.tabs.sendMessage to every X tab.
  await options.locator('#adPanel').evaluate(el => (el.checked = true));
  await options.locator('#adSave').dispatchEvent('click');
  await expect(x.locator('#tta-ad-panel')).toBeVisible();
});
