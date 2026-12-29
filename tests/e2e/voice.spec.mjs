// "Persona from my posts" in a real browser. Unit tests fake the parts that only Chrome
// has: functions injected next to selectors.js in the X tab, and a timeline that renders
// new posts only while its tab is on screen.
import fs from 'node:fs';
import { test, expect, seedSettings, stubProviders } from './extension.mjs';

// The snapshot is @grace_dev's profile; here she is the one signed in.
const OWN_PROFILE = fs
  .readFileSync(new URL('../fixtures/x/profile.html', import.meta.url), 'utf8')
  .replaceAll('/tweai_canary', '/grace_dev');

test('Persona from my posts: collect from the X tab, draft, edit, add', async ({
  context,
  sw,
  extensionId,
}) => {
  await context.route(/^https?:\/\//, route => route.abort('blockedbyclient'));
  await stubProviders(context, 'Write short and dry.');
  await context.route('https://x.com/grace_dev', route =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: OWN_PROFILE }),
  );
  await seedSettings(sw, {
    apiKey: 'sk-e2e-fake-key',
    replyProvider: 'openai',
    autoTranslateTweets: false,
    onboardingDone: true,
  });

  const x = await context.newPage();
  await x.goto('https://x.com/grace_dev');
  // 60 posts, of which only those around the viewport are in the DOM, like on X.
  await x.evaluate(() => {
    const ROW = 240;
    const list = document.querySelector('[aria-label^="Timeline:"]');
    const cell = list.firstElementChild;
    list.style.cssText = `position:relative;height:${60 * ROW}px`;
    const render = () => {
      const first = Math.max(0, Math.floor((window.scrollY - list.offsetTop) / ROW) - 1);
      const rows = Math.min(60 - first, Math.ceil(window.innerHeight / ROW) + 3);
      list.replaceChildren(
        ...Array.from({ length: rows }, (_, i) => {
          const n = first + i;
          const c = cell.cloneNode(true);
          c.style.cssText = `position:absolute;top:${n * ROW}px;height:${ROW}px;overflow:hidden`;
          c.querySelector('.tta-translation')?.remove();
          c.querySelector('[data-testid="tweetText"]').textContent = `Own post ${n}`;
          c.querySelector('a[href*="/status/"]').href = `/grace_dev/status/${1000 + n}`;
          return c;
        }),
      );
    };
    window.addEventListener('scroll', render);
    window.scrollTo(0, 3000);
  });

  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await sw.evaluate(() => {
    globalThis.shownTabs = [];
    chrome.tabs.onActivated.addListener(async ({ tabId }) =>
      globalThis.shownTabs.push((await chrome.tabs.get(tabId)).url),
    );
  });
  await options.locator('.adv-section > summary').first().click();
  await options.locator('#voiceForm > summary').click();
  await options.locator('#voiceCollect').click();
  await expect(options.locator('#voiceStatus')).toHaveText(/^Posts: 30 /, { timeout: 20_000 });
  const posts = (await options.locator('#voicePosts').inputValue()).split('\n\n');
  expect(posts).toEqual(Array.from({ length: 30 }, (_, n) => `Own post ${n}`));
  expect(await x.evaluate(() => window.scrollY)).toBe(3000);
  await expect
    .poll(() => sw.evaluate(() => globalThis.shownTabs))
    .toEqual(['https://x.com/grace_dev', `chrome-extension://${extensionId}/options.html`]);

  await options.locator('#voiceBuild').click();
  await expect(options.locator('#cpPrompt')).toHaveValue('Write short and dry.');
  await expect(options.locator('#cpLabel')).toHaveValue('My voice');
  await expect(options.locator('#customPersonasList')).not.toContainText('My voice');
  await options.locator('#cpPrompt').fill('Write short, dry, kind.');
  await options.locator('#cpAdd').click();
  await expect(options.locator('#customPersonasList')).toContainText('Write short, dry, kind.');
});
