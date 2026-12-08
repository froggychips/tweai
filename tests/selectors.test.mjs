import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/dom.mjs';

// Loads selectors.js only; `call` runs a TTASelectors function and returns the
// result together with the level recorded for `name` by that call.
function setup(body, url = 'https://x.com/alice') {
  const env = loadScripts(['selectors.js'], { body, url });
  const S = env.window.TTASelectors;
  const levelOf = name => {
    const slot = S._getHealth()[name];
    return slot ? ['l1', 'l2', 'l3', 'miss'].find(l => slot[l] > 0) : undefined;
  };
  return { env, S, levelOf };
}

test('selectors.js is idempotent: a second load keeps the first instance', () => {
  const env = loadScripts(['selectors.js', 'selectors.js']);
  const first = env.window.TTASelectors;
  assert.equal(env.window.TTASelectors, first);
  assert.equal(typeof first.isPromotedPost, 'function');
  env.close();
});

// --- isPromotedPost ---

const promotedCases = [
  ['l1', 'promoted-badge testid', '<article><div data-testid="promoted-badge"></div></article>'],
  ['l1', 'data-promoted marker', '<article><div data-promoted="true"></div></article>'],
  [
    'l1',
    'promoted-tweet testid on the article',
    '<article data-testid="promoted-tweet"></article>',
  ],
  ['l2', 'localized "Ad" label', '<article><span>Ad</span><span>text</span></article>'],
  ['l2', 'Turkish "Reklam" label', '<article><span> Reklam </span></article>'],
  ['l3', 'promoted class name', '<article class="post promoted"></article>'],
];

for (const [level, label, body] of promotedCases) {
  test(`isPromotedPost: ${label} → ${level}`, () => {
    const { env, S, levelOf } = setup(body);
    assert.equal(S.isPromotedPost(env.document.querySelector('article')), true);
    assert.equal(levelOf('promotedPost'), level);
    env.close();
  });
}

test('isPromotedPost: ordinary post is not an ad and records no miss', () => {
  const { env, S, levelOf } = setup(
    '<article class="adapter"><span>Adding a feature</span><span>Ads are bad</span></article>',
  );
  assert.equal(S.isPromotedPost(env.document.querySelector('article')), false);
  assert.equal(levelOf('promotedPost'), undefined);
  env.close();
});

test('findPromotedContainers: article → timeline cell → ARIA article', () => {
  const { env, S } = setup(`
    <article id="a"><div data-testid="promoted-badge"></div></article>
    <div data-testid="cellInnerDiv" id="cell"><div data-ad="true"></div></div>
    <div role="article" id="aria"><div data-promoted="true"></div></div>
    <div data-ad="true"></div>`);
  assert.deepEqual(
    [...S.findPromotedContainers(env.document)].map(el => el.id),
    ['a', 'cell', 'aria'],
  );
  const slot = S._getHealth().promotedContainer;
  assert.deepEqual([slot.l1, slot.l2, slot.l3, slot.miss], [1, 1, 1, 1]);
  env.close();
});

test('findPostArticles returns every <article>', () => {
  const { env, S } = setup('<article></article><div><article></article></div>');
  assert.equal(S.findPostArticles(env.document).length, 2);
  env.close();
});

// --- Profile header ---

test('findProfileHeader: handle from the URL, name from UserName (l1)', () => {
  const { env, S, levelOf } = setup(
    '<div data-testid="UserName"><div dir="ltr"><span>Alice Doe</span></div><span>@alice</span></div>',
    'https://x.com/@alice/with_replies',
  );
  assert.deepEqual({ ...S.findProfileHeader() }, { name: 'Alice Doe', handle: 'alice' });
  assert.equal(levelOf('profileName'), 'l1');
  env.close();
});

test('findProfileHeader: falls back to the page heading without testid (l2)', () => {
  const { env, S, levelOf } = setup('<h2 role="heading">Alice Doe</h2>');
  assert.equal(S.findProfileHeader().name, 'Alice Doe');
  assert.equal(levelOf('profileName'), 'l2');
  env.close();
});

test('findProfileHeader: miss returns an empty name', () => {
  const { env, S, levelOf } = setup('<div></div>');
  assert.equal(S.findProfileHeader().name, '');
  assert.equal(levelOf('profileName'), 'miss');
  env.close();
});

const header = inner => `<div data-testid="UserProfileHeader_Items">${inner}</div>`;

test('findFollowersLink: header item (l1), verified_followers preferred by document order', () => {
  const { env, S, levelOf } = setup(
    header('<a href="/alice/verified_followers" id="v">1.2K Followers</a>') +
      '<a href="/alice/followers" id="f">elsewhere</a>',
  );
  assert.equal(S.findFollowersLink('alice').id, 'v');
  assert.equal(levelOf('followersLink'), 'l1');
  env.close();
});

test('findFollowersLink: href anywhere on the page without testid (l2)', () => {
  const { env, S, levelOf } = setup('<a href="https://x.com/alice/followers" id="f">10</a>');
  assert.equal(S.findFollowersLink('alice').id, 'f');
  assert.equal(levelOf('followersLink'), 'l2');
  env.close();
});

test('findFollowersLink: link text (l3) and miss', () => {
  let { env, S, levelOf } = setup('<a href="/x" id="t">5 Followers</a>');
  assert.equal(S.findFollowersLink('alice').id, 't');
  assert.equal(levelOf('followersLink'), 'l3');
  env.close();
  ({ env, S, levelOf } = setup('<a href="/x">nothing</a>'));
  assert.equal(S.findFollowersLink('alice'), null);
  assert.equal(levelOf('followersLink'), 'miss');
  env.close();
});

test('findFollowingLink: l1 in header, l2 by href, l3 by text', () => {
  let { env, S, levelOf } = setup(header('<a href="/alice/following" id="h">7 Following</a>'));
  assert.equal(S.findFollowingLink('alice').id, 'h');
  assert.equal(levelOf('followingLink'), 'l1');
  env.close();
  ({ env, S, levelOf } = setup('<a href="/alice/following" id="h">7</a>'));
  assert.equal(S.findFollowingLink('alice').id, 'h');
  assert.equal(levelOf('followingLink'), 'l2');
  env.close();
  ({ env, S, levelOf } = setup('<a href="/x" id="t">7 Following</a>'));
  assert.equal(S.findFollowingLink('alice').id, 't');
  assert.equal(levelOf('followingLink'), 'l3');
  env.close();
});

test('findProfileAvatar: testid (l1) → photo link (l2) → profile_images src (l3)', () => {
  const src = 'https://pbs.twimg.com/profile_images/1/a.jpg';
  let { env, S, levelOf } = setup(
    `<div data-testid="UserAvatar-Container-alice"><img id="i" src="${src}"></div>`,
  );
  assert.equal(S.findProfileAvatar('alice').id, 'i');
  assert.equal(levelOf('profileAvatar'), 'l1');
  env.close();
  ({ env, S, levelOf } = setup(`<a href="/alice/photo"><img id="i" src="${src}"></a>`));
  assert.equal(S.findProfileAvatar('alice').id, 'i');
  assert.equal(levelOf('profileAvatar'), 'l2');
  env.close();
  ({ env, S, levelOf } = setup(`<div><img id="i" src="${src}"></div>`));
  assert.equal(S.findProfileAvatar('alice').id, 'i');
  assert.equal(levelOf('profileAvatar'), 'l3');
  env.close();
  ({ env, S, levelOf } = setup('<img src="https://example.com/x.png">'));
  assert.equal(S.findProfileAvatar('alice'), null);
  assert.equal(levelOf('profileAvatar'), 'miss');
  env.close();
});

test('findProfileBio: testid text without "View more" (l1); no structural guess (miss)', () => {
  let { env, S, levelOf } = setup(
    '<div data-testid="UserDescription">Builds things.  View more</div>',
  );
  assert.equal(S.findProfileBio(), 'Builds things.');
  assert.equal(levelOf('profileBio'), 'l1');
  env.close();
  ({ env, S, levelOf } = setup('<div dir="auto">Builds things.</div>'));
  assert.equal(S.findProfileBio(), null);
  assert.equal(levelOf('profileBio'), 'miss');
  env.close();
});

test('isProfileHeaderReady is not recorded in selector health', () => {
  const { env, S } = setup('<div data-testid="UserName"></div><a href="/alice/following">1</a>');
  assert.deepEqual({ ...S.isProfileHeaderReady('alice') }, { name: true, counts: true });
  assert.deepEqual({ ...S.isProfileHeaderReady('bob') }, { name: true, counts: false });
  assert.deepEqual(Object.keys(S._getHealth()), []);
  env.close();
});
