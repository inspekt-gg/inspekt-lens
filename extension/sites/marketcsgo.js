// extension/sites/marketcsgo.js: the Market.CSGO adapter (market.csgo.com).
//
// Loaded in both worlds: a MAIN-world content script (manifest.json), where
// the tap is read, and an import by content/isolated.js, where pages(),
// findCards() and detailMount() are. The contract is the comment at the top of
// content/adapter-api.js.
//
// What Market.CSGO gives us (observed 9 October 2026, Angular, signed out):
//   - every answer is a POST to /api/graphql, so the tap claims the URL and
//     parse() tells the two answers that carry items apart by their shape:
//       data.items.data   the market grid (/en/, /en/Rifle, ...): ONE ROW PER
//                         MARKET NAME, the cheapest offer's price, with no
//                         offer id, float, pattern or stickers. Doppler
//                         phases are separate rows with `phase`.
//       data.viewItem     an item's own page (/en/<Category>/<market name>):
//                         the cheapest offer, with float.paintwear,
//                         float.paintseed and float.paintindex, StatTrak, the
//                         phase and the price. Its stickers and charms have a
//                         name and a wear but no definition index (their `id`
//                         is an asset id), so they are not drawn.
//   - THERE IS NO INSPECT LINK (links.view_in_game is a flag, not a link).
//   - a grid row has only its name and wear, so a grid card is rendered
//     through the catalog by name, at the middle of the named condition's
//     float range held to the finish's own (lib/params.js typicalWear), and
//     at the default pattern. The item
//     page is exact: float, pattern and paint index. A card is matched to its
//     row by the market name in its data-hash attribute; a Doppler card gives
//     no phase, so it is left alone.
//   - the item page's offer changes as the cheapest offer sells, and the page
//     asks viewItem again; the item keeps one listing id per market name (v:<name>),
//     so the newest answer is the one shown.
//   - no Content-Security-Policy that stops a data: picture (checked on the
//     document response, 9 October 2026).
//
// No chrome.* here, no DOM or network work at load, and no call to
// Market.CSGO's API: the tap only reads responses the page asked for.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.defineAdapter) return;

  const GRAPHQL = /^\/api\/graphql\/?$/;

  const key = (kind, name, phase) => `${kind}:${name}${phase ? `|${String(phase).toLowerCase()}` : ''}`;
  // US cents (or the page currency's minor unit) from the decimal the site sends.
  const cents = (p) => (Number.isFinite(p) && p >= 0 ? Math.round(p * 100) : null);

  // A grid row or an item page's answer onto the raw item shape. `own` is what
  // the answer adds to a name and a price: a listing id, the exact offer's
  // finish, float and pattern on an item page, and the picture. Stickers and
  // charms have a name and no definition index, so they are not drawn.
  function toItem(r, name, own) {
    const price = cents(r.price);
    return {
      stattrak: r.stattrak === true || /(^|\s)StatTrak/.test(name),
      souvenir: name.startsWith('Souvenir '),
      phase: r.phase || null,
      marketHashName: name,
      price,
      currency: price === null ? null : String(r.currency ?? 'USD'),
      ...own,
    };
  }

  function gridRow(r) {
    const name = String(r?.market_hash_name ?? '');
    if (!name) return null;
    return toItem(r, name, { listingId: key('n', name, r.phase), iconUrl: r.image_300 ?? r.image_150 ?? '' });
  }

  function viewItem(v) {
    const name = String(v?.market_hash_name ?? '');
    const f = v?.float;
    if (!name || !f || typeof f !== 'object') return null;
    return toItem(v, name, { listingId: key('v', name), iconUrl: v.image_512 ?? '', paintIndex: f.paintindex, paintSeed: f.paintseed, float: f.paintwear });
  }

  L.defineAdapter({
    name: 'marketcsgo',
    hosts: ['market.csgo.com'],

    // Any page that lists items or shows one; the language prefix (/en/) is
    // optional. Not the API.
    pages(url) {
      return !/^\/(?:api|assets)(?:\/|$)/.test(url.pathname);
    },

    tap: {
      match(url, method) {
        return method === 'POST' && url.hostname === 'market.csgo.com' && GRAPHQL.test(url.pathname);
      },
      parse(json) {
        const data = json?.data;
        if (!data || typeof data !== 'object') return [];
        if (data.viewItem) {
          const one = viewItem(data.viewItem);
          return one ? [one] : [];
        }
        const rows = Array.isArray(data.items?.data) ? data.items.data : [];
        return rows.map(gridRow).filter(Boolean);
      },
    },

    findCards(root) {
      const out = [];
      for (const link of root.querySelectorAll('a[data-testid="buy-product-card-link"]')) {
        const name = link.getAttribute('title') || link.querySelector('app-base-item')?.getAttribute('data-hash');
        const picture = link.querySelector('img');
        if (!name || !picture) continue;
        const price = link.querySelector('.price');
        out.push({
          card: link,
          picture,
          listingId: key('n', name),
          linkMount: price || picture.parentElement,
          linkPlacement: price ? 'line-end' : 'overlay',
        });
      }
      return out;
    },

    // The item page: after the chips under the title (rarity, type).
    detailMount(root) {
      const chips = root.querySelector('[data-testid="product-page-root"] .brif-info');
      const title = root.querySelector('[data-testid="product-page-title"]');
      const name = (title?.textContent || '').trim();
      if (!chips || !name) return null;
      // The page shows one offer, and its newest viewItem answer is kept under
      // the name alone, whatever phase the offer has.
      return { mount: chips, listingId: key('v', name) };
    },
  });
})();
