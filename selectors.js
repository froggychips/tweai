// === TweAI DOM selectors ===
//
// X (Twitter) often renames data-testid attributes. Each function here
// tries several strategies in order of decreasing reliability:
//   1) data-testid — the most precise and stable for long stretches, but breaks on
//      X redesigns.
//   2) semantic selectors (ARIA / lang / dir) — break less often, but are noisier.
//   3) structural — the last line of defense, may return garbage.
//
// Each successful branch increments a counter in chrome.storage.local.
// If level 1 fails often (e.g. >30% of recent calls), that's a
// signal that X changed its DOM and the extension needs an update — see /docs/TROUBLESHOOTING.md.
//
// Loaded before content_script.js (see manifest content_scripts.js order).

(() => {
  // All content scripts of the extension share one isolated world, and both
  // manifest entries list this file. Keep the first instance so its health
  // buffer is not replaced (and its storage flush not overwritten) by a second.
  if (window.TTASelectors) return;

  const HEALTH_KEY = 'tta_selector_health';
  const HEALTH_BUFFER = 200; // ring buffer last N attempts per selector

  // Local in-memory ring buffer; flushed to storage on a timer so we don't
  // hammer chrome.storage.local.set on every querySelector.
  const localBuffer = {};
  let flushTimer = null;
  const scheduleFlush = () => {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      try {
        chrome.storage?.local?.set({ [HEALTH_KEY]: localBuffer });
      } catch {}
    }, 2000);
  };

  function record(name, level) {
    const slot = localBuffer[name] || (localBuffer[name] = { l1: 0, l2: 0, l3: 0, miss: 0, n: 0 });
    slot[level] = (slot[level] || 0) + 1;
    slot.n = (slot.n || 0) + 1;
    if (slot.n > HEALTH_BUFFER) {
      // Reset the ring buffer when it overflows — keep only recent entries.
      for (const k of Object.keys(slot)) slot[k] = 0;
    }
    scheduleFlush();
  }

  // Utilities
  const $ = (root, sel) => (root || document).querySelector(sel);
  const $$ = (root, sel) => Array.from((root || document).querySelectorAll(sel));

  // TweAI's own UI sits inside X's markup and has a text field of its own (the prompt).
  // Lookups of X's fields and buttons skip it.
  const OWN_UI = '.tta-translation, .tta-compose-line';
  const $$x = (root, sel) => $$(root, sel).filter(el => !el.closest(OWN_UI));

  // The text node of a post: X's testid, else what the lang attribute sits on.
  const TEXT_BY_TESTID = '[data-testid="tweetText"]';
  const TEXT_BY_LANG = 'div[dir="auto"][lang], span[dir="auto"][lang]';

  // Whether X's markup is one we know: this post has a familiar author block, or some post on
  // the page has a familiar text node. If so, a post without one is a photo or a video
  // without a caption.
  const isKnownMarkup = article =>
    Boolean(
      $(article, '[data-testid="User-Name"], [id$="-author"]') ||
      $(document, `article :is(${TEXT_BY_TESTID}, ${TEXT_BY_LANG})`),
    );

  // Tweet text inside <article>; '' for a post without text.
  function findTweetText(article) {
    if (!article) return '';
    // Level 1: data-testid
    let nodes = $$(article, TEXT_BY_TESTID);
    if (nodes.length) {
      record('tweetText', 'l1');
      return nodes
        .map(n => n.innerText.trim())
        .join('\n')
        .trim();
    }
    // Level 2: semantics — div[dir="auto"][lang]
    nodes = $$(article, TEXT_BY_LANG);
    if (nodes.length) {
      record('tweetText', 'l2');
      return nodes
        .map(n => n.innerText.trim())
        .join('\n')
        .trim();
    }
    // Nothing to read, and not a miss: the guess below would return the name and the date.
    if (isKnownMarkup(article)) return '';
    // First block with text: X puts the empty avatar column / socialContext first.
    const fallback = $$(article, 'article > div > div > div').find(n => n.innerText?.trim());
    if (fallback?.innerText) {
      record('tweetText', 'l3');
      return fallback.innerText.trim();
    }
    record('tweetText', 'miss');
    return '';
  }

  // Anchor node for attaching UI on top of a tweet.
  function findTweetAnchor(article) {
    return $(article, TEXT_BY_TESTID) || $(article, TEXT_BY_LANG) || article;
  }

  // Link to the author's profile (href of the form /handle).
  function findAuthorLink(article) {
    let el = $(article, '[data-testid="User-Name"] a[href*="/"]');
    if (el) {
      record('authorLink', 'l1');
      return el;
    }
    el = $(article, 'a[role="link"][href^="/"]');
    if (el) {
      record('authorLink', 'l2');
      return el;
    }
    record('authorLink', 'miss');
    return null;
  }

  // Account switcher button in the side nav.
  function findAccountSwitcher() {
    let el = $(document, '[data-testid="SideNav_AccountSwitcher_Button"]');
    if (el) {
      record('accountSwitcher', 'l1');
      return el;
    }
    el = $(document, 'button[aria-label*="ccount"]');
    if (el) {
      record('accountSwitcher', 'l2');
      return el;
    }
    record('accountSwitcher', 'miss');
    return null;
  }

  // Link to your own profile in the side nav (to determine the active handle).
  function findProfileLink() {
    let el = $(document, '[data-testid="AppTabBar_Profile_Link"]');
    if (el) {
      record('profileLink', 'l1');
      return el;
    }
    el = $(document, 'a[href^="/"][aria-label*="rofile"]');
    if (el) {
      record('profileLink', 'l2');
      return el;
    }
    record('profileLink', 'miss');
    return null;
  }

  // X's post composer, by level.
  const COMPOSE_BOX = [
    // X puts the testid on the contenteditable itself (role="textbox"); older markup
    // has the textbox inside a wrapper with the testid. Both count as level 1.
    [
      'l1',
      '[data-testid="tweetTextarea_0"][role="textbox"], [data-testid="tweetTextarea_0"] div[role="textbox"]',
    ],
    ['l2', 'div[role="textbox"]'],
    ['l3', 'textarea'],
  ];

  function composeBoxIn(root) {
    for (const [level, sel] of COMPOSE_BOX) {
      const [box] = $$x(root, sel);
      if (box) return { box, level };
    }
    return null;
  }

  // Post composer box inside `root` or anywhere on the page.
  function findComposeBox(root) {
    const found = composeBoxIn(root);
    record('composeBox', found ? found.level : 'miss');
    return found ? found.box : null;
  }

  // X's own reply button of a post. No structural level: a guess could press Like or Repost.
  function findReplyButton(article) {
    let [el] = $$x(article, '[data-testid="reply"]');
    if (el) {
      record('replyButton', 'l1');
      return el;
    }
    // X's new client names its icons. If the one we need is not there, the first button of
    // the bar may well be Repost, so nothing is pressed.
    const icons = $$x(article, 'button [data-icon], button use[href^="#icon-"]');
    if (icons.length) {
      el = icons.find(icon => icon.matches('[data-icon="icon-reply"], [href="#icon-reply"]'));
      el = el?.closest('button');
    } else {
      // The action bar is the last ARIA group of a post, reply is the first button in it.
      const bar = $$x(article, '[role="group"]').pop();
      el = bar && $(bar, 'button, [role="button"]');
    }
    if (el) {
      record('replyButton', 'l2');
      return el;
    }
    record('replyButton', 'miss');
    return null;
  }

  // True for the post a status page is about: its permalink (the link around the date) is
  // the address of the page. X keeps an inline reply box under that post only.
  function isFocalPost(article) {
    const statusId = path => path.match(/\/status\/(\d+)/)?.[1];
    const id = statusId(location.pathname);
    return (
      Boolean(id) &&
      $$(article, 'a[href*="/status/"] time').some(
        time => statusId(hrefOf(time.closest('a'))) === id,
      )
    );
  }

  // Lookup of the field where a reply to `article` is typed. Create it before pressing X's
  // reply button — the click changes the URL and opens a dialog — then poll the returned
  // function. In this order it takes the composer of:
  //   1) a dialog that was not there before, or the reply dialog the post itself is shown in;
  //   2) the place X has moved the cursor to;
  //   3) with `settled` (no dialog came) the inline reply box of the post's own status page.
  // Any other composer in the page column starts a new post ("What's happening" on the home
  // page) or answers another one, so it is never returned. Misses are normal while polling:
  // only the `last` one is recorded.
  function replyBoxLookup(article) {
    const dialogs = () => $$(document, '[role="dialog"]').reverse();
    const before = new Set(dialogs());
    // X's reply dialog shows just the post it answers; the photo viewer lists replies too.
    const own = article.closest('[role="dialog"]');
    if (own && $$(own, 'article').length === 1) before.delete(own);
    const inline = isFocalPost(article) ? article.closest('[role="dialog"], main') : null;

    return ({ settled = false, last = false } = {}) => {
      const hosts = dialogs().filter(d => !before.has(d));
      // Level 1 only: by ARIA alone a message box looks the same.
      const focused = document.activeElement?.closest('[data-testid="tweetTextarea_0"]');
      if (focused && (inline?.contains(focused) || !focused.closest('main, [role="dialog"]')))
        hosts.push(focused.parentElement);
      if (settled && inline) hosts.push(inline);
      const host = hosts.find(h => composeBoxIn(h));
      if (host) return findComposeBox(host);
      if (last) record('composeBox', 'miss');
      return null;
    };
  }

  // DM composer.
  function findDmComposers(root) {
    const r = root || document;
    let list = $$x(r, '[data-testid="dmComposerTextInput"]');
    if (list.length) {
      record('dmComposer', 'l1');
      return list;
    }
    // On X the dm-input is sometimes a plain textarea inside aria-label="Type a message"
    list = $$x(
      r,
      '[aria-label*="essage" i] textarea, [aria-label*="essage" i] div[role="textbox"]',
    );
    if (list.length) {
      record('dmComposer', 'l2');
      return list;
    }
    record('dmComposer', 'miss');
    return [];
  }

  // --- Promoted posts (ad-blocker.js) ---

  // Explicit ad markers. Besides X's testid we accept data-promoted / data-ad,
  // which older X builds and some A/B variants have used.
  const PROMOTED_MARKERS =
    '[data-testid="promoted-badge"], [data-promoted="true"], [data-ad="true"]';

  // X's classic client wraps every ad in a tracking element. The same testid *inside*
  // a post means nothing: organic videos and follow buttons carry it too.
  const PROMOTED_WRAPPER = '[data-testid="placementTracking"]';

  // X's new web client has no testids. These signs are read off its own code
  // (abs.twimg.com/x-web, December 2026) and mean the same in every language.
  const PROMOTED_SIGNS = [
    'a[id$="-social"]', // "Ad", linked to the advertiser; reposts and pins put the id on a div / span
    '[id$="-promoted"]:not(:empty)', // the same label in slightly older builds
    'article > span [data-icon="icon-rocket"]', // "Boosted by ..."
    'article > button [data-icon="icon-rocket"]',
    '[id$="-attachments"] a[href*="twclid="]', // click id X adds to the links of an ad's card
  ].join(', ');

  // The word "Ad" in every interface language, copied from X's own string catalogs
  // (abs.twimg.com, December 2026). Take new ones from there too: X's wording often
  // differs from the dictionary ("Publicités", not "Publicité").
  const PROMOTED_LABELS = new Set(
    (
      'Ad|Реклама|Anuncio|Anúncio|Publicités|Anzeige|Annuncio|Reklam|Reklama|Advertentie|' +
      'Iklan|Quảng cáo|广告|廣告|広告|광고|विज्ञापन|الإعلان|โฆษณา|বিজ্ঞাপন|Anunci|Reklamy|Annonce|' +
      'Διαφήμιση|آگهی|Mainos|જાહેરાત|מודעה|Oglas|Hirdetés|ಜಾಹೀರಾತು|जाहिराती|Annonse|' +
      'Reclamă|Оглас|Annons|விளம்பரம்|اشتہار|' +
      // Labels of older X builds.
      'Promoted|Sponsored|Tanıtılan|Öne Çıkarılan'
    ).split('|'),
  );

  // Where the author's own content starts: the label always stands above it.
  const POST_BODY = [
    '[data-testid="tweetText"]',
    'div[dir="auto"][lang]',
    'span[dir="auto"][lang]',
    '[data-testid="tweetPhoto"]',
    '[data-testid="videoPlayer"]',
    '[data-testid="card.wrapper"]',
    '[id$="-text"]', // new client
    '[id$="-attachments"]',
    '[role="group"]', // the action bar
  ].join(', ');

  // Header parts whose text is not X's label: names, links, buttons, quotes, our own block.
  const NOT_A_LABEL =
    'a, button, [role="link"], [role="button"], [data-testid="User-Name"], [id$="-author"], ' +
    '[data-testid="socialContext"], [data-slot="embedded-tweet-frame"], .tta-translation';

  // The whole post an element belongs to: in the new client a repost is an article
  // inside an article.
  function outermostPost(el) {
    let post = null;
    for (let a = el.closest?.('article'); a; a = a.parentElement?.closest('article')) post = a;
    return post;
  }

  // New client: the label is a link to the advertiser right before the "More" button.
  function hasAdvertiserLink(article) {
    return $$(article, 'button use[href="#icon-more-dots-hor"]').some(icon => {
      const link = icon.closest('button').previousElementSibling;
      return Boolean(link?.matches('a[href]') && /^\/\w{1,20}$/.test(link.getAttribute('href')));
    });
  }

  // Looks for X's label in the post header only, so a post that says "Ad", an author
  // called "Ad" or a quoted ad never match.
  function hasPromotedLabel(article) {
    const body = $(article, POST_BODY);
    const texts = document.createTreeWalker(article, window.NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const node = texts.currentNode;
      const inHeader =
        !body || node.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (!inHeader) return false;
      const host = node.parentElement;
      if (!PROMOTED_LABELS.has(node.data.trim()) || textOf(host) !== node.data.trim()) continue;
      const excluded = host.closest(NOT_A_LABEL);
      // The post itself may sit inside a link: only what is within the article counts.
      if (!excluded || excluded === article || !article.contains(excluded)) return true;
    }
    return false;
  }

  // True when the post is an ad. Only hits are recorded: most posts are not
  // ads, so a miss here is the normal case, not a sign of a broken selector.
  //   1) X's markup, the same in every interface language
  //   2) the label in the post header
  //   3) a telling class name
  function isPromotedPost(article) {
    if (!article) return false;
    try {
      const wrapper = article.closest(PROMOTED_WRAPPER);
      const cell = article.closest('[data-testid="cellInnerDiv"]');
      if (
        article.getAttribute('data-testid') === 'promoted-tweet' ||
        (wrapper && (!cell || cell.contains(wrapper))) ||
        $(article, `${PROMOTED_MARKERS}, ${PROMOTED_SIGNS}`) ||
        hasAdvertiserLink(article)
      ) {
        record('promotedPost', 'l1');
        return true;
      }
      if (hasPromotedLabel(article)) {
        record('promotedPost', 'l2');
        return true;
      }
      // Our own classes (tta-ad-blocked) are not X's.
      const classes = String(article.className || '').replace(/\btta-\S+/g, '');
      if (/\bpromoted\b|\bad\b/i.test(classes)) {
        record('promotedPost', 'l3');
        return true;
      }
    } catch {}
    return false;
  }

  // Timeline posts for the ad blocker: the post `root` belongs to, else the posts inside it.
  function findPostArticles(root) {
    const own = outermostPost(root);
    return own ? [own] : $$(root, 'article').filter(a => outermostPost(a) === a);
  }

  // Containers of every explicit ad marker in `root`: the post, the timeline
  // cell or an ARIA article, whichever is found first.
  function findPromotedContainers(root) {
    const hosts = [];
    const markers = $$(root, PROMOTED_MARKERS);
    if (root.matches?.(PROMOTED_MARKERS)) markers.unshift(root);
    for (const marker of markers) {
      let host = outermostPost(marker);
      if (host) record('promotedContainer', 'l1');
      else if ((host = marker.closest('div[data-testid="cellInnerDiv"]'))) {
        record('promotedContainer', 'l2');
      } else if ((host = marker.closest('div[role="article"]'))) {
        record('promotedContainer', 'l3');
      } else record('promotedContainer', 'miss');
      if (host) hosts.push(host);
    }
    return hosts;
  }

  // --- Profile header (profile-scraper.js) ---

  const textOf = el => (el ? (el.textContent || '').trim() : '');
  const hrefOf = a => a.getAttribute('href') || '';
  const allLinks = () => $$(document, 'a[role="link"], a');

  // X's new web client has no testids: its profile header is the block that sizes the avatar.
  const PROFILE_HEADER = '[class*="--profile-avatar-size:"]';
  // Places that show other people: the viewer's own menu, hover cards, suggestions, posts.
  // Links, pictures and bios found there do not describe the profile owner.
  const OTHER_PEOPLE =
    'nav, aside, article, [role="banner"], [role="tablist"], [data-testid="HoverCard"], ' +
    '[data-testid="UserCell"], [data-testid="sidebarColumn"]';
  const isOwnersPart = el => !el.closest(OTHER_PEOPLE);

  // The owner's handle in X's own spelling when the header on the page belongs to
  // `handle`, else null. On an in-app navigation X changes the URL first and redraws
  // the header later: until then the page still shows the previous profile.
  function profileOwner(handle) {
    const same = name => name.toLowerCase() === handle.toLowerCase();
    const userName = $(document, '[data-testid="UserName"]');
    // "@handle" is the last such line: a display name may look like a handle too.
    const shown = userName
      ? $$(userName, '*')
          .map(textOf)
          .filter(t => /^@\w{1,20}$/.test(t))
          .pop()
      : null;
    if (shown) return same(shown.slice(1)) ? shown.slice(1) : null;

    // No "@handle" to read: go by the links to the owner's photo and follower lists.
    const area = [PROFILE_HEADER, 'main', 'body'].find(sel => $(document, sel));
    for (const a of $$(document, `${area} a[href]`)) {
      const [, name] =
        hrefOf(a).match(/\/(\w{1,20})\/(?:photo|following|followers|verified_followers)$/) || [];
      if (name && same(name) && isOwnersPart(a)) return name;
    }
    return null;
  }

  // Handle and display name of the profile owner. The handle comes from the URL, which
  // identifies the page whatever X's markup is; the header only corrects its letter case.
  function findProfileHeader(handle) {
    const fromUrl = (location.pathname || '/').split('/').filter(Boolean)[0] || '';
    const wanted = handle || fromUrl.replace(/^@+/, '');
    let name = textOf($(document, '[data-testid="UserName"] div[dir="ltr"] span'));
    if (name) {
      record('profileName', 'l1');
    } else if (
      (name = textOf(
        $(document, `${PROFILE_HEADER} h1`) ||
          $(document, '[data-testid="UserName"] span, h1, [role="heading"]'),
      ))
    ) {
      record('profileName', 'l2');
    } else {
      record('profileName', 'miss');
    }
    return { name, handle: profileOwner(wanted) || wanted };
  }

  // Followers link in the profile header (its text carries the count).
  function findFollowersLink(handle) {
    const items = $(document, '[data-testid="UserProfileHeader_Items"]');
    let el = items
      ? $(items, `a[href="/${handle}/verified_followers"], a[href="/${handle}/followers"]`)
      : null;
    if (el) {
      record('followersLink', 'l1');
      return el;
    }
    const links = allLinks();
    el =
      links.find(a => hrefOf(a).endsWith(`/${handle}/verified_followers`)) ||
      links.find(a => hrefOf(a).endsWith(`/${handle}/followers`));
    if (el) {
      record('followersLink', 'l2');
      return el;
    }
    el = links.find(a => /followers/i.test(textOf(a)) && isOwnersPart(a));
    if (el) {
      record('followersLink', 'l3');
      return el;
    }
    record('followersLink', 'miss');
    return null;
  }

  // Following link in the profile header (its text carries the count).
  function findFollowingLink(handle) {
    const items = $(document, '[data-testid="UserProfileHeader_Items"]');
    let el = items ? $(items, `a[href="/${handle}/following"]`) : null;
    if (el) {
      record('followingLink', 'l1');
      return el;
    }
    const links = allLinks();
    el = links.find(a => hrefOf(a).endsWith(`/${handle}/following`));
    if (el) {
      record('followingLink', 'l2');
      return el;
    }
    el = links.find(a => /following/i.test(textOf(a)) && isOwnersPart(a));
    if (el) {
      record('followingLink', 'l3');
      return el;
    }
    record('followingLink', 'miss');
    return null;
  }

  // Profile avatar <img>. X tags every avatar with its owner's handle, and the first
  // one on the page is usually the viewer's own.
  function findProfileAvatar(handle) {
    let el = $$(document, `[data-testid="UserAvatar-Container-${handle}"] img`).find(isOwnersPart);
    if (el) {
      record('profileAvatar', 'l1');
      return el;
    }
    el = $(document, `a[href="/${handle}/photo"] img`);
    if (el?.src) {
      record('profileAvatar', 'l2');
      return el;
    }
    el = $$(document, 'img[src*="pbs.twimg.com/profile_images/"]').find(
      img => isOwnersPart(img) && !img.closest('[data-testid^="UserAvatar-Container-"]'),
    );
    if (el) {
      record('profileAvatar', 'l3');
      return el;
    }
    record('profileAvatar', 'miss');
    return null;
  }

  // Profile bio text without X's trailing "View more". No fallback level on
  // purpose: the bio has no ARIA hook, and a structural guess would feed random
  // page text into the AI context. The MCP gateway fills the gap on a miss.
  function findProfileBio() {
    const el = $$(document, '[data-testid="UserDescription"]').find(isOwnersPart);
    if (!el) {
      record('profileBio', 'miss');
      return null;
    }
    record('profileBio', 'l1');
    return (
      textOf(el)
        .replace(/\s*View more\s*$/i, '')
        .trim() || null
    );
  }

  // Readiness probe polled while the profile renders: does the header on the page belong
  // to `handle`, and are the follower links there? Not recorded: it runs many times and
  // would drown the health counters in expected misses.
  function isProfileHeaderReady(handle) {
    const owner = profileOwner(handle);
    const counts = `a[href="/${owner}/following"], a[href="/${owner}/verified_followers"], a[href="/${owner}/followers"]`;
    return { owner: Boolean(owner), counts: Boolean(owner && $(document, counts)) };
  }

  window.TTASelectors = {
    findTweetText,
    findTweetAnchor,
    findAuthorLink,
    findAccountSwitcher,
    findProfileLink,
    findComposeBox,
    findReplyButton,
    replyBoxLookup,
    findDmComposers,
    isPromotedPost,
    findPostArticles,
    findPromotedContainers,
    findProfileHeader,
    findFollowersLink,
    findFollowingLink,
    findProfileAvatar,
    findProfileBio,
    isProfileHeaderReady,
    // For diagnostics: current snapshot of the ring buffers.
    _getHealth: () => JSON.parse(JSON.stringify(localBuffer)),
  };
})();
