import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/dom.mjs';

const AVATAR = 'https://pbs.twimg.com/profile_images/1/alice.jpg';

const profilePage = ({ followers = '1.2K', following = '345', bio = 'Builds things.' } = {}) => `
  <div data-testid="UserAvatar-Container-alice"><img src="${AVATAR}"></div>
  <div data-testid="UserName"><div dir="ltr"><span>Alice Doe</span></div><span>@alice</span></div>
  ${bio ? `<div data-testid="UserDescription">${bio}</div>` : ''}
  <div data-testid="UserProfileHeader_Items">
    <a href="/alice/following"><span>${following}</span> Following</a>
    <a href="/alice/verified_followers"><span>${followers}</span> Followers</a>
  </div>`;

async function setup(body, { url = 'https://x.com/alice', onMessage } = {}) {
  const env = loadScripts(['selectors.js', 'profile-scraper.js'], { body, url, onMessage });
  await env.tick(10);
  return env;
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
  // An empty UserName container keeps the readiness probe from waiting 20 s.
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
