// extension/lib/params.js: a normalized item and its catalog row onto the
// three URLs the extension makes, the /api/still request, the studio deep link
// and the embeddable viewer the "View in 3D" window frames, and the lines that
// window shows about the item. Pure, so tests/extension can hold every format
// to item-params.js.
//
// item-params.js at the repo root is the single source of the rules for
// /api/still, /embed and the studio share link. An unpacked extension can only
// load files inside its own folder, so the two formatters below are copies of
// its formatStickerSpec and formatCharmSpec (without keepScale), and
// tests/extension/params-test.js parses everything they write with that file's
// own parseStickerSpec and parseCharmSpec, and compares them with its
// formatters on the same input. A change there that this file does not follow
// fails that suite.
//
// Every value is written one way only, because /api/still caches on the
// parameters as sent and the background caches on the URL: the same item has
// to produce the same string on every card, in every tab, on every visit.

import { canonicalInspectLink, decodeInspect } from './inspect.js';

export const ORIGIN = 'https://inspekt.gg';

// Six decimals, trailing zeroes trimmed: what the studio writes in its own
// address bar (engine/item-state.js itemParamsOf) and what /api/still rounds a
// wear to before it hashes one (server/routes/still.js, Math.round(w * 1e6)).
// A marketplace float carries 14 or more, so without this two sites listing
// the same item would ask for it under two cache keys.
export const WEAR_DECIMALS = 6;

// The still sizes, all 4:3 like Valve's own 512x384 inventory icons, so a card
// that showed an icon keeps its shape. A fixed set rather than the card's own
// pixel size because every size is a separate cached still and a separate
// count against the quota: three sizes is three files per item, however many
// cards and zoom levels ask.
export const STILL_SIZES = [[320, 240], [512, 384], [768, 576]];

// The HQ view (extension-tier): an item's front and back at 1200 x 630. It is
// /api/still's own default and the size of our share images, so it is the size
// the render farm's cache warm draws front and back at (docs/runbooks/ship.md,
// "Warm the still cache"), and it is inside the API's 1600 x 1600 bound. A
// larger frame would cost each render more GPU time on the one render box for
// a picture shown no larger than a laptop screen.
export const HQ_SIZE = [1200, 630];
export const HQ_VIEWS = ['front', 'back'];

// A comparison's HQ tile (extension-compare, lib/compare.js): HQ_SIZE's shape
// with a long side over 1600, offered only when the server says it takes keyed
// stills that large (x-cs2-still-max, server/still-hq.js), and never past 2560,
// where one still counts 2 renders.
const HQ_TILE_MAX_SIDE = 2560;
const TILE_RATIO = HQ_SIZE[1] / HQ_SIZE[0];

/** The HQ tile for a server whose keyed bound is `hqMax`, [w, h], or null when it offers none over 1600. */
export function compareHqSize(hqMax) {
  const max = Number(hqMax);
  if (!Number.isInteger(max) || max <= 1600) return null;
  const w = Math.min(max, HQ_TILE_MAX_SIDE);
  return [w, Math.round(w * TILE_RATIO)];
}

// Is [w, h] an HQ tile for some server bound: the shape above, 1601 to 2560 wide.
const isCompareHqSize = (w, h) => Number.isInteger(w) && w > 1600 && w <= HQ_TILE_MAX_SIDE
  && h === Math.round(w * TILE_RATIO);

// The API's four (item-params.js VIEWS), the embed's as well. The grid and the
// popup offer the first three (lib/settings.js VIEW_CHOICES); the compare view
// offers all four.
export const STILL_VIEWS = ['front', 'hero', 'back', 'top'];
export const DEFAULT_VIEW = 'hero';
// Only the item: the site's own card colour shows through, and one transparent
// still serves every site.
export const STILL_BG = 'transparent';

const SEED_MAX = 1000;
const CHARM_SEED_MAX = 100000;
const CHARM_OFFSET_LIMIT = 64;
const MAX_STICKERS = 5;
const STICKER_SLOT_MAX = 7; // item-params.js STICKER_SLOT_MAX
const MAX_NAME = 20;
// [field, the value that means "the slot's default", low, high]: item-params.js PLACEMENT.
const PLACEMENT = [
  ['offsetX', 0, -1, 1],
  ['offsetY', 0, -1, 1],
  ['rotation', 0, -360, 360],
];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A float rounded to WEAR_DECIMALS, as a number. */
export const roundWear = (w) => Number(Number(w).toFixed(WEAR_DECIMALS));

/**
 * The `wear` value, or null to leave it off. A float outside 0..1 is not a
 * float and is left off; one outside the finish's own range is held to it,
 * the way the server and the studio's slider hold it, so the URL names the
 * file the server would have hashed anyway. An item with no float but a
 * condition in its name (a Market.CSGO grid row) is drawn at typicalWear():
 * the middle of that condition's range, held to the finish's own.
 */
export function wearParam(item, row) {
  if (item?.float == null) {
    const typical = typicalWear(item?.marketHashName, row);
    return typical === null ? null : String(typical);
  }
  let w = Number(item.float);
  if (!Number.isFinite(w) || w < 0 || w > 1) return null;
  const lo = Number(row?.wearRemapMin);
  const hi = Number(row?.wearRemapMax);
  if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi) w = clamp(w, lo, hi);
  return String(roundWear(w));
}

/** The `seed` value, or null. CS2 makes seeds 0..1000 (item-params.js SEED_MAX). */
export function seedParam(item) {
  const s = item?.paintSeed;
  return Number.isInteger(s) && s >= 0 && s <= SEED_MAX ? String(s) : null;
}

/**
 * Which stickers /api/still and the studio can draw and which they cannot.
 * The choice item-params.js stickersKept makes for every caller:
 * slot order, stable within a slot (the string is a cache key), slots 0 to 7
 * as often as the item has them, at most five. -> { kept, left }
 */
export function pickStickers(stickers) {
  const kept = [];
  const left = [];
  const bySlot = [...(Array.isArray(stickers) ? stickers : [])]
    .sort((a, b) => (Number(a?.slot) || 0) - (Number(b?.slot) || 0));
  for (const s of bySlot) {
    const slot = Number(s?.slot);
    const id = Number(s?.id);
    // The upper bound is the grammar's six digits; formatStickerSpec leaves it
    // to the parser, and here a value past it would refuse the whole request.
    if (!Number.isInteger(id) || id < 1 || id > 999999) continue;
    if (!Number.isInteger(slot) || slot < 0) continue;
    if (kept.length >= MAX_STICKERS || slot > STICKER_SLOT_MAX) { left.push(s); continue; }
    kept.push(s);
  }
  return { kept, left };
}

/**
 * `st` from normalized stickers ({ slot, id, wear, offsetX?, offsetY?, rotation? }),
 * '' when there are none. A copy of item-params.js formatStickerSpec: the
 * stickers pickStickers keeps, wear clamped and written to two decimals,
 * placement clamped and written only when it moves the sticker.
 */
export function formatStickers(stickers) {
  return pickStickers(stickers).kept.map((s) => {
    const fields = [String(s.slot), String(s.id), clamp(Number(s.wear) || 0, 0, 1).toFixed(2)];
    const tail = PLACEMENT.map(([key, identity, lo, hi]) => {
      if (s[key] == null) return '';
      const v = Number(s[key]);
      if (!Number.isFinite(v)) return '';
      const r = Number(clamp(v, lo, hi).toFixed(4));
      return r === identity ? '' : String(r);
    });
    return [...fields, ...tail].join(':').replace(/:+$/, '');
  }).join(',');
}

const STICKER_SLAB = 37; // kc_sticker_display_case, the one charm that seals a sticker

/**
 * `charm` from a normalized charm ({ id, pattern, x?, y?, z?, sticker? }), ''
 * for none. A copy of item-params.js formatCharmSpec:
 * defIndex[:x:y:z][@seed][~stickerId], all three offsets or none, all-zero is
 * none, seed 0 is left off.
 */
export function formatCharm(charm) {
  if (!charm || typeof charm !== 'object') return '';
  const defIndex = Number(charm.id);
  if (!Number.isInteger(defIndex) || defIndex < 1 || defIndex > 999999) return '';
  const raw = Math.floor(Number(charm.pattern));
  const seed = Number.isFinite(raw) ? clamp(raw, 0, CHARM_SEED_MAX) : 0;
  // ~stickerId: the sticker sealed in a Sticker Slab. item-params.js refuses
  // it on any other charm, so it is written for the Slab only.
  const sealed = defIndex === STICKER_SLAB && Number.isInteger(charm.sticker) && charm.sticker >= 1 && charm.sticker <= 999999
    ? `~${charm.sticker}` : '';
  const tail = (seed ? `@${seed}` : '') + sealed;
  // Number(null) is 0 and Number(undefined) is NaN, exactly as in
  // formatCharmSpec, so a charm with no offsets lands on the bare index.
  const xyz = [charm.x, charm.y, charm.z].map(Number);
  if (!xyz.every(Number.isFinite) || xyz.every((v) => v === 0)) return `${defIndex}${tail}`;
  const L = CHARM_OFFSET_LIMIT;
  return [defIndex, ...xyz.map((v) => Number(clamp(v, -L, L).toFixed(4)))].join(':') + tail;
}

/** The name tag, or null. item-params.js isValidName: 20 characters, no control characters. */
export function nameParam(item) {
  const n = typeof item?.nameTag === 'string' ? item.nameTag.trim() : '';
  if (!n || n.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(n)) return null;
  return n;
}

// Knives and gloves have no sticker slots and no keychain spot. The server
// would leave a sticker or a charm off the picture and name it in
// x-cs2-notes, but the value would still enter the cache key, so it is left
// off here and the same knife has one URL whatever a site sends.
const KNIFE = /^weapon_(knife|bayonet)/; // item-params.js isKnifeWeapon
const isBareItem = (row) => KNIFE.test(row?.weapon ?? '') || /gloves|handwraps/.test(row?.weapon ?? '');

// CS2's five conditions and the float band each covers, as the market names them.
export const WEAR_BANDS = {
  'factory new': [0, 0.07],
  'minimal wear': [0.07, 0.15],
  'field-tested': [0.15, 0.38],
  'well-worn': [0.38, 0.45],
  'battle-scarred': [0.45, 1],
};

/**
 * A typical float for a stack of items of one condition: the middle of the
 * part of the condition's band the finish is made in (the band held to
 * wearRemapMin..wearRemapMax), rounded like any wear. For a Doppler that is
 * Factory New's 0..0.07 inside the finish's 0..0.08, so 0.035. Null when the
 * name carries no condition.
 */
export function typicalWear(marketHashName, row) {
  const m = /\(([^()]+)\)\s*$/.exec(String(marketHashName ?? ''));
  const band = m ? WEAR_BANDS[m[1].trim().toLowerCase()] : null;
  if (!band) return null;
  const lo0 = Number(row?.wearRemapMin);
  const hi0 = Number(row?.wearRemapMax);
  const [rlo, rhi] = Number.isFinite(lo0) && Number.isFinite(hi0) && lo0 <= hi0 ? [lo0, hi0] : [0, 1];
  const lo = Math.max(band[0], rlo);
  const hi = Math.min(band[1], rhi);
  return roundWear(lo <= hi ? (lo + hi) / 2 : clamp((band[0] + band[1]) / 2, rlo, rhi));
}

/**
 * The item's own parameters, in the order the studio writes them
 * (engine/item-state.js itemParamsOf): wear, seed, st, charm, stattrak, name.
 *
 * STATTRAK. `stattrak` is the kill counter's value, and sending it at all is
 * what makes the item StatTrak (item-params.js). The count comes from the
 * item's inspect link when it has one (killCount). The marketplaces do not
 * show it, so a StatTrak item without one sends stattrak=0: the counter
 * module is on the gun and reads zero. A non-StatTrak item sends nothing.
 * Souvenir has no parameter; a souvenir's tournament stickers come in st.
 *
 * A STACK (item.stack: several identical items behind one card) has no one
 * float, pattern, sticker or charm. It is drawn at typicalWear() and the
 * finish's default pattern, with nothing on it.
 */
export function itemPairs(item, row) {
  const pairs = [];
  if (item?.stack) {
    const wear = typicalWear(item.marketHashName, row);
    if (wear !== null) pairs.push(['wear', String(wear)]);
    if (item.stattrak === true) pairs.push(['stattrak', '0']);
    return pairs;
  }
  const wear = wearParam(item, row);
  if (wear !== null) pairs.push(['wear', wear]);
  const seed = seedParam(item);
  if (seed !== null) pairs.push(['seed', seed]);
  if (!isBareItem(row)) {
    const st = formatStickers(item?.stickers);
    if (st) pairs.push(['st', st]);
    const charm = formatCharm(item?.charm);
    if (charm) pairs.push(['charm', charm]);
  }
  if (item?.stattrak === true) {
    const k = item.killCount;
    pairs.push(['stattrak', Number.isInteger(k) && k >= 0 && k <= 999999 ? String(k) : '0']);
  }
  const name = nameParam(item);
  if (name !== null) pairs.push(['name', name]);
  return pairs;
}

/**
 * What the pill's title adds about this item, or null: that a stack is shown
 * at a typical float and pattern, or which stickers the studio's five slots
 * could not hold.
 */
export function linkNote(item, row) {
  if (item?.stack) {
    return `Typical pattern: this stack holds ${item.stack} items, so the picture and the 3D view show the finish at a typical float and its default pattern`;
  }
  // A card with no float of its own (a Market.CSGO grid row, one card for every
  // listing of a name), drawn at typicalWear().
  if (item?.float == null && typicalWear(item?.marketHashName, row) !== null) {
    return 'Typical float: this card stands for every listing of its name, so the picture and the 3D view show the finish at a typical float and its default pattern';
  }
  if (isBareItem(row)) return null;
  const { left } = pickStickers(item?.stickers);
  if (!left.length) return null;
  const counts = new Map();
  for (const s of left) {
    const name = s.name || `sticker ${s.id}`;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const list = [...counts].map(([name, n]) => (n > 1 ? `${name} x${n}` : name)).join(', ');
  return `Left out (the studio draws at most five stickers, in slots 0 to 7): ${list}`;
}

/** The view a setting names, or the default. */
export const stillView = (v) => (STILL_VIEWS.includes(v) ? v : DEFAULT_VIEW);

// Whether an item's inspect link carries the wear and the name tag the item
// has. A Steam inventory's certificate leaves the wear off some items and the
// name tag off all of them (sites/steam.js takes both from the inventory
// answer), and /api/still?inspect= reads neither beside the link, so such an
// item is asked for by its parameters. A link that does not decode here is
// sent as written, as before.
function linkCarriesItem(item) {
  const block = decodeInspect(item.inspectLink);
  if (!block) return true;
  if (item.float != null && !Number.isFinite(block.paintwear)) return false;
  if (item.nameTag && !String(block.customname ?? '').trim()) return false;
  return true;
}

/**
 * The /api/still URL for one item at one size, without the key: the
 * background sends the key in the x-cs2-key header, so this string is also the
 * Cache Storage key. wait=1 is the server's default, written out so the URL
 * says what it does: the server holds the request up to 45 s for the render.
 */
export function buildStillUrl(item, row, { view = DEFAULT_VIEW, w, h } = {}) {
  // A fixed size, or a comparison's HQ tile; anything else is the smallest.
  const size = [...STILL_SIZES, HQ_SIZE].find(([sw, sh]) => sw === w && sh === h)
    ?? (isCompareHqSize(w, h) ? [w, h] : STILL_SIZES[0]);
  // One exact item whose inspect link decodes is named by the link
  // (render-api.md: "Only view, bg, w, h, wait and key are read beside the
  // link"). The server resolves it to the config the explicit form makes,
  // with the kill count and name tag the link carries, and holds a sticker
  // offset the weapon's region refuses to the nearest point inside, where an
  // explicit st is refused with a 400. A link that lacks the item's wear or
  // name tag (linkCarriesItem) would draw another item, so it is not used.
  const link = item?.inspectLink && !item.stack && linkCarriesItem(item) ? canonicalInspectLink(item.inspectLink) : null;
  const q = new URLSearchParams([
    ...(link ? [['inspect', link]] : [['id', row.id], ...itemPairs(item, row)]),
    ['view', stillView(view)],
    ['bg', STILL_BG],
    ['w', String(size[0])],
    ['h', String(size[1])],
    ['wait', '1'],
  ]);
  return `${ORIGIN}/api/still?${q}`;
}

/**
 * The HQ view's two URLs, { front, back }: the item at HQ_SIZE, transparent
 * like every still the extension asks for, so the same item on two sites is
 * one cached picture per side. Two renders, counted like any other.
 */
export function buildHqUrls(item, row) {
  const [w, h] = HQ_SIZE;
  return Object.fromEntries(HQ_VIEWS.map((view) => [view, buildStillUrl(item, row, { view, w, h })]));
}

/** The studio deep link: https://inspekt.gg/?s=<id>&wear&seed&st&charm&stattrak&name. */
export function buildStudioUrl(item, row) {
  const q = new URLSearchParams([['s', row.id], ...itemPairs(item, row)]);
  return `${ORIGIN}/?${q}`;
}

// The sites the extension runs on. The embed posts its messages to the
// origin named here (web/src/embed/bridge.ts), so only a page of ours is named.
const EMBED_HOSTS = /^https:\/\/(?:www\.)?(?:csfloat\.com|tradeit\.gg|dmarket\.com|market\.csgo\.com|steamcommunity\.com)$/;

/**
 * The embeddable viewer for one item (server/routes/embed.js), for the
 * "View in 3D" window (content/modal.js):
 *
 *   https://inspekt.gg/embed?s=<id>&wear&seed&st&charm&stattrak&name
 *                            &view&ui=minimal&theme=dark&light=inspect&origin&key
 *
 * The item's parameters are the studio deep link's, in the same order and
 * written the same way (itemPairs), so the window and the tab show the same
 * item. `view` is the popup's View setting, which the grid pictures use too.
 * `light=inspect` draws the item under the game's inspect light
 * (engine/light-profiles.js), which sits closer to the marketplace's own
 * screenshot beside the window than the default icon light does.
 * `origin` is the marketplace page's origin, where the frame addresses its
 * messages (ready, loaded, error); it is left off for any other origin.
 * `key` is a token minted with the secret key (background.js
 * embedCredential), which lasts 10 minutes: the frame's request names the page's site
 * in its Referer, and /embed serves it only when that site is on the key's
 * websites list. With no key, or one the server refuses for the viewer, it is
 * the free pass (cs2xf_, ext-free, 10 December 2026), which the server binds to
 * this machine's address and which lasts 10 minutes too. It goes last, so the
 * URL before it names only the item.
 */
export function buildEmbedUrl(item, row, { view = DEFAULT_VIEW, origin = null, key = null } = {}) {
  const q = new URLSearchParams([
    ['s', row.id],
    ...itemPairs(item, row),
    ['view', stillView(view)],
    ['ui', 'minimal'],
    ['theme', 'dark'],
    ['light', 'inspect'],
  ]);
  if (typeof origin === 'string' && EMBED_HOSTS.test(origin)) q.set('origin', origin);
  if (typeof key === 'string' && key) q.set('key', key);
  return `${ORIGIN}/embed?${q}`;
}

/** The condition a float falls in, by WEAR_BANDS, or null. */
export function conditionOf(float) {
  const f = Number(float);
  if (float == null || !Number.isFinite(f) || f < 0 || f > 1) return null;
  const [name] = Object.entries(WEAR_BANDS).find(([, [, hi]]) => f < hi || hi === 1);
  // 'field-tested' -> 'Field-Tested', the way the market writes it
  return name.replace(/(^|[\s-])([a-z])/g, (m, sep, c) => sep + c.toUpperCase());
}

/**
 * What the "View in 3D" window's header says about the item: its name as the
 * catalog spells it and a short list of facts, each a few words, in the order
 * a trader reads them. A stack says it is one and shows its typical float.
 * -> { title, facts: [{ text, kind }] }, kind 'num' for a figure set in the
 * monospace face, 'tag' for the rest.
 */
export function itemFacts(item, row) {
  const title = String(row?.name || item?.marketHashName || 'This item');
  const facts = [];
  const tag = (text) => facts.push({ text, kind: 'tag' });
  const num = (text) => facts.push({ text, kind: 'num' });
  if (item?.stack) {
    const wear = typicalWear(item.marketHashName, row);
    tag(`Stack of ${item.stack}`);
    if (wear !== null) { tag(conditionOf(wear) ?? 'Typical float'); num(String(wear)); }
    if (item.stattrak === true) tag('StatTrak');
    return { title, facts };
  }
  const wear = wearParam(item, row);
  // No float of its own: the condition alone, not the figure drawn.
  if (wear !== null) { const c = conditionOf(Number(wear)); if (c) tag(c); if (item?.float != null) num(wear); }
  if (item?.phase) tag(item.phase);
  const seed = seedParam(item);
  if (seed !== null) tag(`Pattern ${seed}`);
  if (item?.stattrak === true) tag(Number.isInteger(item.killCount) ? `StatTrak ${item.killCount}` : 'StatTrak');
  if (item?.souvenir === true) tag('Souvenir');
  if (!isBareItem(row)) {
    const n = pickStickers(item?.stickers).kept.length;
    if (n) tag(`${n} sticker${n === 1 ? '' : 's'}`);
    if (formatCharm(item?.charm)) tag('Charm');
  }
  const name = nameParam(item);
  if (name !== null) tag(`"${name}"`);
  return { title, facts };
}

/**
 * The smallest fixed size that covers the picture's CSS box at the screen's
 * pixel ratio, or the largest when none does.
 */
export function pickStillSize(cssW, cssH, dpr) {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, 4) : 1;
  const needW = (Number.isFinite(cssW) && cssW > 0 ? cssW : 0) * ratio;
  const needH = (Number.isFinite(cssH) && cssH > 0 ? cssH : 0) * ratio;
  const hit = STILL_SIZES.find(([w, h]) => w >= needW && h >= needH) ?? STILL_SIZES[STILL_SIZES.length - 1];
  return { w: hit[0], h: hit[1] };
}
