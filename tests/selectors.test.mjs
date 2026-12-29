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

// --- findTweetText ---

test('findTweetText: testid (l1) → lang (l2) → first block with text (l3) → miss', () => {
  const cases = {
    l1: '<article><p data-testid="tweetText" lang="en">Hi</p></article>',
    l2: '<article><div dir="auto" lang="en">Hi</div></article>',
    l3: '<article><div><div><div></div><div>Hi</div></div></div></article>',
    miss: '<article><img alt=""></article>',
  };
  for (const [level, body] of Object.entries(cases)) {
    const { env, S, levelOf } = setup(body);
    const text = S.findTweetText(env.document.querySelector('article'));
    assert.deepEqual([text, levelOf('tweetText')], [level === 'miss' ? '' : 'Hi', level]);
    env.close();
  }
});

test('findTweetText: a photo without a caption has no text, and that is not a miss', () => {
  const photo = author => `
    <article id="photo"><div><div><div></div><div>${author} · Dec 7<img alt=""></div></div></div></article>`;
  const pages = {
    'classic client': photo('<b data-testid="User-Name">Bob @bob</b>'),
    'new client': photo('<b id="r1-author">Bob @bob</b>'),
    'unknown author block next to a familiar post':
      photo('<b>Bob @bob</b>') + '<article><div dir="auto" lang="en">Hi</div></article>',
  };
  for (const [name, body] of Object.entries(pages)) {
    const { env, S, levelOf } = setup(body);
    const text = S.findTweetText(env.document.getElementById('photo'));
    assert.deepEqual([text, levelOf('tweetText')], ['', undefined], name);
    env.close();
  }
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

// A post as X's classic client draws it: the label sits in the header, above the text.
const classicPost = ({ name = 'Alice', header = '', text = 'Hello', after = '' } = {}) => `
  <article data-testid="tweet" role="article">
    <div data-testid="User-Name"><a href="/alice"><span>${name}</span></a></div>
    ${header}
    <div data-testid="tweetText" lang="en" dir="auto"><span>${text}</span></div>
    ${after}
    <div role="group"><button data-testid="reply">Reply</button></div>
  </article>`;

// The same post in X's new client: no testids, ids per part, the whole row is a link.
const newPost = ({ above = '', name = 'Alice', group = '', text = 'Hello', card = '' } = {}) => `
  <ul><li data-index="0"><div data-href="/alice/status/1" role="link"><article class="flex">
    ${above}
    <div class="flex">
      <span id="r1-author"><a href="/alice">${name}</a></span>
      <div class="flex">${group}<button aria-label="More"><svg><use href="#icon-more-dots-hor"></use></svg></button></div>
    </div>
    <div id="r1-text">${text}</div>
    <div id="r1-attachments">${card}</div>
  </article></div></li></ul>`;

const promoted = body => {
  const { env, S, levelOf } = setup(body);
  const result = [S.isPromotedPost(env.document.querySelector('article')), levelOf('promotedPost')];
  env.close();
  return result;
};

// X's own word for "Ad" in the languages offered in Options (abs.twimg.com string catalogs).
const AD_IN = {
  en: 'Ad',
  'zh-cn': '广告',
  'zh-tw': '廣告',
  es: 'Anuncio',
  hi: 'विज्ञापन',
  ar: 'الإعلان',
  ru: 'Реклама',
  pt: 'Anúncio',
  fr: 'Publicités',
  de: 'Anzeige',
  ja: '広告',
  ko: '광고',
  it: 'Annuncio',
  th: 'โฆษณา',
  tr: 'Reklam',
  id: 'Iklan',
  vi: 'Quảng cáo',
  pl: 'Reklama',
  nl: 'Advertentie',
  uk: 'Реклама',
};

test('isPromotedPost: the header label is recognised in every language of the settings (l2)', () => {
  for (const [lang, label] of Object.entries(AD_IN)) {
    const header = `<div dir="ltr"><span>${label}</span></div>`;
    assert.deepEqual(promoted(classicPost({ header })), [true, 'l2'], lang);
  }
});

test('isPromotedPost: a tracking wrapper around the post is an ad, inside the post it is not', () => {
  const cell = html => `<div data-testid="cellInnerDiv">${html}</div>`;
  const wrap = html => `<div data-testid="placementTracking">${html}</div>`;
  assert.deepEqual(promoted(cell(wrap(classicPost()))), [true, 'l1']);
  assert.deepEqual(promoted(wrap(classicPost())), [true, 'l1']);
  const video = wrap('<div data-testid="videoPlayer"><video></video></div>');
  assert.deepEqual(promoted(cell(classicPost({ after: video }))), [false, undefined]);
  assert.deepEqual(promoted(wrap(cell(classicPost()))), [false, undefined], 'around the timeline');
});

test("isPromotedPost: signs of an ad in X's new client, whatever the language (l1)", () => {
  const ads = {
    'label linked to the advertiser': { group: '<a id="r1-social" href="/brand">???</a>' },
    'link next to the More button': { group: '<a href="/brand">???</a>' },
    'label of an earlier build': { group: '<span id="r1-promoted">???</span>' },
    'boosted by someone': { above: '<span><svg data-icon="icon-rocket"></svg>???</span>' },
    'boosted, opens details': { above: '<button><svg data-icon="icon-rocket"></svg>???</button>' },
    'click id in the card link': {
      card: '<a href="https://t.co/x?twclid=2-abc" target="_blank">example.com</a>',
    },
  };
  for (const [name, parts] of Object.entries(ads)) {
    assert.deepEqual(promoted(newPost(parts)), [true, 'l1'], name);
  }
  // No advertiser to link to: a plain label, found by its text.
  const plain = { group: '<span id="r1-social">Реклама</span>' };
  assert.deepEqual(promoted(newPost(plain)), [true, 'l2']);
});

test("isPromotedPost: ordinary posts of X's new client", () => {
  const icon = name => `<svg data-icon="${name}"></svg>`;
  const posts = {
    plain: {},
    repost: {
      above: `<div id="r1-social">${icon('icon-repost-fill')}<a href="/bob">Bob reposted</a></div>`,
    },
    pinned: { above: `<span id="r1-social">${icon('icon-pin-fill')}Pinned</span>` },
    'own post with a Boost link': {
      group: '<a href="/alice/status/1/quick_promote_web/targeting">Boost</a>',
    },
    'link in the card': { card: '<a href="https://t.co/x" target="_blank">From example.com</a>' },
    'author called Ad': { name: 'Ad' },
    'text is Ad': { text: 'Ad' },
    'card says Ad': { card: '<div>Ad</div>' },
    'rocket in the text': { text: `<span>${icon('icon-rocket')}</span>` },
  };
  for (const [name, parts] of Object.entries(posts)) {
    assert.deepEqual(promoted(newPost(parts)), [false, undefined], name);
  }
});

test('isPromotedPost: "Ad" anywhere but in the header label does not make a post an ad', () => {
  const posts = {
    'tweet text': { text: 'Ad' },
    'author name': { name: 'Реклама' },
    'reposted by': { header: '<div data-testid="socialContext"><span>Ad</span></div>' },
    'link in the header': { header: '<a href="/i/communities/1"><span>Ad</span></a>' },
    'button in the header': { header: '<button><span>Quảng cáo</span></button>' },
    'longer header text': { header: '<div>Ad <b>astra</b></div>' },
    quote: { after: '<div role="link" tabindex="0"><span>Ad</span><div lang="en">Ad</div></div>' },
    card: { after: '<div data-testid="card.wrapper"><span>Ad</span></div>' },
    'our own block': { after: '<div class="tta-translation"><span>Ad</span></div>' },
    'our own block above the text': {
      header: '<div class="tta-translation"><span>Реклама</span></div>',
    },
  };
  for (const [name, parts] of Object.entries(posts)) {
    assert.deepEqual(promoted(classicPost(parts)), [false, undefined], name);
  }
  // A post without text: the media or the action bar ends the header.
  const photo =
    '<article><div data-testid="tweetPhoto"><img alt=""></div><span>Ad</span></article>';
  assert.deepEqual(promoted(photo), [false, undefined], 'after a photo');
  // Text without its testid is still recognised by lang.
  const bare = '<article><a href="/alice">Alice</a><div dir="auto" lang="en">Ad</div></article>';
  assert.deepEqual(promoted(bare), [false, undefined], 'renamed testid');
});

test('isPromotedPost: a post we have marked is judged by its content, not by our class', () => {
  const marked = label => `<article class="tta-ad-blocked"><div>${label}</div><p>Hi</p></article>`;
  assert.deepEqual(promoted(marked('Ad')), [true, 'l2']);
  assert.deepEqual(promoted(marked('Hello')), [false, undefined]);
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

test('findPromotedContainers: the added node itself may be the marker', () => {
  const { env, S } = setup('<article id="a"><i id="m" data-ad="true"></i></article>');
  assert.deepEqual(
    [...S.findPromotedContainers(env.document.getElementById('m'))].map(el => el.id),
    ['a'],
  );
  env.close();
});

test('findPostArticles returns every post; an article inside a post is not another post', () => {
  const { env, S } = setup(`
    <article id="a"><p id="in-a"></p></article>
    <div id="box"><article id="repost"><article><p id="in-repost"></p></article></article></div>`);
  const posts = root => [...S.findPostArticles(root)].map(el => el.id);
  const $ = id => env.document.getElementById(id);
  assert.deepEqual(posts(env.document), ['a', 'repost']);
  assert.deepEqual(posts($('box')), ['repost']);
  // From inside a post: that post only.
  assert.deepEqual(posts($('in-a')), ['a']);
  assert.deepEqual(posts($('in-repost')), ['repost']);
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

test("findProfileHeader: the handle in X's own spelling; heading of X's new client (l2)", () => {
  const { env, S, levelOf } = setup(
    `<h1>Home</h1>
     <div class="@container px-4 [--profile-avatar-size:clamp(48px,25cqw,136px)]">
       <a href="/NASA/photo"><img alt=""></a><h1>NASA Agency</h1><span>@NASA</span>
     </div>`,
    'https://x.com/nasa',
  );
  assert.deepEqual({ ...S.findProfileHeader() }, { name: 'NASA Agency', handle: 'NASA' });
  assert.equal(levelOf('profileName'), 'l2');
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

test("profile lookups skip other people's avatars, counts and bios", () => {
  const img = (id, handle) =>
    `<div data-testid="UserAvatar-Container-${handle}"><img id="${id}" src="https://pbs.twimg.com/profile_images/${id}.jpg"></div>`;
  const viewer = `<header role="banner">${img('viewer', 'me')}</header>`;
  const hoverCard = `<div data-testid="HoverCard">${img('hover', 'bob')}
    <div data-testid="UserDescription">Bob's bio</div>
    <a href="/bob/verified_followers">9M Followers</a><a href="/bob/following">1 Following</a></div>`;
  let { env, S } = setup(viewer + hoverCard + img('own', 'alice'));
  assert.equal(S.findProfileAvatar('alice').id, 'own');
  env.close();
  ({ env, S } = setup(viewer + hoverCard));
  assert.equal(S.findProfileAvatar('alice'), null);
  assert.equal(S.findProfileBio(), null);
  assert.equal(S.findFollowersLink('alice'), null);
  assert.equal(S.findFollowingLink('alice'), null);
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

test('isProfileHeaderReady: whose header is on the page, without selector health records', () => {
  const userName = (name, handle) =>
    `<div data-testid="UserName"><div dir="ltr"><span>${name}</span></div><div><span>${handle}</span></div></div>`;
  const cases = [
    // [what is on the page, page HTML, handle in the URL, owner, counts]
    ['own header', userName('Alice', '@alice'), 'alice', true, false],
    ['own header, other letter case', userName('Alice', '@Alice'), 'aLICE', true, false],
    ['previous profile', userName('Alice', '@alice'), 'bob', false, false],
    ['display name that looks like a handle', userName('@bob', '@alice'), 'bob', false, false],
    ['the same for its real owner', userName('@bob', '@alice'), 'alice', true, false],
    [
      'previous profile, hover card of the next one',
      userName('Alice', '@alice') +
        '<div data-testid="HoverCard"><a href="/bob/following">1</a></div>',
      'bob',
      false,
      false,
    ],
    ['no testid text: own links', '<a href="/alice/following">1</a>', 'alice', true, true],
    ['no testid text: links of others', '<a href="/alice/following">1</a>', 'bob', false, false],
    [
      'no testid text: a mention is not a header',
      '<a href="/bob">@bob</a><a href="/alice/photo"></a>',
      'bob',
      false,
      false,
    ],
    [
      'hover card on another page',
      '<main><article></article></main><div><a href="/bob/following">1</a></div>',
      'bob',
      false,
      false,
    ],
    [
      'tabs of a follower list',
      '<nav><div role="tablist"><a href="/bob/followers">Followers</a></div></nav>',
      'bob',
      false,
      false,
    ],
    ['nothing yet', '', 'alice', false, false],
  ];
  for (const [what, body, handle, owner, counts] of cases) {
    const { env, S } = setup(body);
    assert.deepEqual({ ...S.isProfileHeaderReady(handle) }, { owner, counts }, what);
    assert.deepEqual(Object.keys(S._getHealth()), [], what);
    env.close();
  }
});
