// extension/sites/steam.js: the Steam Community adapter, for CS2 inventory
// pages (steamcommunity.com/id/<name>/inventory and /profiles/<id>/inventory)
// and trade offers (/tradeoffer/<id>/ and /tradeoffer/new/).
//
// Loaded in both worlds: a MAIN-world content script (manifest.json), where
// the tap is read, and an import by content/isolated.js, where pages(),
// findCards() and detailMount() are. The contract is the comment at the top of
// content/adapter-api.js.
//
// What Steam gives us (observed signed out, Chrome 148, ext-steam, 10 December
// 2026; tests/extension/samples/steam-inventory.json and steam-iteminfo.html):
//   - the inventory is an XHR GET to /inventory/<steamid64>/730/2 (count=75,
//     then count=2000&start_assetid= for the rest). Its JSON holds `assets`,
//     `descriptions` (by classid and instanceid) and `asset_properties`: per
//     asset, 1 the pattern, 2 the wear, 3 a charm's pattern, 5 the name tag,
//     6 the item's certificate (the inspect link's hex payload, which the
//     description's own link names as %propid:6%) and 7 the paint index.
//   - the certificate carries the definition and paint index, the seed, the
//     stickers and the charm, but not always the wear (a StatTrak Glock-18 and
//     a Desert Eagle in the sample had none) and never the name tag, so the
//     tap takes those two from properties 2 and 5.
//   - the grid's tiles (div.item.app730.context2, id 730_2_<assetid>) have no
//     link to the item and a 96 px picture, the tile's own <img> child. A
//     click selects one tile (div.item.activeInfo) and fills one of two
//     panels, #iteminfo0 and #iteminfo1, which React draws and which
//     alternate on every click; the other is hidden (display: none) and
//     emptied. The shown panel's first <img> is the item's large picture
//     (/economy/image/<icon>/330x192), and its "Inspect in Game..." link has
//     the certificate filled in and is the only child of its own row, so the
//     controls go right after it.
//   - other games' items (440_2_*, ...) have no inspect link, and an item
//     without a certificate (a coin) has neither, so neither gets controls.
//   - the page's Content-Security-Policy has frame-src without inspekt.gg. A
//     frame made by the isolated world loaded anyway in Chrome 148;
//     frameFallback names the extension page (content/frame-host.html) the
//     "View in 3D" window moves its frame into where a browser enforces it.
//
// What a trade offer page gives us (read from Steam's own economy_trade.js,
// economy.js and trade.css, 27 December 2026; no live offer was opened):
//   - each side's inventory is an XHR GET that ends in /inventory/json/730/2/
//     (yours) or /tradeoffer/<id>/partnerinventory/ with appid and contextid in
//     its query (theirs). Its JSON holds `rgInventory` by asset id,
//     `rgDescriptions` by classid_instanceid and `rgAssetProperties` by asset
//     id, with the property numbers above.
//   - a tile is div.item.app730.context2 with id item730_2_<assetid>. Steam moves
//     that one element between the inventory and the offer's slots, and it reads
//     the first child of .itemHolder and of .slot_inner as the item, so our
//     button goes inside the tile, last.
//   - Steam's hover card closes when the pointer leaves the tile, so a button in
//     it could not be reached. The tile's top right corner is free: the fraud
//     mark is top left, the hover menu and the game's logo bottom right.
//
// With a key and Render grid pictures on, a tile's picture and the shown
// panel's large picture take the render (lens-steam-renders, 10 December
// 2026). An inventory tile gets no "3D" pill: its panel has the controls. No
// Compare (an inventory is not a list of offers). No chrome.* here, no DOM or
// network work at load, and no call to Steam: the tap only reads responses the
// page asked for.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.defineAdapter) return;

  const INVENTORY = /^\/inventory\/\d+\/730\/2\/?$/;
  const PAGES = /^\/(?:id|profiles)\/[^/]+\/inventory\/?$/;
  const OFFER = /^\/tradeoffer\/(?:new|\d+)\/?$/;
  const OFFER_YOURS = /\/inventory\/json\/730\/2\/?$/;
  const OFFER_THEIRS = /^\/tradeoffer\/(?:new|\d+)\/partnerinventory\/?$/;
  const TILE = /^730_2_(\d+)$/;
  const OFFER_TILE = /^item(730_2_\d+)$/;
  const ICONS = 'https://community.akamai.steamstatic.com/economy/image/';
  const OURS = 'data-inspekt-lens-swapped'; // content/swap.js MARK
  const isImg = (el) => String(el.tagName).toUpperCase() === 'IMG';

  // Steam's own item picture, or one that carries our render.
  const isItemPicture = (img) => img.hasAttribute(OURS) || (img.getAttribute('src') || '').includes('/economy/image/');

  // The shown panel's large picture: its first <img>, while that is an item
  // picture. Anything else there (a layout we have not seen) is left alone.
  function panelPicture(panel) {
    const img = panel.querySelector('img');
    return img && isItemPicture(img) ? img : null;
  }

  // One asset's properties by id: { 1: '661', 2: '0.24', 6: 'AB12...' }.
  function propsOf(list) {
    const out = {};
    for (const p of Array.isArray(list) ? list : []) {
      const v = p?.string_value ?? p?.int_value ?? p?.float_value;
      if (v != null) out[p.propertyid] = String(v);
    }
    return out;
  }

  function isInventoryAnswer(url) {
    if (INVENTORY.test(url.pathname) || OFFER_YOURS.test(url.pathname)) return true;
    return OFFER_THEIRS.test(url.pathname) && url.searchParams.get('appid') === '730' && url.searchParams.get('contextid') === '2';
  }

  function rawItem(assetid, description, properties) {
    const d = description ?? {};
    const p = propsOf(properties);
    if (!p[6]) return null;
    const name = String(d.market_hash_name ?? '');
    return {
      listingId: `730_2_${assetid}`,
      inspectLink: p[6],
      paintIndex: p[7] ?? null,
      paintSeed: p[1] ?? null,
      float: p[2] ?? null,
      nameTag: p[5] ?? null,
      stattrak: /(^|\s)StatTrak/.test(name),
      souvenir: name.startsWith('Souvenir '),
      marketHashName: name,
      iconUrl: d.icon_url ? ICONS + d.icon_url : '',
    };
  }

  function parseOffer(json) {
    return Object.entries(json.rgInventory ?? {})
      .map(([id, a]) => rawItem(id, json.rgDescriptions?.[`${a?.classid}_${a?.instanceid}`], json.rgAssetProperties?.[id]))
      .filter(Boolean);
  }

  // An inventory answer onto raw items: every asset with a certificate.
  function parse(json) {
    if (json?.rgInventory) return parseOffer(json);
    const descs = new Map();
    for (const d of Array.isArray(json?.descriptions) ? json.descriptions : []) descs.set(`${d.classid}_${d.instanceid}`, d);
    const props = new Map();
    for (const a of Array.isArray(json?.asset_properties) ? json.asset_properties : []) props.set(String(a.assetid), a.asset_properties);
    const out = [];
    for (const a of Array.isArray(json?.assets) ? json.assets : []) {
      if (String(a.appid) !== '730') continue;
      const item = rawItem(a.assetid, descs.get(`${a.classid}_${a.instanceid}`), props.get(String(a.assetid)));
      if (item) out.push(item);
    }
    return out;
  }

  L.defineAdapter({
    name: 'steam',
    hosts: ['steamcommunity.com'],
    frameFallback: 'extension-page',
    // A tile's <img> and the panel's have no size in Steam's CSS: each is as
    // large as its picture (96 x 96, and 256 x 192 for a /330x192 one).
    pictureHold: true,

    pages(url) {
      return PAGES.test(url.pathname) || OFFER.test(url.pathname);
    },

    tap: {
      match(url, method) {
        return method === 'GET' && url.hostname === 'steamcommunity.com' && isInventoryAnswer(url);
      },
      parse,
    },

    // Every CS2 tile the page has built, with the <img> Steam put in it (an
    // <img> another extension added to the tile is not it). The runtime
    // renders the ones on screen; a tile of a page Steam hides has no box and
    // asks for nothing. A tile of a trade offer keeps Steam's picture and takes
    // the "3D" button.
    findCards(root) {
      const out = [];
      for (const tile of root.querySelectorAll('div.item.app730.context2')) {
        const id = tile.getAttribute('id') || '';
        const offered = OFFER_TILE.exec(id);
        if (!offered && !TILE.test(id)) continue;
        const picture = [...tile.children].find((c) => isImg(c) && isItemPicture(c));
        if (!picture) continue;
        if (!offered) out.push({ card: tile, picture, listingId: id, linkPlacement: 'none' });
        else if (tile.closest('.itemHolder')) out.push({ card: tile, picture, listingId: offered[1], linkMount: tile, linkPlacement: 'corner', render: false });
      }
      return out;
    },

    // The shown panel's inspect link, the selected tile's asset id, and the
    // panel's large picture. A trade offer has no such panel to take controls.
    detailMount(root) {
      if (OFFER.test(globalThis.location?.pathname ?? '')) return null;
      for (const panel of root.querySelectorAll('[data-featuretarget="iteminfo"]')) {
        if (/display:\s*none/.test(panel.getAttribute('style') || '')) continue;
        const link = panel.querySelector('a[href*="csgo_econ_action_preview"]');
        if (!link || !link.parentElement) continue;
        // The runtime takes a listingId before the link (content/runtime.js
        // idFor), so the tile is named only when exactly one tile is marked
        // selected. With more than one (a second game or context on the page,
        // not checked on a live inventory) the panel's own link says which item.
        const active = root.querySelectorAll('div.item.activeInfo');
        const tile = active.length === 1 ? TILE.exec(active[0].getAttribute('id') || '') : null;
        const hex = L.inspectHex(link.getAttribute('href') || '');
        if (!tile && !hex) return null;
        const picture = panelPicture(panel);
        return { mount: link.parentElement, after: link, ...(tile ? { listingId: tile[0] } : {}), ...(hex ? { inspectLink: hex } : {}), ...(picture ? { picture } : {}) };
      }
      return null;
    },
  });
})();
