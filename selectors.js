// === TweAI DOM selectors ===
//
// X (Twitter) часто переименовывает data-testid атрибуты. Каждая функция здесь
// пробует несколько стратегий по убыванию надёжности:
//   1) data-testid — самый точный и долгое время стабильный, но ломается при
//      редизайнах X.
//   2) семантические селекторы (ARIA / lang / dir) — реже ломаются, но шумнее.
//   3) структурные — последний рубеж, может вернуть мусор.
//
// Каждая успешная ветка инкрементирует счётчик в chrome.storage.local.
// Если уровень 1 проваливается часто (например, >30% последних вызовов), это
// сигнал что X сменил DOM и расширение нужно обновить — см. /docs/TROUBLESHOOTING.md.
//
// Загружается перед content_script.js (см. manifest content_scripts.js order).

(() => {
  // All content scripts of the extension share one isolated world, and both
  // manifest entries list this file. Keep the first instance so its health
  // buffer is not replaced (and its storage flush not overwritten) by a second.
  if (window.TTASelectors) return;

  const HEALTH_KEY = 'tta_selector_health';
  const HEALTH_BUFFER = 200; // ring buffer last N attempts per selector

  // Local in-memory ring buffer; flushed на storage по таймеру, чтобы не
  // лупить chrome.storage.local.set на каждый querySelector.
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
      // Reset ring buffer когда переполняется — храним только свежие.
      for (const k of Object.keys(slot)) slot[k] = 0;
    }
    scheduleFlush();
  }

  // Утилиты
  const $ = (root, sel) => (root || document).querySelector(sel);
  const $$ = (root, sel) => Array.from((root || document).querySelectorAll(sel));

  // Текст твита внутри <article>.
  function findTweetText(article) {
    if (!article) return '';
    // Уровень 1: data-testid
    let nodes = $$(article, '[data-testid="tweetText"]');
    if (nodes.length) {
      record('tweetText', 'l1');
      return nodes
        .map(n => n.innerText.trim())
        .join('\n')
        .trim();
    }
    // Уровень 2: семантика — div[dir="auto"][lang]
    nodes = $$(article, 'div[dir="auto"][lang], span[dir="auto"][lang]');
    if (nodes.length) {
      record('tweetText', 'l2');
      return nodes
        .map(n => n.innerText.trim())
        .join('\n')
        .trim();
    }
    // First block with text: X puts the empty avatar column / socialContext first.
    const fallback = $$(article, 'article > div > div > div').find(n => n.innerText?.trim());
    if (fallback?.innerText) {
      record('tweetText', 'l3');
      return fallback.innerText.trim();
    }
    record('tweetText', 'miss');
    return '';
  }

  // Анкор-нода для крепления UI поверх твита.
  function findTweetAnchor(article) {
    return (
      $(article, '[data-testid="tweetText"]') ||
      $(article, 'div[dir="auto"][lang], span[dir="auto"][lang]') ||
      article
    );
  }

  // Ссылка на профиль автора (href вида /handle).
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

  // Кнопка-переключатель аккаунта в side nav.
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

  // Ссылка на свой профиль в side nav (для определения активного handle).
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

  // Reply composer box внутри статьи или глобально.
  function findComposeBox(root) {
    const r = root || document;
    // X puts the testid on the contenteditable itself (role="textbox"); older markup
    // has the textbox inside a wrapper with the testid. Both count as level 1.
    let el = $(
      r,
      '[data-testid="tweetTextarea_0"][role="textbox"], [data-testid="tweetTextarea_0"] div[role="textbox"]',
    );
    if (el) {
      record('composeBox', 'l1');
      return el;
    }
    el = $(r, 'div[role="textbox"]');
    if (el) {
      record('composeBox', 'l2');
      return el;
    }
    el = $(r, 'textarea');
    if (el) {
      record('composeBox', 'l3');
      return el;
    }
    record('composeBox', 'miss');
    return null;
  }

  // DM composer.
  function findDmComposers(root) {
    const r = root || document;
    let list = $$(r, '[data-testid="dmComposerTextInput"]');
    if (list.length) {
      record('dmComposer', 'l1');
      return list;
    }
    // У X иногда dm-input — обычный textarea внутри aria-label="Type a message"
    list = $$(r, '[aria-label*="essage" i] textarea, [aria-label*="essage" i] div[role="textbox"]');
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
  // Localized "Ad" / "Promoted" labels that X renders as a bare <span>.
  const PROMOTED_LABELS = new Set([
    'Ad',
    'Reklam',
    'Sponsored',
    'Promoted',
    'Tanıtılan',
    'Öne Çıkarılan',
  ]);

  // True when the post is an ad. Only hits are recorded: most posts are not
  // ads, so a miss here is the normal case, not a sign of a broken selector.
  function isPromotedPost(article) {
    if (!article) return false;
    try {
      if (
        article.getAttribute('data-testid') === 'promoted-tweet' ||
        $(article, PROMOTED_MARKERS)
      ) {
        record('promotedPost', 'l1');
        return true;
      }
      for (const span of $$(article, 'span')) {
        if (PROMOTED_LABELS.has((span.textContent || '').trim())) {
          record('promotedPost', 'l2');
          return true;
        }
      }
      if (/\bpromoted\b|\bad\b/i.test(String(article.className || ''))) {
        record('promotedPost', 'l3');
        return true;
      }
    } catch {}
    return false;
  }

  // Timeline posts the ad blocker inspects.
  function findPostArticles(root) {
    return $$(root, 'article');
  }

  // Containers of every explicit ad marker on the page: the post, the timeline
  // cell or an ARIA article, whichever is found first.
  function findPromotedContainers(root) {
    const hosts = [];
    for (const marker of $$(root, PROMOTED_MARKERS)) {
      let host = marker.closest('article');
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

  // Handle and display name of the profile owner. The handle comes from the
  // URL: it identifies the page and does not depend on X's markup.
  function findProfileHeader() {
    const parts = (location.pathname || '/').split('/').filter(Boolean);
    const handle = (parts[0] || '').replace(/^@+/, '');
    let name = textOf($(document, '[data-testid="UserName"] div[dir="ltr"] span'));
    if (name) {
      record('profileName', 'l1');
    } else if (
      (name = textOf($(document, '[data-testid="UserName"] span, h1, [role="heading"]')))
    ) {
      record('profileName', 'l2');
    } else {
      record('profileName', 'miss');
    }
    return { name, handle };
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
    el = links.find(a => /followers/i.test(textOf(a)));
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
    el = links.find(a => /following/i.test(textOf(a)));
    if (el) {
      record('followingLink', 'l3');
      return el;
    }
    record('followingLink', 'miss');
    return null;
  }

  // Profile avatar <img>.
  function findProfileAvatar(handle) {
    let el = $(document, '[data-testid^="UserAvatar-Container-"] img');
    if (el) {
      record('profileAvatar', 'l1');
      return el;
    }
    el = $(document, `a[href="/${handle}/photo"] img`);
    if (el?.src) {
      record('profileAvatar', 'l2');
      return el;
    }
    el = $(document, 'img[src*="pbs.twimg.com/profile_images/"]');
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
    const el = $(document, '[data-testid="UserDescription"]');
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

  // Readiness probe polled while the profile renders. Not recorded: it runs on
  // every mutation and would drown the health counters in expected misses.
  function isProfileHeaderReady(handle) {
    const counts = `a[href="/${handle}/following"], a[href="/${handle}/verified_followers"], a[href="/${handle}/followers"]`;
    return {
      name: Boolean($(document, '[data-testid="UserName"]')),
      counts: Boolean($(document, counts)),
    };
  }

  window.TTASelectors = {
    findTweetText,
    findTweetAnchor,
    findAuthorLink,
    findAccountSwitcher,
    findProfileLink,
    findComposeBox,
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
    // Для диагностики: текущий снапшот ring-buffer'ов.
    _getHealth: () => JSON.parse(JSON.stringify(localBuffer)),
  };
})();
