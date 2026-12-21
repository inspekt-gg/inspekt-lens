// extension/sites/tradeit.js: the tradeit.gg adapter.
//
// Loaded in both worlds: a MAIN-world content script (manifest.json), where
// the tap is read, and an import by content/isolated.js, where pages(),
// findCards() and detailMount() are. The contract
// is the comment at the top of content/adapter-api.js.
//
// What tradeit.gg gives us (observed 2 October 2026, Nuxt 3 / Vue 3.5):
//   - items arrive as XHR JSON from GET /api/v2/inventory/data, as
//     { items: [...], counts: { groupId: stock } }, on /csgo/store and
//     /csgo/trade, on scroll, on a search, and with &groupId= when a stack is
//     opened or unstacked.
//   - THE GRID LISTS STACKS. Most rows stand for every copy of one name and
//     phase and carry no float, seed or inspect link; a row with an assetId is
//     one exact item and carries `insl`, its masked inspect payload. A stack
//     is listed as `stack` with its count, drawn at a typical float, and the
//     pill says so.
//   - no attribute ties a cell to its row. The page's own Vue tree does:
//     every TradeItem component has its .item-cell as subTree.el and its row
//     as props.item. That row is the page's reshaped copy of the response
//     row: insl is gone and steamInspectLink holds the same masked link, and
//     it adds count, isStatTrak and isSouvenir. rowToItem reads both shapes,
//     and the walk publishes only rows the tap never saw, so it cannot
//     replace a fuller item with a thinner one. Only the MAIN world can see that tree, so tap.setup()
//     answers the isolated world's question "which row is this cell?" through
//     a DOM event (ASK) and a data attribute that the isolated side
//     reads and removes in the same synchronous call (adapter-api.js
//     askMain), leaving the cell as it was.
//   - a cell is #siteInventoryContainer .item-cell with a 140x140
//     img.item-image. A stack's cell has a count badge (.count
//     .count--interactive, "x39" and a layers icon) beside the picture, and
//     a cell that is one item has none (10 October 2026, signed out: 120 of
//     120 store cells were stacks; opening one added 100 cells with no
//     badge); the detail popup (.item-details-popup, the URL does not
//     change) has an Inspect link in its header and one per row of its table,
//     and a pill goes after each.
//   - no Content-Security-Policy, so a data: picture loads.
// Checked live on 2 October 2026, signed out, on /csgo/store at 1440x900: 120
// of 120 cells tied to their rows, 114 mapped (the other 6 a case, three
// vanilla knives and two agents), 118 of them stacks; the pill did not add
// the item to the cart; the popup took 11 pills for its 11 Inspect links;
// and the cells were the same as before once the pills were turned off.
//
// No chrome.* here, no DOM or network work at load, and no call to the site's
// API: the tap only reads responses the page asked for.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.defineAdapter) return;

  const INVENTORY = /^\/api\/v2\/inventory\/data\/?$/;
  const IMAGE_BASE = 'https://steamcommunity-a.akamaihd.net/economy/image/';
  const ASK = 'inspekt-lens:ask';
  const INSPECT = 'a[href*="csgo_econ_action_preview"]';
  const TABLE = '.similar-items-table';
  const TAGS = '.trade-locked, .seller-status-indication';
  const HEAD_INSPECT = 'a.action-link[href*="csgo_econ_action_preview"]';
  // Stock per stack, from every inventory answer this page has had, and the
  // items the tap has published (MAIN world).
  const counts = new Map();
  const tapped = new Set();

  const keyOf = (row) => (row?.assetId ? `a:${row.assetId}` : row?.groupId != null ? `g:${row.groupId}` : null);

  // The row's name has the phase written in ("Doppler Sapphire (Factory New)");
  // Steam's market name does not.
  function marketName(row) {
    const name = String(row?.name ?? '');
    const phase = typeof row?.phase === 'string' ? row.phase : '';
    if (!phase) return name;
    const at = name.lastIndexOf(` ${phase}`);
    return at < 0 ? name : name.slice(0, at) + name.slice(at + phase.length + 1);
  }

  // The response row's insl, or the page row's steamInspectLink.
  const linkOf = (row) => (row.insl ? L.INSPECT_PREFIX + row.insl
    : typeof row.steamInspectLink === 'string' && row.steamInspectLink.includes('csgo_econ_action_preview') ? row.steamInspectLink : '');

  // The price a page shows (extension-compare), in US cents: the store sells at
  // storePrice, and the trade page values the same row at `price` (checked
  // against both pages' screenshots of 2 October 2026: Recoil Case $0.26 in the
  // store and $0.46 on the trade page, storePrice 26 and price 46). The other
  // figure stands in when a row lacks the one its page shows.
  function priceOf(row, context) {
    const first = context === 'store' ? row.storePrice : row.price;
    const second = context === 'store' ? row.price : row.priceForTrade ?? row.storePrice;
    return Number.isInteger(first) ? first : Number.isInteger(second) ? second : null;
  }

  // 'store' or 'trade': the inventory request's own context= on a response,
  // and the page's path for a row read from the page.
  const contextOf = (url, loc) => {
    const q = url?.searchParams?.get?.('context');
    if (q === 'store' || q === 'trade') return q;
    return /\/csgo\/store(?:\/|$)/.test(String(loc?.pathname ?? '')) ? 'store' : 'trade';
  };

  // The popup's Inspect links outside the table. The table's own links carry
  // action-link too (11 matches in all, checked 11 October 2026).
  const headLinks = (popup) => [...popup.querySelectorAll(HEAD_INSPECT)].filter((a) => !a.closest(TABLE));

  function rowToItem(row, context = 'trade') {
    const listingId = keyOf(row);
    if (!listingId) return null;
    const price = priceOf(row, context);
    const tags = Array.isArray(row.steamTags) ? row.steamTags : [];
    const name = String(row.name ?? '');
    const names = Array.isArray(row.stickers) ? row.stickers : [];
    const stock = Number.isInteger(row.count) ? row.count : Number(counts.get(String(row.groupId)));
    return {
      listingId,
      defIndex: row.defIndex,
      paintIndex: row.paintIndex,
      paintSeed: row.patternIndex,
      float: row.floatValue,
      stattrak: row.isStatTrak === true || tags.includes('StatTrak™') || name.startsWith('StatTrak™'),
      souvenir: row.isSouvenir === true || tags.includes('Souvenir') || name.startsWith('Souvenir '),
      // stickerSlots and stickers are the same list in the same order: one
      // has the ids and placement, the other the names. Wear is only in insl.
      stickers: (Array.isArray(row.stickerSlots) ? row.stickerSlots : []).map((s, i) => ({
        slot: s?.slot, id: s?.id, wear: 0, offsetX: s?.offsetX, offsetY: s?.offsetY, rotation: s?.rotation, name: names[i]?.name,
      })),
      charm: null, // charms[] has a name and a picture; the id and pattern are in insl
      phase: row.phase ?? null,
      marketHashName: marketName(row),
      iconUrl: row.imgURL ? IMAGE_BASE + row.imgURL : '',
      inspectLink: linkOf(row),
      // A row with no assetId is a stack. Its count is in `counts`; when it is
      // unknown it is still more than one.
      stack: row.assetId ? null : Math.max(2, Number.isInteger(stock) ? stock : 2),
      price,
      currency: price === null ? null : 'USD',
    };
  }

  L.defineAdapter({
    name: 'tradeit',
    hosts: ['tradeit.gg', 'www.tradeit.gg'],

    // The store and the trade page, with or without a language prefix.
    pages(url) {
      return /\/csgo\/(?:store|trade)(?:\/|$)/.test(url.pathname);
    },

    // extension-compare: where the Compare control is offered, the store and
    // trade grids. Their stacks are left out of a compare (lib/compare.js).
    comparePages(url) {
      return /\/csgo\/(?:store|trade)\/?$/.test(url.pathname);
    },

    // Measured 8 October 2026 signed out: a header 72 px tall that stays at the
    // top as the list scrolls (links end at 526 at 1280 and 1440 wide, and at
    // 511 at 1024; the sign-in button starts at 1092 and 1252), and a row of
    // weapon-class tiles under it from x 24 across the middle. The header's
    // middle is empty from 1280 px wide up.
    compareInset: { header: 72, centreTop: 19, centreMinWidth: 1280 },

    tap: {
      match(url, method) {
        return method === 'GET' && /(^|\.)tradeit\.gg$/.test(url.hostname) && INVENTORY.test(url.pathname);
      },
      parse(json, url) {
        if (json && typeof json.counts === 'object' && json.counts) {
          for (const [g, n] of Object.entries(json.counts)) counts.set(String(g), Number(n));
        }
        const context = contextOf(url, globalThis.location);
        const items = (Array.isArray(json?.items) ? json.items : []).map((row) => rowToItem(row, context)).filter(Boolean);
        for (const it of items) tapped.add(it.listingId);
        return items;
      },
      // MAIN world: which row stands behind a cell, read from the page's Vue tree.
      setup(win, api) {
        const doc = win.document;
        let byEl = new WeakMap();
        let walkedAt = 0;
        const published = new Set();
        const isTradeItem = (c) => c?.type?.name === 'TradeItem' || c?.type?.__name === 'TradeItem';
        function walk() {
          byEl = new WeakMap();
          walkedAt = Date.now();
          const root = doc.querySelector('#__nuxt')?.__vue_app__?._container?._vnode;
          const todo = root ? [root] : [];
          for (let n = 0; todo.length && n < 400000; n++) {
            const v = todo.pop();
            if (!v || typeof v !== 'object') continue;
            const c = v.component;
            if (c) {
              if (isTradeItem(c) && c.subTree?.el && c.props?.item) byEl.set(c.subTree.el, c.props.item);
              if (c.subTree) todo.push(c.subTree);
            }
            if (Array.isArray(v.children)) for (const k of v.children) todo.push(k);
            if (v.suspense?.activeBranch) todo.push(v.suspense.activeBranch);
          }
        }
        doc.addEventListener(ASK, (e) => {
          const el = e.target;
          if (!el || typeof el.setAttribute !== 'function') return;
          let row = byEl.get(el);
          // A cell the last walk did not see: walk again, at most every 100 ms.
          if (!row && Date.now() - walkedAt > 100) { walk(); row = byEl.get(el); }
          const item = row ? rowToItem(row, contextOf(null, win.location)) : null;
          if (!item) return;
          el.setAttribute(L.ANSWER_ATTR, item.listingId);
          if (!tapped.has(item.listingId) && !published.has(item.listingId)) { published.add(item.listingId); api.publish([item]); }
        }, true);
      },
    },

    findCards(root) {
      const out = [];
      for (const cell of root.querySelectorAll('#siteInventoryContainer .item-cell, #userInventoryContainer .item-cell')) {
        const picture = cell.querySelector('img.item-image');
        if (!picture) continue;
        // Answered by tap.setup() in the MAIN world.
        const key = L.askMain(cell, ASK);
        if (!key) continue;
        // A stack's cell carries its count badge (x39 and a layers icon); a
        // cell that is one item has none. Compare reads it to say "open it".
        const stacked = Boolean(cell.querySelector('.count--interactive, .count .fa-layer-group'));
        // The cell's own tags in its top-left corner (the trade-lock "5 days", the
        // seller's "15m"); the pill goes under them (adapter-api.js pillTop).
        const avoid = [...cell.querySelectorAll(TAGS)];
        // The grade badge (lens-fade) goes in .item-details (position: relative)
        // at its bottom right, just above the line over the price (the wear and
        // float line, "FN · 0.0290", on an exact item), and left of the sticker
        // column (.emojis) when it reaches that low. Read on the live store on 6
        // December 2026 (samples/tradeit-store-live-cells.html): .indicators holds
        // the charm's row when there is one, then .item-name, 0 px tall until
        // the pointer is on the card, then the wear line and .price. The
        // stickers and the charm are the cell's other pictures.
        const details = cell.querySelector('.item-details');
        const lines = [...(cell.querySelector('.indicators')?.children ?? [])];
        const price = lines.indexOf(cell.querySelector('.indicators .price'));
        out.push({
          card: cell, picture, listingId: key, linkMount: details || picture.parentElement, stacked, avoid,
          gradeMount: details, gradeAbove: price > 0 ? lines[price - 1] : null,
          gradeAvoid: details ? [...details.querySelectorAll('img')].filter((i) => i !== picture) : [],
        });
      }
      return out;
    },

    // The popup takes a pill on each of its Inspect links. Its large picture
    // (.main-image img.rounded, with a srcset of its own) is offered on the header link:
    // the header names one item, whether the card was one item or a stack (the
    // table under it lists the rest), and it is the only Inspect link outside
    // .similar-items-table. Seen 11 October 2026, signed out, on one exact
    // item's popup and on a stack's.
    detailMount(root) {
      const popup = root.querySelector('.item-details-popup');
      if (!popup) return null;
      const out = [];
      const heads = headLinks(popup);
      const picture = heads.length === 1 ? popup.querySelector('.main-image img.rounded') : null;
      for (const a of popup.querySelectorAll(`${HEAD_INSPECT}, ${TABLE} tbody tr ${INSPECT}`)) {
        // A row's controls go on a line of their own under its Screenshot and
        // Inspect links: after the Inspect link they widened the table's first
        // column until every Add To Cart button was cut ("Add To C") at 1440
        // (17 October 2026). The header has the room.
        const row = a.closest(TABLE) ? a.parentElement : null;
        const entry = row?.parentElement
          ? { mount: row.parentElement, after: row, inspectLink: a.getAttribute('href') }
          : { mount: a.parentElement, after: a, inspectLink: a.getAttribute('href') };
        if (picture && heads[0] === a) entry.picture = picture;
        out.push(entry);
      }
      return out;
    },
  });
})();
