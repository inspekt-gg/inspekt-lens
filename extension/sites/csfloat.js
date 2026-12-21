// extension/sites/csfloat.js: the CSFloat adapter (csfloat.com).
//
// Loaded in both worlds: a MAIN-world content script (manifest.json), where
// the tap is read, and an import by content/isolated.js, where pages(),
// findCards() and detailMount() are. The contract
// is the comment at the top of content/adapter-api.js.
//
// What CSFloat gives us (observed 2 October 2026, Angular 21, signed out):
//   - listings arrive as XHR JSON from GET /api/v1/listings (the grid, as
//     { data: [...], cursor }), /api/v1/listings/<id> (a direct load of
//     /item/<id>, one listing) and /api/v1/listings/<id>/similar (a bare
//     array). Signed out, only the grid's first 40 load; every other sort,
//     filter and page answers 403.
//   - every listing carries item.serialized_inspect, the item's whole inspect
//     payload with the StatTrak kill count the JSON leaves out, and each card
//     carries a link as its a.inspect-link href. Cards are matched to
//     listings by that link, so DOM order does not matter. The link is the hex
//     form on most listings; a listing with a d_param (9 October 2026: 5 of the
//     first 12 AK-47 Case Hardened, highest price first) has the unmasked
//     S<owner>A<asset>D<d> form in inspect_link, which has no payload to match
//     on: the item keeps it as inspectAlt (its A...D key) and the card is matched
//     by that, where before it was dropped and could not be picked.
//   - a grid card is an item-card element; its picture is img.item-img, about
//     224x168 at 1440 px. Clicking a card opens a mat-dialog with item-detail
//     inside and pushes /item/<id>; the dialog's own item-card is skipped
//     here, and the pill goes on a line of its own under the .item-actions
//     card that holds Similar and FloatDB (inside it, the two lost their
//     icons or their labels' ends at 1440 and 1280, 17 October 2026).
//   - no Content-Security-Policy, so a data: picture loads.
// Checked live on 2 October 2026, signed out, on /search at 1440x900: 40 of 40
// cards matched to the tap's listings by their inspect links, 40 of 40 mapped
// to catalog ids, the pill opened the studio and not CSFloat's dialog, and the
// cards were the same as before once the pills were turned off.
// CSFloat has a "3D" button of its own (view_in_ar), which is why the pill
// says Inspekt.
//
// No chrome.* here, no DOM or network work at load, and no call to CSFloat's
// API: the tap only reads responses the page asked for.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.defineAdapter) return;

  const LISTINGS = /^\/api\/v1\/listings(?:\/\d+(?:\/similar)?)?\/?$/;
  const INSPECT = 'a.inspect-link[href*="csgo_econ_action_preview"]';
  const stickerName = (s) => String(s ?? '').replace(/^Sticker \| /, '');

  // One listing onto the raw item shape. Missing sticker keys are the
  // protobuf's defaults (wear 0, the slot's own position).
  function rowToItem(l) {
    const it = l && typeof l === 'object' ? l.item : null;
    if (!it || typeof it !== 'object' || l.id == null) return null;
    const kc = Array.isArray(it.keychains) ? it.keychains[0] : null;
    return {
      listingId: String(l.id),
      defIndex: it.def_index,
      paintIndex: it.paint_index,
      paintSeed: it.paint_seed,
      float: it.float_value,
      stattrak: it.is_stattrak === true,
      souvenir: it.is_souvenir === true,
      stickers: (Array.isArray(it.stickers) ? it.stickers : []).map((s) => ({
        slot: s?.slot, id: s?.stickerId, wear: s?.wear ?? 0,
        offsetX: s?.offset_x, offsetY: s?.offset_y, rotation: s?.rotation, name: stickerName(s?.name),
      })),
      charm: kc ? { id: kc.stickerId, pattern: kc.pattern ?? 0, x: kc.offset_x, y: kc.offset_y, z: kc.offset_z } : null,
      phase: it.phase ?? null,
      marketHashName: it.market_hash_name ?? '',
      iconUrl: '',
      nameTag: it.custom_name ?? null,
      // serialized_inspect is always the hex payload. inspect_link is the hex
      // form on most listings and the unmasked S...A...D form on the rest (a
      // listing with a d_param), which has no payload to match a card by: it
      // rides along as inspectAlt, and the card's link is matched to it.
      inspectLink: L.inspectHex(it.serialized_inspect) ? it.serialized_inspect : L.inspectHex(it.inspect_link) ? it.inspect_link : '',
      inspectAlt: it.inspect_link || '',
      // extension-compare, for the compare page's sort and labels. `price` is
      // US cents whatever currency the page shows (an auction's is its current
      // bid); `fade` and `blue_gem` ride on Fade and Case Hardened items only.
      price: l.price,
      currency: 'USD',
      fade: it.fade?.percentage ?? null,
      blue: it.blue_gem ? { playside: it.blue_gem.playside_blue, backside: it.blue_gem.backside_blue } : null,
    };
  }

  L.defineAdapter({
    name: 'csfloat',
    hosts: ['csfloat.com', 'www.csfloat.com'],

    // The render drawn at 95% of its size, to sit like Valve's own icon in
    // CSFloat's picture. Measured on 2 October over the 40 cards of /search
    // (17 knives, 11 gloves, 7 rifles, 4 pistols): our hero still's item box
    // against CSFloat's icon for the same card, and the share of the button
    // column down the picture's right side (x 0.808 to 0.978, y 0.198 to
    // 0.991 of the picture) the item covers. At 1 our items were 4.6% larger
    // than the icons on average and covered 30.1% of the column against the
    // icons' 24.5%. At 0.95 they average 99.5% of the icon's size and cover
    // 23.7%: the two aims meet there, and above 0.96 we crowd the buttons
    // more than Valve does. By class at 0.95: knives match the icon, rifles
    // come out about 5% smaller, pistols about 20% larger (Valve frames a
    // pistol with wide margins, at about 71% of the frame).
    pictureFit: 0.95,

    // The market grid, the landing page's lists, a listing's own page and a
    // seller's stall.
    pages(url) {
      return /^\/(?:$|search|item\/|stall\/)/.test(url.pathname);
    },

    // extension-compare: where the Compare control is offered. The market
    // search grid and a seller's stall, which list many items; not the landing
    // page's short lists, and not a listing's own page.
    comparePages(url) {
      return /^\/(?:search|stall\/)/.test(url.pathname);
    },

    // Measured 8 October 2026 signed out: a sticky header 70 px tall (links to
    // 523, the currency picker from 1046 at 1440 wide; from 886 at 1280, and
    // the links end at 433 and the picker starts at 710 at 1024), and under it
    // a row of category buttons across the middle. The header's middle is empty
    // from 1200 px wide up.
    compareInset: { header: 70, centreTop: 18, centreMinWidth: 1200 },

    tap: {
      match(url, method) {
        return method === 'GET' && /(^|\.)csfloat\.com$/.test(url.hostname) && LISTINGS.test(url.pathname);
      },
      // The grid's { data: [...] }, /similar's bare array, or one listing.
      parse(json) {
        const rows = Array.isArray(json) ? json
          : Array.isArray(json?.data) ? json.data
            : json && typeof json === 'object' && json.item ? [json] : [];
        return rows.map(rowToItem).filter(Boolean);
      },
    },

    findCards(root) {
      const out = [];
      for (const card of root.querySelectorAll('item-card')) {
        // The detail dialog has an item-card of its own; detailMount covers it.
        if (card.closest('item-detail, mat-dialog-container')) continue;
        const picture = card.querySelector('img.item-img');
        const link = card.querySelector(INSPECT);
        if (!picture || !link) continue;
        // The pill goes in the card's header, at the right end of the wear
        // line ("Factory New (Ruby)"), rather than over the picture, where a
        // knife on the hero diagonal ran under it. The wear line is the
        // short one: on 2 October its text ended within 118 px of a 204 px
        // line on all 40 cards, where 32 names would have lost text to the
        // pill. .subtext is nowrap with an ellipsis and overflow hidden, so
        // the pill sits beside it (line-end) rather than inside it, where it
        // was clipped on 7 to 10 cards a page. The picture's own box is the
        // fallback.
        const wear = card.querySelector('.subtext');
        out.push({
          card,
          picture,
          inspectLink: link.getAttribute('href'),
          linkMount: wear || picture.parentElement,
          linkPlacement: wear ? 'line-end' : 'overlay',
        });
      }
      return out;
    },

    detailMount(root) {
      const detail = root.querySelector('mat-dialog-container item-detail') || root.querySelector('item-detail');
      const actions = detail?.querySelector('.item-actions');
      const link = detail?.querySelector(INSPECT);
      if (!actions || !link) return null;
      const m = /^\/item\/(\d+)/.exec(location.pathname);
      return { mount: actions.parentElement, after: actions, listingId: m ? m[1] : undefined, inspectLink: link.getAttribute('href') };
    },
  });
})();
