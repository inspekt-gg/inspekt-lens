// extension/sites/dmarket.js: the DMarket adapter (dmarket.com).
//
// Loaded in both worlds: a MAIN-world content script (manifest.json), where
// the tap is read, and an import by content/isolated.js, where pages(),
// findCards() and detailMount() are. The contract is the comment at the top of
// content/adapter-api.js.
//
// What DMarket gives us (observed 9 October 2026, Angular, signed out):
//   - offers arrive as fetch JSON from
//     GET https://api.dmarket.com/exchange/v1/market/items/v2?...&currency=USD,
//     as { offers: [...], pageToken, total }, on /ingame-items/item-list/
//     csgo-skins and on a /csgo-skins/product-card/<slug>/<wear> page (the
//     same list, filtered by treeFilters=itemSlug[]=...,exterior[]=...).
//   - THERE IS NO INSPECT LINK. An offer carries its market name (`title`),
//     cs2.floatValue (a string), cs2.paintSeed, cs2.phase ('phase-4'),
//     cs2.category ('stattrak™', 'souvenir', '★', 'normal'), cs2.fadePercent,
//     priceCents in the request's currency, and the stickers and charm as
//     { name, image, slot } with no sticker id. So an item is identified by
//     name, float and pattern; the finish comes from the catalog by name (and
//     phase), the definition and paint indexes are not sent. The stickers and
//     the charm are not drawn: lib/params.js needs a sticker's definition
//     index and DMarket sends only its name.
//   - the grid's cards are dm-exchange-market-asset-item elements and the
//     offer's id is the id attribute of the card's first div, so a card is
//     matched to its offer by that id. A click on a card selects it for
//     the cart; the pill stops its own clicks.
//   - the item's own view is a cdk dialog (#exchange-product-card-dialog)
//     opened from the card's "asset action" button. The URL does not change
//     and no request is made: it shows the offer's float and pattern as text,
//     and nothing in the DOM names the offer. The MAIN world knows each offer's
//     float and pattern, so the isolated side asks it which offer a dialog
//     shows, through a DOM event (ASK) and a data attribute read and removed in
//     the same synchronous call (adapter-api.js askMain), as sites/tradeit.js does.
//   - no Content-Security-Policy that stops a data: picture (checked on the
//     document response, 9 October 2026).
//
// No chrome.* here, no DOM or network work at load, and no call to DMarket's
// API: the tap only reads responses the page asked for.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.defineAdapter) return;

  const ITEMS = /^\/exchange\/v1\/market\/items\/v2\/?$/;
  const ASK = 'inspekt-lens:ask-dmarket';
  const LISTS = /^\/(?:[a-z]{2}\/)?(?:ingame-items\/item-list\/csgo-skins|csgo-skins\/product-card\/)/;
  const DIALOG = '#exchange-product-card-dialog';

  // 'float|seed' to the offers that show it (MAIN world). Two offers can share
  // both; the dialog also gives the title, which narrows it.
  const byShown = new Map();

  const shownKey = (float, seed) => {
    const f = Number(float);
    const s = Number(seed);
    return Number.isFinite(f) && Number.isFinite(s) ? `${f}|${s}` : null;
  };

  function rowToItem(o, currency) {
    const cs2 = o && typeof o === 'object' ? o.cs2 : null;
    if (!cs2 || typeof cs2 !== 'object' || !o.offerId) return null;
    const title = String(o.title ?? '');
    const category = String(cs2.category ?? '').toLowerCase();
    const price = Number.isInteger(o.priceCents) ? o.priceCents : null;
    return {
      listingId: String(o.offerId),
      paintSeed: cs2.paintSeed,
      float: cs2.floatValue,
      stattrak: category.startsWith('stattrak') || /(^|\s)StatTrak/.test(title),
      souvenir: category === 'souvenir' || title.startsWith('Souvenir '),
      // Stickers and the charm are named with no id: not drawn.
      phase: cs2.phase ?? null,
      marketHashName: title,
      iconUrl: o.image ?? '',
      price,
      currency: price === null ? null : currency,
      fade: Number.isFinite(cs2.fadePercent) ? cs2.fadePercent : null,
    };
  }

  L.defineAdapter({
    name: 'dmarket',
    hosts: ['dmarket.com', 'www.dmarket.com'],

    // The market list and a skin's own product-card page, which lists the same
    // offers filtered to that skin.
    pages(url) {
      return LISTS.test(url.pathname);
    },

    // extension-compare: the offer lists, where every card is one exact item.
    comparePages(url) {
      return LISTS.test(url.pathname);
    },

    // Measured 8 October 2026 signed out: a header 64 px tall at the top of an app
    // shell that scrolls its lists inside (the CS2 menu ends at 219; the right
    // buttons start at 722 at 1280 wide and 882 at 1440), a row of category
    // buttons under it from x 80, and a rail of Market and Trade links down the
    // left to x 63. The header's middle is empty from 1400 px wide up.
    compareInset: { header: 64, centreTop: 15, centreMinWidth: 1400, left: 76 },

    tap: {
      match(url, method) {
        return method === 'GET' && /(^|\.)dmarket\.com$/.test(url.hostname) && ITEMS.test(url.pathname);
      },
      parse(json, url) {
        const currency = String(url?.searchParams?.get?.('currency') ?? 'USD').toUpperCase();
        const out = [];
        for (const o of Array.isArray(json?.offers) ? json.offers : []) {
          const it = rowToItem(o, currency);
          if (!it) continue;
          out.push(it);
          const key = shownKey(it.float, it.paintSeed);
          if (key) {
            const list = byShown.get(key) ?? [];
            if (!list.some((x) => x.id === it.listingId)) list.push({ id: it.listingId, title: it.marketHashName });
            byShown.set(key, list.slice(-8));
          }
        }
        while (byShown.size > 4000) byShown.delete(byShown.keys().next().value);
        return out;
      },
      // MAIN world: which offer a dialog shows, from the float and pattern it
      // prints and the title it carries.
      setup(win) {
        win.document.addEventListener(ASK, (e) => {
          const el = e.target;
          if (!el || typeof el.getAttribute !== 'function') return;
          const [float, seed, title] = String(el.getAttribute(L.QUERY_ATTR) ?? '').split('|');
          const list = byShown.get(shownKey(float, seed) ?? '') ?? [];
          const hit = list.find((x) => x.title === title) ?? (list.length === 1 ? list[0] : null);
          if (hit) el.setAttribute(L.ANSWER_ATTR, hit.id);
        }, true);
      },
    },

    findCards(root) {
      const out = [];
      for (const card of root.querySelectorAll('dm-exchange-market-asset-item')) {
        const id = card.querySelector('div[id]')?.getAttribute('id');
        if (!id) continue;
        // The first picture that is not a sticker's or a charm's.
        let picture = null;
        for (const img of card.querySelectorAll('img')) {
          if (!img.closest('dm-exchange-asset-item-stickers-and-charms')) { picture = img; break; }
        }
        if (!picture) continue;
        // Over the picture, under the favourite button in its top-left corner.
        // Until 17 October 2026 the pill sat inline on the price line, which
        // has no room to give: a long price ("$13 369.90 -16%") widened the
        // card past its 220 px grid cell at 1280, and the cell clipped the
        // pill and the card's own text. An overlay takes no room.
        out.push({ card, picture, listingId: id, avoid: [...card.querySelectorAll('dm-exchange-market-asset-item-favorites')] });
      }
      return out;
    },

    detailMount(root) {
      const dialog = root.querySelector(DIALOG);
      if (!dialog) return null;
      const text = dialog.textContent || '';
      const m = /Float\s*(0\.\d+|[01])\s*Pattern\s*(\d+)/.exec(text);
      const heading = dialog.querySelector('h1, h2, h3');
      if (!m || !heading) return null;
      // Answered by tap.setup() in the MAIN world.
      const id = L.askMain(dialog, ASK, `${m[1]}|${m[2]}|${(heading.textContent || '').trim()}`);
      return id ? { mount: heading.parentElement, after: heading, listingId: id } : null;
    },
  });
})();
