import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/dom.mjs';

const avatarOf = handle => `https://pbs.twimg.com/profile_images/1/${handle}.jpg`;
const AVATAR = avatarOf('alice');

const profilePage = ({
  handle = 'alice',
  name = 'Alice Doe',
  followers = '1.2K',
  following = '345',
  bio = 'Builds things.',
} = {}) => `
  <div data-testid="UserAvatar-Container-${handle}"><img src="${avatarOf(handle)}"></div>
  <div data-testid="UserName"><div dir="ltr"><span>${name}</span></div><span>@${handle}</span></div>
  ${bio ? `<div data-testid="UserDescription">${bio}</div>` : ''}
  <div data-testid="UserProfileHeader_Items">
    <a href="/${handle}/following"><span>${following}</span> Following</a>
    <a href="/${handle}/verified_followers"><span>${followers}</span> Followers</a>
  </div>`;

const BOB = { handle: 'bob', name: 'Bob Roe', followers: '77', following: '5', bio: 'Bob here.' };
const REDRAWN = 150; // much longer than the scraper's pause between two header checks

async function setup(body, { url = 'https://x.com/alice', onMessage } = {}) {
  const env = loadScripts(['selectors.js', 'profile-scraper.js'], { body, url, onMessage });
  await env.tick(10);
  return env;
}

// Loads the scraper the way it lives on X: go() changes the URL with pushState() and the
// browser reports it, draw() is X rendering the page some time later.
async function openX(path, body, { onMessage, navigationApi = true, beforeLoad } = {}) {
  const env = loadScripts(['selectors.js'], { body, url: `https://x.com${path}`, onMessage });
  const { window, document } = env;
  const NativeObserver = window.MutationObserver;
  const observing = new Set();
  window.MutationObserver = class extends NativeObserver {
    observe(...args) {
      observing.add(this);
      super.observe(...args);
    }
    disconnect() {
      observing.delete(this);
      super.disconnect();
    }
  };
  // The scraper's clock runs 10 times faster, so REDRAWN is long enough on a slow machine too.
  const { setTimeout, setInterval } = window;
  window.setTimeout = (fn, ms) => setTimeout.call(window, fn, ms / 10);
  window.setInterval = (fn, ms) => setInterval.call(window, fn, ms / 10);
  // jsdom has no Navigation API.
  if (navigationApi) window.navigation = new window.EventTarget();
  const stored = []; // every record written, as "username / name"
  window.addEventListener('tta:profileData', e =>
    stored.push(`${e.detail.username} / ${e.detail.name}`),
  );
  beforeLoad?.(window);
  window.eval(fs.readFileSync(new URL('../profile-scraper.js', import.meta.url), 'utf8'));
  await env.tick(10);
  const go = to => {
    window.history.pushState({}, '', to);
    window.navigation?.dispatchEvent(new window.Event('currententrychange'));
  };
  const draw = html => {
    document.body.innerHTML = html;
  };
  return { ...env, go, draw, stored, observing };
}

// Makes the scraper's long waits (`from` ms and more) run out almost at once.
function shortenTimeouts(window, from) {
  const native = window.setTimeout;
  window.setTimeout = (fn, ms) => native(fn, ms >= from ? 20 : ms);
}

test('parseCount: plain, separators, k/m suffixes and decimal commas', async () => {
  const env = await setup('', { url: 'https://x.com/home' });
  const parseCount = env.window.TTAProfileScraper.parseCount;
  const cases = [
    ['345', 345],
    ['12,345', 12345],
    ['1.234', 1234],
    ['1.2K', 1200],
    ['1,5K', 1500],
    ['15k', 15000],
    ['2M', 2_000_000],
    ['3.45M Followers', 3_450_000],
    ['  987 Following', 987],
    ['', null],
    [null, null],
    ['Followers', null],
  ];
  for (const [input, expected] of cases) assert.equal(parseCount(input), expected, String(input));
  env.close();
});

test('parseCount: counts as X writes them in the languages of the settings', async () => {
  const env = await setup('', { url: 'https://x.com/home' });
  const { parseCount } = env.window.TTAProfileScraper;
  const langs = 'en zh-CN zh-TW es hi ar ru pt fr de ja ko it th tr id vi pl nl uk'.split(' ');
  // X's own formula (abs.twimg.com/x-web): in full below 10 000, then compact.
  const compact = { notation: 'compact', maximumFractionDigits: 1, roundingMode: 'trunc' };
  for (const lang of langs) {
    for (const n of [7, 987, 1234, 9999, 12_400, 150_000, 1_200_000, 36_500_000]) {
      const text = n.toLocaleString(lang, n < 10_000 ? {} : compact);
      const got = parseCount(`${text} Followers`, lang);
      // "1.2万" is all the page says about 12 400.
      assert.ok(Math.abs(got - n) <= n * 0.1, `${lang}: "${text}" → ${got}`);
      if (n < 10_000) assert.equal(got, n, `${lang}: "${text}"`);
    }
  }
  const cases = [
    ['1\u00a0234 читателя', 'ru', 1234],
    ['12,4\u00a0тыс. читателей', 'ru', 12_400],
    ['12,4 B Takipçi', 'tr', 12_400], // B is "bin", a thousand
    ['345 követő', 'hu', 345], // the next word starts with a k
    ['150K\u200f עוקבים', 'he', 150_000], // an invisible direction mark after the K
    ['1.2K Followers', 'ru', 1200], // the page language is not always right
    ['1.2K Followers', 'no_such-language', 1200],
    ['1.2万フォロワー', 'ja', null], // glued to the next word: unknown, not 12
  ];
  for (const [text, lang, expected] of cases) assert.equal(parseCount(text, lang), expected, text);
  env.close();
});

test('profile page in Russian: counts are read by the language of the page', async () => {
  const env = await openX('/home', '');
  env.document.documentElement.lang = 'ru';
  env.draw(profilePage({ followers: '12,4\u00a0тыс.', following: '1\u00a0234' }));
  env.go('/alice');
  await env.tick(10);
  assert.equal(env.local.profileData.followers, 12_400);
  assert.equal(env.local.profileData.following, 1234);
  env.close();
});

test('profile page: profileData is written with the documented shape', async () => {
  let event = null;
  const env = loadScripts(['selectors.js'], { url: 'https://x.com/alice', body: profilePage() });
  env.window.addEventListener('tta:profileData', e => (event = e.detail));
  env.window.eval(fs.readFileSync(new URL('../profile-scraper.js', import.meta.url), 'utf8'));
  await env.tick(10);

  const data = env.local.profileData;
  assert.ok(data, 'profileData stored');
  assert.deepEqual(Object.keys(data).sort(), [
    'avatarUrl',
    'bio',
    'followers',
    'following',
    'name',
    'profileUrl',
    'updatedAt',
    'username',
  ]);
  assert.equal(data.username, 'alice');
  assert.equal(data.name, 'Alice Doe');
  assert.equal(data.avatarUrl, AVATAR);
  assert.equal(data.followers, 1200);
  assert.equal(data.following, 345);
  assert.equal(data.profileUrl, 'https://x.com/alice');
  assert.equal(data.bio, 'Builds things.');
  assert.equal(typeof data.updatedAt, 'number');
  assert.equal(event?.username, 'alice', 'tta:profileData event dispatched');
  assert.equal(env.sent.length, 0, 'no MCP call when the DOM had everything');
  env.close();
});

test('profile page with renamed inner testids: fallbacks fill name, counts, avatar', async () => {
  const env = await setup(`
    <div data-testid="UserName"></div>
    <h2 role="heading">Alice Doe</h2>
    <a href="/alice/photo"><img src="${AVATAR}"></a>
    <a href="/alice/following">10 Following</a>
    <a href="/alice/followers">2,5K Followers</a>`);
  const data = env.local.profileData;
  assert.equal(data.name, 'Alice Doe');
  assert.equal(data.followers, 2500);
  assert.equal(data.following, 10);
  assert.equal(data.avatarUrl, AVATAR);
  env.close();
});

test('missing bio is filled from the MCP gateway', async () => {
  const env = await setup(profilePage({ bio: '' }), {
    onMessage: msg =>
      msg.type === 'TTA_MCP_GET_PROFILE'
        ? { ok: true, profile: { bio: 'From MCP', followers: 1 } }
        : undefined,
  });
  assert.deepEqual({ ...env.sent[0] }, { type: 'TTA_MCP_GET_PROFILE', handle: 'alice' });
  assert.equal(env.local.profileData.bio, 'From MCP');
  assert.equal(env.local.profileData.followers, 1200, 'DOM value wins over MCP');
  env.close();
});

test('non-profile pages are not scraped', async () => {
  for (const path of ['home', 'explore', 'messages', 'i/bookmarks', 'search?q=x']) {
    const env = await setup(profilePage(), { url: `https://x.com/${path}` });
    assert.equal(env.local.profileData, undefined, path);
    env.close();
  }
});

test('in-app navigation: X pages, posts and follower lists are not profiles, tabs are', async () => {
  const env = await openX('/home', profilePage());
  const pages =
    '/bookmarks /lists /jobs /communities /premium /notifications /compose/post /Settings/account ' +
    '/i/lists/1 /hashtag/x /alice/status/1 /alice/status/1/photo/1 /alice/followers ' +
    '/alice/verified_followers /alice/following /alice/photo /alice/lists /not-a-handle';
  for (const path of pages.split(' ')) {
    env.go(path);
    await env.tick(0);
    assert.deepEqual([env.stored, env.observing.size], [[], 0], path);
  }
  env.go('/alice/with_replies');
  await env.tick(5);
  assert.deepEqual(env.stored, ['alice / Alice Doe']);
  env.close();
});

test('in-app navigation: timeline → profile → another profile', async () => {
  const env = await openX('/home', '<main><article>post</article></main>');
  env.go('/alice');
  await env.tick(REDRAWN);
  assert.deepEqual(env.stored, []);
  env.draw(profilePage());
  await env.tick(REDRAWN);
  assert.equal(env.local.profileData.username, 'alice');
  env.go('/bob');
  env.draw(profilePage(BOB));
  await env.tick(REDRAWN);
  const { updatedAt, ...data } = env.local.profileData;
  assert.ok(updatedAt);
  assert.deepEqual(data, {
    username: 'bob',
    name: 'Bob Roe',
    avatarUrl: avatarOf('bob'),
    followers: 77,
    following: 5,
    bio: 'Bob here.',
    profileUrl: 'https://x.com/bob',
  });
  assert.deepEqual(env.stored, ['alice / Alice Doe', 'bob / Bob Roe']);
  env.close();
});

test('the URL changes before the page: the old header is never stored under the new handle', async () => {
  // Bob is all over Alice's page: a mention in the bio, and a hover card he was opened from.
  const hoverCard = `<div data-testid="HoverCard">
    <a href="/bob/following">5 Following</a><a href="/bob/verified_followers">77 Followers</a></div>`;
  const alice = profilePage({ bio: 'With <a href="/bob">@bob</a>' }) + hoverCard;
  const env = await openX('/alice', alice);
  env.go('/bob');
  for (let i = 0; i < 5; i++) {
    env.document.body.append(env.document.createElement('i')); // X is busy with other parts
    await env.tick(60);
  }
  assert.deepEqual(env.stored, ['alice / Alice Doe']);
  env.draw('<div>Loading</div>');
  await env.tick(REDRAWN);
  assert.deepEqual(env.stored, ['alice / Alice Doe']);
  env.draw(profilePage(BOB));
  await env.tick(REDRAWN);
  assert.deepEqual(env.stored, ['alice / Alice Doe', 'bob / Bob Roe']);
  assert.equal(env.local.profileData.bio, 'Bob here.');
  env.close();
});

test('a header redrawn in place, by changing its text only, is noticed', async () => {
  const env = await openX('/alice', profilePage());
  env.go('/bob');
  await env.tick(20);
  const { document } = env;
  for (const a of document.querySelectorAll('a')) {
    a.setAttribute('href', a.getAttribute('href').replace('alice', 'bob'));
  }
  const [name, handle] = document.querySelectorAll('[data-testid="UserName"] span');
  name.firstChild.data = 'Bob Roe';
  handle.firstChild.data = '@bob';
  await env.tick(REDRAWN);
  assert.deepEqual(env.stored, ['alice / Alice Doe', 'bob / Bob Roe']);
  env.close();
});

test('another tab of the same profile is the same visit, coming back is a new one', async () => {
  const env = await openX('/alice', profilePage());
  env.go('/alice/media');
  env.go('/Alice');
  await env.tick(REDRAWN);
  assert.equal(env.stored.length, 1);
  env.go('/alice/status/1');
  env.go('/alice');
  await env.tick(REDRAWN);
  assert.equal(env.stored.length, 2);
  env.close();
});

test('the handle is stored the way X spells it, not the way it was typed', async () => {
  const env = await openX('/NASA', profilePage({ handle: 'nasa', name: 'NASA' }));
  assert.equal(env.local.profileData.username, 'nasa');
  assert.equal(env.local.profileData.followers, 1200);
  assert.equal(env.local.profileData.avatarUrl, avatarOf('nasa'));
  env.close();
});

test('the page is observed only until the data is stored or the user leaves', async () => {
  const env = await openX('/alice', '<div>Loading</div>');
  assert.equal(env.observing.size, 1);
  env.draw(profilePage());
  await env.tick(REDRAWN);
  assert.equal(env.stored.length, 1);
  assert.equal(env.observing.size, 0, 'collected');

  env.go('/bob');
  await env.tick(20);
  assert.equal(env.observing.size, 1);
  env.go('/home');
  assert.equal(env.observing.size, 0, 'left');
  env.draw(profilePage(BOB));
  await env.tick(REDRAWN);
  assert.deepEqual(env.stored, ['alice / Alice Doe']);
  env.close();
});

test('a header with no counts, avatar or bio: stored as is, MCP is asked just once', async () => {
  const bare = '<div data-testid="UserName"><span>Alice</span><span>@alice</span></div>';
  const env = await openX('/alice', bare, {
    onMessage: () => ({ ok: false }),
    beforeLoad: window => shortenTimeouts(window, 3_000),
  });
  for (let i = 0; i < 10; i++) {
    env.document.body.append(env.document.createElement('i'));
    await env.tick(30);
  }
  assert.deepEqual(env.stored, ['alice / Alice']);
  assert.equal(env.sent.length, 1);
  assert.equal(env.observing.size, 0);
  env.close();
});

test('a late MCP answer about a profile the user has left is dropped', async () => {
  let answer;
  const env = await openX('/alice', profilePage({ bio: '' }), {
    onMessage: () => new Promise(resolve => (answer = resolve)),
  });
  env.go('/bob');
  env.draw(profilePage(BOB));
  await env.tick(REDRAWN);
  answer({ ok: true, profile: { username: 'alice', bio: 'From MCP' } });
  await env.tick(10);
  assert.equal(env.sent.length, 1);
  assert.deepEqual(env.stored, ['alice / Alice Doe', 'bob / Bob Roe']);
  assert.equal(env.local.profileData.username, 'bob');
  env.close();
});

test('no recognisable header: after the timeout the profile comes from MCP alone', async () => {
  const env = await openX('/alice', '<div>Redesigned page of someone</div>', {
    onMessage: () => ({ ok: true, profile: { username: 'Alice', name: 'Alice Doe', bio: 'MCP' } }),
    beforeLoad: window => shortenTimeouts(window, 30_000),
  });
  await env.tick(60);
  assert.deepEqual(env.stored, ['Alice / Alice Doe']);
  assert.equal(env.local.profileData.bio, 'MCP');
  assert.equal(env.local.profileData.followers, null);
  assert.equal(env.observing.size, 0);
  env.close();
});

test('without the Navigation API: popstate, and a look at the URL once a second', async () => {
  const env = await openX('/home', profilePage(), { navigationApi: false });
  env.go('/alice');
  env.window.dispatchEvent(new env.window.Event('popstate'));
  await env.tick(10);
  assert.deepEqual(env.stored, ['alice / Alice Doe']);
  env.go('/bob');
  env.draw(profilePage(BOB));
  await env.tick(REDRAWN * 2);
  assert.deepEqual(env.stored, ['alice / Alice Doe', 'bob / Bob Roe']);
  env.close();
});
