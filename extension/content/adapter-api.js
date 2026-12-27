// extension/content/adapter-api.js: the contract between a site adapter and the
// rest of Inspekt Lens, and the one place a normalized item is defined and
// checked.
//
// Loaded four ways, which is why it is a classic script with no top-level
// bindings and touches nothing but globalThis when it loads:
//   - a content script in the page's MAIN world, before the site's adapter and
//     content/main-tap.js
//   - an import by content/isolated.js in the extension's isolated world,
//     before the site's adapter and content/runtime.js (Chrome injects a file
//     into one world only; isolated.js says why)
//   - a side-effect import in background.js, which re-checks every item a
//     content script sends it with the same normalizeItem, and in
//     lib/inspect.js, which takes its inspectHex and INSPECT_PREFIX
//   - a side-effect import in tests/extension
// Everything lands on globalThis.__inspektLens. Every world has its own global
// object, so the MAIN-world copy and the isolated copy are two registries.
//
// ---------------------------------------------------------------------------
// A NORMALIZED ITEM is what an adapter's tap produces for each listing:
//
//   listingId       string, the site's id for the listing, unique on the page
//                   (up to 1024 characters)
//   defIndex        integer, the Steam definition index (7 is the AK-47), or null
//   paintIndex      integer, the paint kit index (282 is Redline), 0 for an item
//                   with no finish, or null when the site does not say
//   paintSeed       integer 0..1000, or null
//   float           0..1, or null
//   stattrak        boolean
//   souvenir        boolean (informational: /api/still has no souvenir switch,
//                   a souvenir's tournament stickers arrive in `stickers`)
//   stickers        up to 16 of { slot, id (the sticker's definition index),
//                   wear 0..1, offsetX?, offsetY?, rotation?, name? }. Every
//                   sticker the item has, as the site lists it: a slot can be
//                   past 4 (positions the weapon's model names) or hold more
//                   than one sticker. lib/params.js keeps what item-params.js
//                   accepts (slots 0 to 7, at most five) and the pill's title
//                   names the rest.
//   charm           { id (the charm's definition index), pattern 0..100000,
//                   x?, y?, z? (the inspect link's offset_x/y/z), sticker?
//                   (the sticker sealed in a Sticker Slab) } or null
//   phase           'Phase 1'..'Phase 4', 'Ruby', 'Sapphire', 'Black Pearl',
//                   'Emerald', or null. Only read when the paint index is
//                   missing: every Doppler phase is a paint index of its own.
//   marketHashName  the Steam market name, '★ StatTrak™ Karambit | Doppler (Factory New)'
//   iconUrl         the site's own picture URL, or ''
//   nameTag         the name tag text, or null. A name tag changes the render
//                   and /api/still takes it.
//   inspectLink     the item's own inspect link (hex form), or ''. When it
//                   decodes, the background lays what it says over the fields
//                   above (lib/inspect.js mergeInspect) and renders with
//                   /api/still?inspect=. Stored on the prefix render-api.md
//                   uses, whatever form the site wrote.
//   inspectAlt      the item's inspect link in the site's other spelling, the
//                   unmasked one (steam://.../+csgo_econ_action_preview%20S<owner>A<asset>D<d>),
//                   kept as 'A<asset>D<d>' (never the owner), or ''. Some sites
//                   write that link on a card where the item's hex payload is
//                   in its JSON only; the runtime matches a card to its item
//                   by it when the card's link has no hex (inspectAltKey).
//   killCount       the StatTrak counter, or null (most sites do not show it;
//                   the inspect link carries it)
//   stack           for a row that stands for several identical items (a
//                   tradeit.gg stack), how many; null for one exact item. A
//                   stack is drawn at a typical float and the finish's default
//                   pattern, and the pill says so.
//
// Four more since extension-compare (3 October 2026), read only by the compare
// page's sort and labels. None of them changes a render, so none of them is in
// the identity a listing is re-rendered on (renderIdentity below):
//
//   price           the price the site lists, as a whole number of the
//                   currency's minor unit (cents), or null. CSFloat's `price`;
//                   tradeit.gg's `storePrice` on its store and `price` (the
//                   trade value) on its trade page, the figure each page shows.
//   currency        'USD' (three capital letters) when there is a price, else
//                   null. Both sites send US cents whatever currency the page
//                   is set to show, so a page set to euros reads USD here.
//   fade            the Fade percentage, 0..100, or null. CSFloat's
//                   item.fade.percentage, on Fade finishes only.
//   blue            { playside, backside }, the blue share of a Case Hardened
//                   on each side, 0..100, or null. CSFloat's item.blue_gem.
//                   tradeit.gg sends neither of the last two.
//
// normalizeItem() below coerces a raw object into that shape and returns null
// for anything without a listingId. It does not clamp placement values into
// /api/still's bounds: lib/params.js does that when it writes the query, the
// way item-params.js formatStickerSpec does for an inspect link.
//
// ---------------------------------------------------------------------------
// AN ADAPTER is one object handed to defineAdapter(). The same file is loaded
// in both worlds, and each world reads only its half:
//
//   name          'csfloat'
//   hosts         ['csfloat.com', 'www.csfloat.com']: which hostnames it serves
//   pages(url)    URL -> boolean: whether the isolated runtime works on this
//                 page. Asked again after every SPA navigation.
//   tap           MAIN world only.
//     match(url, method)   URL -> boolean: whether a fetch or XHR response at
//                          this URL carries listings
//     parse(json, url)     the parsed JSON body -> raw items (normalizeItem
//                          runs on each one in both worlds)
//     read(res)            optional: a copy of a claimed fetch Response -> a
//                          promise of what parse() takes, where the body is
//                          not one JSON document (Steam's in-app page load)
//     fromPage(win)        optional: items the page shipped inline (a
//                          server-rendered state blob), read once at
//                          DOMContentLoaded
//     setup(win, api)      optional, once, at document_start: MAIN-world
//                          machinery of the adapter's own (tradeit.gg's walk
//                          of its Vue components). api.publish(rawItems) posts
//                          items like a parse() result does.
//   findCards(root)  isolated world: -> [{ card, picture, listingId, inspectLink?, linkMount?, stacked? }]
//                 card       the element that stands for one listing
//                 picture    the <img> to swap, or an element whose CSS
//                            background-image is the picture
//                 listingId  the same id the tap used; may be left out when
//                            inspectLink is given
//                 inspectLink  the card's own inspect link. Without a
//                            listingId the runtime finds the tap's item with
//                            the same payload, or makes an item of the link
//                            alone (the background decodes it)
//                 linkMount  where the "3D" pill goes. Defaults to the
//                            picture's parent.
//                 linkPlacement  'overlay' (the default): the pill sits
//                            absolute in linkMount's top-left corner; pick a
//                            linkMount that is already position: relative (a
//                            static one is made relative and put back when the
//                            pill goes). 'inline': the pill is appended to
//                            linkMount as an inline-block, after its text.
//                            'line-end': linkMount is one line of text; the
//                            pill, compact, sits at that line's right end,
//                            and the line gives up the pill's width on its
//                            right so its text never runs under the pill.
//                            'corner': the short pill sits absolute in
//                            linkMount's top right corner while the pointer or
//                            the focus is in it (content/tile-corner.css). For
//                            a tile the site drags: nothing of the site's is
//                            written to, so with no positioned box within two
//                            parents the tile gets no pill, and the pill lets
//                            the end of a drag through.
//                            'none': the card takes no pill, only the render
//                            (a Steam inventory tile: the item's panel has
//                            the controls).
//                 render     optional: false keeps the site's own picture
//                            whatever the settings are (a Steam trade offer)
//                 pickMount  optional: what Compare's pick frame covers, where
//                            the picture's parent must not be made relative
//                            (a row of Steam's list view)
//                 stacked    true when the card's markup shows a stack of
//                            identical items (tradeit.gg's count badge).
//                            Compare does not pick it and says to open it.
//                 avoid      optional: the site's own tags in the card's top-left
//                            corner (tradeit.gg's trade-lock and seller tags).
//                            An overlay pill that would cover one is moved
//                            below it (pillTop()). Only 'overlay' placement.
//                 gradeMount optional (lens-fade): an element already
//                            positioned (relative or absolute) where the grade
//                            badge (the fade percentage and the float's bar)
//                            goes, at its bottom right. Without it the card has
//                            no badge.
//                 gradeAbove optional: the site's own text under the picture;
//                            the badge sits just above its top (gradeSpot()).
//                 gradeAvoid optional: the site's own pictures in the mount
//                            (tradeit.gg's stickers and charm). A badge that
//                            would cover one is moved left of it.
//   pictureFit    optional, 0.5 to 1 (default 1): the share of the render's
//                 own size it is drawn at inside the picture, so an adapter can
//                 match the site's icons and keep clear of its buttons
//                 (content/swap.js). Read through pictureFitOf().
//   pictureHold   optional (lens-steam-renders): true where the site's <img> takes
//                 its size from its own picture, so a render of another shape
//                 would resize it (a Steam inventory tile is 96 x 96 because its
//                 icon is). The render is drawn inside the box the site's
//                 picture had when it was swapped (content/swap.js).
//   detailMount(root)  isolated world: -> { mount, after?, listingId?, inspectLink? },
//                 a list of them, or null: where a single listing's own view
//                 (a page, a dialog, a row of a table) takes an inline pill.
//                 The pill goes right after `after` when given, else at the
//                 end of `mount`. An entry may also carry `picture`, the <img>
//                 of the view's one large item picture, for a view that names
//                 exactly one item: the runtime puts the still there, sized to
//                 that box, while the Render grid pictures setting is on, and
//                 gives the site's picture back when the entry is gone from the
//                 next call (the view closed) or the setting goes off.
//   comparePages(url)  optional (extension-compare): URL -> boolean, whether
//                 this is a list page the Compare control is offered on. An
//                 adapter without it offers no compare.
//   compareInset  optional (extension-compare), isolated world: an object
//                 { header, centreTop, centreMinWidth, left?, right? } in px,
//                 where the Compare control goes on this market so a top place
//                 covers none of its header (lib/compare.js insetOf and
//                 placeCompare). `header` is the sticky header's height and the
//                 control sits 8 px under it; `centreTop` is the control's top
//                 edge when the header's middle is empty, at viewports of at
//                 least `centreMinWidth`; `left` and `right` are the distance
//                 from a side edge when the market has a rail there (20).
//   frameFallback optional (ext-steam): 'extension-page' where the site's own policy may refuse our 3D frame (content/modal.js frameHost).
//
// The adapter must not touch chrome.* at all, and must not touch the DOM or
// the network when its file loads; only inside these functions. It never calls
// the site's API itself: the tap reads responses the page already asked for.
//
// THE CHANNEL. The MAIN world posts { channel, kind: 'items', items } to its
// own window with targetOrigin location.origin. The isolated runtime accepts a
// message only when event.source is its window, event.origin is the page's
// origin and channel matches, and it runs normalizeItem on every item. The
// page can read and forge these messages like any other; the worst a forged
// item can do is ask for a render of a real catalog item, inside the session
// cap. On start the isolated side posts { channel, kind: 'hello' } and the
// MAIN side answers by replaying the items it has seen, so it does not matter
// which world's script ran first.

(function () {
  'use strict';
  const L = globalThis.__inspektLens || (globalThis.__inspektLens = {});
  if (L.apiVersion) return;
  L.apiVersion = 1;
  L.CHANNEL = 'inspekt-lens/v1';
  L.MAX_ITEMS_PER_MESSAGE = 500;

  const PHASES = ['Phase 1', 'Phase 2', 'Phase 3', 'Phase 4', 'Ruby', 'Sapphire', 'Black Pearl', 'Emerald'];

  const finite = (v) => {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const intIn = (v, lo, hi) => {
    const n = finite(v);
    if (n === null || !Number.isInteger(n) || n < lo || n > hi) return null;
    return n;
  };
  const text = (v, max) => {
    if (typeof v !== 'string' && typeof v !== 'number') return '';
    const s = String(v).trim();
    return s.length > max ? '' : s;
  };

  // A phase as the sites spell it ('Phase 2', 'phase2', 'P2', 'Black Pearl',
  // 'black_pearl') onto the one spelling above, or null.
  function normalizePhase(v) {
    const key = text(v, 32).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!key) return null;
    const m = /^(?:phase|p)([1-4])$/.exec(key);
    if (m) return `Phase ${m[1]}`;
    return PHASES.find((p) => p.toLowerCase().replace(/[^a-z0-9]/g, '') === key) ?? null;
  }
  L.normalizePhase = normalizePhase;

  // Slots past 4 are kept: CS2 writes them for freely placed stickers, and the
  // pill names what the five slots /api/still knows could not hold.
  function normalizeSticker(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const slot = intIn(raw.slot, 0, 63);
    const id = intIn(raw.id, 1, 999999);
    if (slot === null || id === null) return null;
    const wear = finite(raw.wear);
    const out = { slot, id, wear: wear !== null && wear >= 0 && wear <= 1 ? wear : 0 };
    for (const k of ['offsetX', 'offsetY', 'rotation']) {
      const n = finite(raw[k]);
      if (n !== null) out[k] = n;
    }
    const name = text(raw.name, 128);
    if (name) out.name = name;
    return out;
  }

  // The hex payload of an inspect link, upper-cased, or null. lib/inspect.js
  // exports this one, and INSPECT_PREFIX, to the background.
  const INSPECT_PREFIX = 'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20';
  function inspectHex(link) {
    let t = typeof link === 'string' ? link.trim() : '';
    try { t = decodeURIComponent(t); } catch { /* as written */ }
    const m = /csgo_econ_action_preview[\s+]+([0-9a-f]+)\s*$/i.exec(t) ?? /^([0-9a-f]+)$/i.exec(t);
    if (!m || m[1].length < 12 || m[1].length > 4096 || m[1].length % 2) return null;
    return m[1].toUpperCase();
  }
  L.inspectHex = inspectHex;

  // 'A298D511' for an unmasked inspect link (S<owner>A<asset>D<d>, or the
  // market form M<listing>A<asset>D<d>) or for a key already in that form, else
  // ''. The owner or listing part is dropped: the asset id is the item's own.
  function inspectAltKey(v) {
    let t = typeof v === 'string' ? v.trim() : '';
    try { t = decodeURIComponent(t); } catch { /* as written */ }
    const m = /csgo_econ_action_preview[\s+]+[SM]\d{1,20}A(\d{1,20})D(\d{1,24})\s*$/i.exec(t) ?? /^A(\d{1,20})D(\d{1,24})$/i.exec(t);
    return m ? `A${m[1]}D${m[2]}` : '';
  }
  L.inspectAltKey = inspectAltKey;
  L.INSPECT_PREFIX = INSPECT_PREFIX;

  function normalizeCharm(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = intIn(raw.id, 1, 999999);
    if (id === null) return null;
    const pattern = finite(raw.pattern);
    const out = { id, pattern: pattern === null ? 0 : Math.min(100000, Math.max(0, Math.floor(pattern))) };
    for (const k of ['x', 'y', 'z']) {
      const n = finite(raw[k]);
      if (n !== null) out[k] = n;
    }
    const sticker = intIn(raw.sticker, 1, 999999);
    if (sticker !== null) out.sticker = sticker;
    return out;
  }

  /**
   * The runtime's way from a card's inspect link to the listing it stands for:
   * the hex payload when the link has one, else the unmasked form's asset key
   * (inspectAlt). add(item) and drop(item) keep it with the items the tap has
   * seen; find(link) -> a listing id, or '' for a link no item has.
   */
  L.makeItemIndex = function makeItemIndex() {
    const byHex = new Map();
    const byAlt = new Map();
    return {
      add(item) {
        const hex = item?.inspectLink ? inspectHex(item.inspectLink) : null;
        if (hex) byHex.set(hex, item.listingId);
        if (item?.inspectAlt) byAlt.set(item.inspectAlt, item.listingId);
      },
      drop(item) {
        const hex = item?.inspectLink ? inspectHex(item.inspectLink) : null;
        if (hex && byHex.get(hex) === item.listingId) byHex.delete(hex);
        if (item?.inspectAlt && byAlt.get(item.inspectAlt) === item.listingId) byAlt.delete(item.inspectAlt);
      },
      find(link) {
        const hex = inspectHex(link);
        if (hex) return byHex.get(hex) ?? '';
        const alt = inspectAltKey(link);
        return alt ? (byAlt.get(alt) ?? '') : '';
      },
    };
  };

  // A share of something, 0..100, or null.
  const percent = (v) => {
    const n = finite(v);
    return n !== null && n >= 0 && n <= 100 ? n : null;
  };

  function normalizeBlue(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const playside = percent(raw.playside);
    const backside = percent(raw.backside);
    return playside === null && backside === null ? null : { playside, backside };
  }

  /** A raw object onto the normalized item shape above, or null. */
  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const listingId = text(raw.listingId, 1024);
    if (!listingId) return null;
    const seed = finite(raw.paintSeed);
    const float = finite(raw.float);
    const stickers = [];
    for (const s of Array.isArray(raw.stickers) ? raw.stickers.slice(0, 16) : []) {
      const n = normalizeSticker(s);
      if (n) stickers.push(n);
    }
    const hex = inspectHex(raw.inspectLink);
    const nameTag = text(raw.nameTag, 64);
    const icon = text(raw.iconUrl, 2048);
    const price = intIn(raw.price, 0, 1e12);
    const currency = text(raw.currency, 3).toUpperCase();
    return {
      listingId,
      defIndex: intIn(raw.defIndex, 1, 65535),
      paintIndex: intIn(raw.paintIndex, 0, 1000000),
      paintSeed: seed !== null && seed >= 0 && seed <= 1000 ? Math.floor(seed) : null,
      float: float !== null && float >= 0 && float <= 1 ? float : null,
      stattrak: raw.stattrak === true,
      souvenir: raw.souvenir === true,
      stickers,
      charm: normalizeCharm(raw.charm),
      phase: normalizePhase(raw.phase),
      marketHashName: text(raw.marketHashName, 256),
      iconUrl: /^https?:\/\//i.test(icon) ? icon : '',
      nameTag: nameTag && nameTag.length <= 20 && !/[\u0000-\u001f\u007f]/.test(nameTag) ? nameTag : null,
      inspectLink: hex ? INSPECT_PREFIX + hex : '',
      inspectAlt: inspectAltKey(raw.inspectAlt),
      killCount: intIn(raw.killCount, 0, 999999),
      stack: intIn(raw.stack, 2, 1000000),
      price,
      currency: price !== null && /^[A-Z]{3}$/.test(currency) ? currency : null,
      fade: percent(raw.fade),
      blue: normalizeBlue(raw.blue),
    };
  }
  L.normalizeItem = normalizeItem;

  // What decides a listing's render and links: the item without its price,
  // currency, fade and blue (extension-compare). A listing whose price moved (a
  // bid on an auction) is the same picture, and must not be asked for again.
  const NOT_DRAWN = ['price', 'currency', 'fade', 'blue'];
  L.renderIdentity = function renderIdentity(item) {
    if (!item || typeof item !== 'object') return '';
    const rest = {};
    for (const [k, v] of Object.entries(item)) if (!NOT_DRAWN.includes(k)) rest[k] = v;
    return JSON.stringify(rest);
  };

  // ---- adapters ---------------------------------------------------------------
  const adapters = [];
  L.adapters = adapters;

  /** Register a site adapter. Throws on a malformed one, so a typo shows in the console. */
  L.defineAdapter = function defineAdapter(a) {
    if (!a || typeof a !== 'object') throw new TypeError('inspekt-lens: adapter must be an object');
    if (typeof a.name !== 'string' || !a.name) throw new TypeError('inspekt-lens: adapter needs a name');
    if (!Array.isArray(a.hosts) || !a.hosts.length) throw new TypeError(`inspekt-lens: ${a.name} needs hosts`);
    for (const fn of ['pages', 'findCards', 'detailMount']) {
      if (typeof a[fn] !== 'function') throw new TypeError(`inspekt-lens: ${a.name}.${fn} must be a function`);
    }
    if (!a.tap || typeof a.tap.match !== 'function' || typeof a.tap.parse !== 'function') {
      throw new TypeError(`inspekt-lens: ${a.name}.tap needs match() and parse()`);
    }
    if (adapters.some((x) => x.name === a.name)) return;
    adapters.push(a);
  };

  /** An adapter's pictureFit, held to 0.5..1; 1 when it names none or a bad one. */
  L.pictureFitOf = function pictureFitOf(a) {
    const f = Number(a?.pictureFit);
    return Number.isFinite(f) && f >= 0.5 && f <= 1 ? f : 1;
  };

  /**
   * The top offset, in px from the top of `box`, for an overlay pill of `size`
   * that sits `inset` px from the box's top-left corner and must not cover any of
   * `tags` (rects with left, top, right, bottom): the inset, or just under the
   * lowest tag it would overlap, `gap` px below it. A tag with no area (not
   * drawn) is ignored. All rects are in the same coordinates.
   */
  L.pillTop = function pillTop(box, size, tags, inset = 6, gap = 4) {
    let top = inset;
    const left = box.left + inset;
    const right = left + size.width;
    const drawn = (Array.isArray(tags) ? tags : []).filter((t) => t && t.right > t.left && t.bottom > t.top);
    for (const t of drawn.sort((a, b) => a.top - b.top)) {
      const from = box.top + top;
      if (t.left < right && t.right > left && t.top < from + size.height && t.bottom > from) top = Math.ceil(t.bottom - box.top + gap);
    }
    return top;
  };

  /**
   * Where the grade badge of `size` goes in `box` (an adapter's gradeMount), as
   * { right, bottom } in px from the box's right and bottom edges: `inset` px in
   * from the right, `gap` px above `above` (the site's text under the picture;
   * `inset` px up from the box's bottom when it is null or not drawn), and moved
   * left of any of `tags` it would cover. All rects in the same coordinates.
   */
  L.gradeSpot = function gradeSpot(box, size, above, tags, inset = 6, gap = 3) {
    const bottom = above && above.bottom > above.top ? Math.ceil(box.bottom - above.top + gap) : inset;
    const top = box.bottom - bottom - size.height;
    let right = inset;
    const drawn = (Array.isArray(tags) ? tags : []).filter((t) => t && t.right > t.left && t.bottom > t.top);
    for (const t of drawn.sort((a, b) => b.right - a.right)) {
      const edge = box.right - right;
      if (t.left < edge && t.right > edge - size.width && t.top < top + size.height && t.bottom > top) right = Math.ceil(box.right - t.left + gap);
    }
    return { right, bottom };
  };

  /** The adapter that serves this location's hostname, or null. */
  L.adapterFor = function adapterFor(loc) {
    const host = String(loc?.hostname ?? '').toLowerCase();
    return adapters.find((a) => a.hosts.some((h) => String(h).toLowerCase() === host)) ?? null;
  };

  /** Run an adapter's parse and keep only the items that normalize. Never throws. */
  L.collectItems = function collectItems(rawList) {
    const out = [];
    if (!Array.isArray(rawList)) return out;
    for (const raw of rawList) {
      const item = normalizeItem(raw);
      if (item) out.push(item);
    }
    return out;
  };

  // A question from the isolated world to an adapter's tap.setup() in the MAIN
  // world, which only the DOM joins: an event on the element (the MAIN side
  // listens on the document, in capture), an optional question in QUERY_ATTR,
  // the answer left in ANSWER_ATTR. Asked and answered in one synchronous call,
  // both attributes are gone again before anything else runs. -> the answer, or null.
  L.ANSWER_ATTR = 'data-inspekt-lens-key';
  L.QUERY_ATTR = 'data-inspekt-lens-query';
  L.askMain = function askMain(el, eventName, query) {
    if (query !== undefined) el.setAttribute(L.QUERY_ATTR, query);
    el.dispatchEvent(new CustomEvent(eventName));
    el.removeAttribute(L.QUERY_ATTR);
    const answer = el.getAttribute(L.ANSWER_ATTR);
    if (answer !== null) el.removeAttribute(L.ANSWER_ATTR);
    return answer;
  };

  /** Is this a message the MAIN world sent us? Returns its items or null. */
  L.readChannelMessage = function readChannelMessage(event, win) {
    if (!event || event.source !== win) return null;
    if (event.origin !== win.location.origin) return null;
    const d = event.data;
    if (!d || typeof d !== 'object' || d.channel !== L.CHANNEL) return null;
    if (d.kind !== 'items' || !Array.isArray(d.items)) return null;
    return L.collectItems(d.items.slice(0, L.MAX_ITEMS_PER_MESSAGE));
  };
})();
