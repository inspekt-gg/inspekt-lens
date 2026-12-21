// extension/lib/compare.js: the pure half of Compare (extension-compare, 3
// October 2026; one flow on the page since ext-compare, 8 October). Which
// cards can be picked, the selection, the order, what each tile says, each
// item's fade and float grade, what a re-render costs, how the compare view's
// grid fills the screen, and the one picture "Save picture" draws. Shared by the content script's picker
// (content/compare.js), the compare view (content/compare-view.js) and the
// background (background.js), and tested in tests/extension/compare-test.js.
// No DOM and no chrome.* here.
//
// WHAT CAN BE PICKED: a card that is one exact item the catalog knows. A
// tradeit.gg stack stands for several items with no one float or pattern, so it
// is left out and says why; so is an item the catalog has no row for.
//
// THE TILES: 1200 x 630, /api/still's default and the HQ button's size, so a
// tile the HQ view or the cache warm already drew is a cache hit; or, when the
// server offers keyed stills over 1600 px (CS2_STILL_HQ_MAX, which it reports
// in x-cs2-still-max), HQ tiles at the same shape with the long side at most
// 2560. Transparent, like every still the extension asks for, and drawn on the
// compare view's own backdrop.
//
// WHAT IT COSTS: one request per tile the extension does not already hold,
// each counting as the server counts that size (server/still-hq.js
// stillUnits, copied below and held to it by the test): one render up to 1600 x
// 1600, else one per 1600 x 1600 of pixels, so a 2560 x 1344 HQ tile counts 2.

import { fadePercent, fadeText } from './fade.js';
import { bluePercent, wholePct } from './blue-gem.js';
import { HQ_SIZE, compareHqSize } from './params.js';

// At most 12 items in one comparison, and at most 3 of them in 3D at once:
// twelve 1200 x 630 tiles fill a 1920 x 1080 screen at 4 x 3 with each still
// about 450 px wide, and three live viewers are what one GPU drives smoothly
// side by side.
export const COMPARE_MAX = 12;
export const COMPARE_3D_MAX = 3;
// The still views /api/still offers (item-params.js VIEWS), front first: the
// view a comparison opens on.
export const COMPARE_VIEWS = ['front', 'back', 'hero', 'top'];
export const VIEW_LABEL = { front: 'Front', back: 'Back', hero: 'Hero', top: 'Top' };
export const QUALITIES = ['standard', 'hq'];
export const STANDARD_TILE = HQ_SIZE; // [1200, 630]
export const TILE_ASPECT = HQ_SIZE[0] / HQ_SIZE[1];

// server/still-hq.js, copied: the extension cannot load a server file.
export const STANDARD_MAX_SIDE = 1600;
export const UNIT_AREA = 1600 * 1600;

/** How many renders a w x h still counts (server/still-hq.js stillUnits). */
export function stillUnits(w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) return 1;
  if (w <= STANDARD_MAX_SIDE && h <= STANDARD_MAX_SIDE) return 1;
  return Math.max(1, Math.ceil((w * h) / UNIT_AREA));
}

/**
 * The tile for `kind` ('standard' or 'hq') on a server that offers keyed stills
 * up to `hqMax` a side (0 or less when it offers none): [w, h]. HQ with no
 * offer is null, which the view shows as unavailable.
 */
export function tileSize(kind, hqMax) {
  if (kind !== 'hq') return [...STANDARD_TILE];
  return compareHqSize(hqMax);
}

// ---- one tile's subscriber name ----------------------------------------------------
// The background names each tile it queues "cmp:<view>:<quality>:<listing id>",
// so a picture or a failure is told apart from a card's and an HQ side's, and
// lands on the right view and quality. A listing id may hold colons
// ("i:<hex>" for an item known by its inspect link alone).
const SUB = /^cmp:(front|back|hero|top):(standard|hq):(.+)$/;
export const tileSub = (view, quality, listingId) => `cmp:${view}:${quality}:${listingId}`;
/** -> { view, quality, listingId } or null */
export function parseTileSub(s) {
  const m = SUB.exec(String(s ?? ''));
  return m ? { view: m[1], quality: m[2], listingId: m[3] } : null;
}

// ---- which cards ------------------------------------------------------------------
/**
 * Whether one card can be picked. `item` is its normalized item, `resolved`
 * what the background said of it ({ catalogId }), undefined before it has.
 * `unmatched` is a card the page shows that no listing the extension has seen
 * stands behind (content/runtime.js): it has no item and says so, where a card
 * whose item is merely not here yet is 'pending' and shows nothing.
 * `stacked` is the card's own markup showing a stack (the adapter's
 * findCards, tradeit.gg's count badge), which holds before the item arrives.
 * -> { ok: true } or { ok: false, reason: 'stack' | 'not_in_catalog' | 'unmatched' | 'pending' }
 */
export function eligibility(item, resolved, unmatched = false, stacked = false) {
  if (unmatched && !item) return { ok: false, reason: 'unmatched' };
  if (stacked || item?.stack) return { ok: false, reason: 'stack', count: item?.stack ?? null };
  if (!item) return { ok: false, reason: 'pending' };
  if (resolved === undefined) return { ok: false, reason: 'pending' };
  if (!resolved?.catalogId) return { ok: false, reason: 'not_in_catalog' };
  return { ok: true };
}

// A stack holds several identical items with no one float or pattern; opening
// it on the site lists them one by one, and those can be picked.
export const STACK_TEXT = 'This is a stack. Open it to pick one of its items for Compare.';

/** What a card left out says, for its badge's title. */
export function leftOutText(e) {
  switch (e?.reason) {
    case 'stack':
      return STACK_TEXT;
    case 'not_in_catalog':
      return 'inspekt.gg cannot draw this item yet, so it cannot be compared.';
    case 'unmatched':
      return 'Inspekt Lens could not match this card to its listing, so it cannot be compared. Reload the page.';
    default:
      return 'Still reading this item.';
  }
}

/**
 * Turn one item on or off in a selection (a Set of ids, or a Map of id ->
 * whatever the picker keeps, in the order picked). -> { selected, refused }
 * where refused is 'cap' when turning it on would pass `max`, and the
 * selection is unchanged.
 */
export function toggle(selected, id, on, max = COMPARE_MAX, value = true) {
  const next = selected instanceof Map ? new Map(selected) : new Set(selected);
  const add = () => (next instanceof Map ? next.set(id, value) : next.add(id));
  if (!on) { next.delete(id); return { selected: next, refused: null }; }
  if (next.has(id)) return { selected: next, refused: null };
  if (next.size >= max) return { selected: next, refused: 'cap' };
  add();
  return { selected: next, refused: null };
}

/** The first `max` eligible cards or ids, in page order: "Pick the first 12". */
export function firstOnPage(eligible, max = COMPARE_MAX) {
  return eligible.slice(0, max);
}

/** What the picker's tray says about the selection. */
export function countText(n, max = COMPARE_MAX) {
  if (!n) return `Pick up to ${max} listings`;
  return `${n} of ${max} picked`;
}

// ---- the order ------------------------------------------------------------------------
// Each sort and its natural direction: the dearest, the lowest float, the
// lowest pattern, the highest fade and the bluest playside first. Reverse flips
// it, and `rev` names the reversed one where the label says a direction. An
// item without the value goes last either way, in the order picked.
const SORTS = [
  { key: 'page', label: 'As picked' },
  { key: 'price', label: 'Price', dir: -1, get: (i) => i.price },
  { key: 'float', label: 'Float, low to high', rev: 'Float, high to low', dir: 1, get: (i) => i.float },
  { key: 'pattern', label: 'Pattern', dir: 1, get: (i) => i.paintSeed },
  { key: 'fade', label: 'Fade, high to low', rev: 'Fade, low to high', dir: -1, get: (i) => i.fade },
  { key: 'blue', label: 'Blue, high to low', rev: 'Blue, low to high', dir: -1, get: (i) => i.blue?.playside },
];
const SORT_BY_KEY = new Map(SORTS.map((s) => [s.key, s]));
const has = (v) => typeof v === 'number' && Number.isFinite(v);
// A blue share as text: a marketplace's own figure to one decimal, as it sends
// it, and one worked out here (`ours`, gradeOf) cut to a whole percent, since
// the table reads within about 3 points of CSFloat's.
const pct = (n) => `${(Math.round(n * 10) / 10).toFixed(1)}%`;
const blueFmt = (b) => (b?.ours ? wholePct : pct);

/** The sorts these items can use: the order picked always, another when an item has its value. */
export function availableSorts(items) {
  return SORTS.filter((s) => s.key === 'page' || items.some((i) => has(s.get(i))));
}

/**
 * `entries` ([{ item, order }], order being the item's place in the order
 * picked) sorted by `key`, stable. Unknown keys are the order picked.
 */
export function sortEntries(entries, key = 'page', reverse = false) {
  const s = SORT_BY_KEY.get(key);
  const byPage = (a, b) => a.order - b.order;
  if (!s || !s.get) {
    const out = [...entries].sort(byPage);
    return reverse ? out.reverse() : out;
  }
  const dir = s.dir * (reverse ? -1 : 1);
  return [...entries].sort((a, b) => {
    const x = s.get(a.item);
    const y = s.get(b.item);
    if (!has(x) || !has(y)) return has(x) ? -1 : has(y) ? 1 : byPage(a, b);
    return x === y ? byPage(a, b) : (x - y) * dir;
  });
}

// ---- what a tile says ------------------------------------------------------------------
/** '$4,868.88' for US cents; '12.50 EUR' for anything Intl cannot name. */
export function formatPrice(cents, currency) {
  if (!Number.isInteger(cents) || !currency) return null;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

/** A float to six places, as the studio's address bar writes it, or null. */
const formatFloat = (f) => (has(f) ? f.toFixed(6) : null);

/**
 * A tile's two lines: { title, detail }. The title is the market name; the
 * detail is price, the finish's own figure (the Doppler phase, the fade or the
 * blue), float and its grade (`grade`, gradeOf's answer) and pattern, each only
 * when the item has it. The finish's figure comes second because a caption
 * cuts its line at the tile's edge: on the live tradeit.gg store (6 December
 * 2026) six tiles at 1440 px wide cut a last-placed fade off in four of them.
 */
export function tileLabel(item, grade = null) {
  const title = (item?.marketHashName || 'Item').trim();
  const parts = [];
  const price = formatPrice(item?.price, item?.currency);
  if (price) parts.push(price);
  if (item?.phase) parts.push(item.phase);
  if (has(item?.fade)) parts.push(fadeText(item.fade));
  const b = item?.blue;
  if (b && (has(b.playside) || has(b.backside))) {
    const fmt = blueFmt(b);
    parts.push(`Blue ${has(b.playside) ? fmt(b.playside) : '?'}${has(b.backside) ? `, back ${fmt(b.backside)}` : ''}`);
  }
  const f = formatFloat(item?.float);
  if (f) parts.push(`Float ${f}`);
  if (f && grade?.float) parts.push(grade.float.text);
  if (Number.isInteger(item?.paintSeed)) parts.push(`Pattern ${item.paintSeed}`);
  return { title, detail: parts.join(' · ') };
}

// ---- the grade: fade and float (lens-fade, 6 December 2026) ----------------------------
// What the grade badge on a tradeit.gg card (content/runtime.js) and a compare
// card show for one exact item. The background works it out when it resolves
// the item (background.js 'resolve'), which needs no key.

// The five exteriors, each from its low float up to the next one's, and the
// bar's colour for each, green for the best to red for the worst.
export const WEAR_BANDS = [['FN', 0, 0.07], ['MW', 0.07, 0.15], ['FT', 0.15, 0.38], ['WW', 0.38, 0.45], ['BS', 0.45, 1]];
const WEAR_COLOUR = { FN: '#7fce96', MW: '#b6d36f', FT: '#e3c25b', WW: '#ec9a52', BS: '#f2766b' };

/**
 * Where `float` sits on a skin whose floats run from `min` to `max` (its
 * catalog row's wearRemapMin and wearRemapMax; 0 to 1 when they are missing),
 * or null without a float:
 *   band  'FN' to 'BS', its exterior
 *   top   how far into that exterior's floats on this skin it is, a whole
 *         percent from 1 (the lowest float it can have there) to 100; low is good
 *   text  'FN top 32%'
 *   at    its place along the skin's range, 0 to 100, for the bar's mark
 *   bar   the bar: a CSS gradient of the exteriors the range holds, in their colours
 */
export function floatGrade(float, min, max) {
  if (!has(float)) return null;
  let lo = has(min) ? min : 0;
  let hi = has(max) ? max : 1;
  if (!(lo >= 0 && hi <= 1 && hi > lo)) { lo = 0; hi = 1; }
  const f = Math.min(hi, Math.max(lo, float));
  const along = (v) => Math.round(((v - lo) / (hi - lo)) * 1000) / 10;
  const bands = WEAR_BANDS.filter(([, a, b]) => b > lo && a < hi);
  const [band, a, b] = bands.find(([, , end]) => f < end) ?? bands[bands.length - 1];
  const from = Math.max(a, lo);
  const to = Math.min(b, hi);
  const top = Math.min(100, Math.max(1, Math.round(((f - from) / (to - from)) * 100)));
  const stops = bands.map(([name, x, y]) => `${WEAR_COLOUR[name]} ${along(Math.max(x, lo))}% ${along(Math.min(y, hi))}%`);
  return { band, top, text: `${band} top ${top}%`, at: along(f), bar: `linear-gradient(90deg, ${stops.join(', ')})` };
}

/**
 * One item's grade on its catalog row (lib/catalog.js), or null for a stack
 * (no one seed or float) or an item with neither figure:
 * { fade, blue, pattern, patternTitle, float }.
 *   fade          the Fade percentage: the site's own where it sends one
 *                 (CSFloat), else lib/fade.js's, else null
 *   blue          a Case Hardened knife's { playside, backside } blue share: the
 *                 site's own where it sends one (CSFloat), else
 *                 lib/blue-gem.js's with `ours: true`, else null. An item is
 *                 never both.
 *   pattern       the finish's pattern figure as the badge shows it, 'Fade 99.1%',
 *                 'Blue 74%' (ours) or 'Blue 73.9%' (the site's), or null
 *   patternTitle  the badge's title for a blue this file worked out, or null
 *   float         floatGrade's answer
 */
export function gradeOf(item, row) {
  if (!item || item.stack) return null;
  const fade = has(item.fade) ? item.fade : fadePercent(item);
  const sent = item.blue && (has(item.blue.playside) || has(item.blue.backside)) ? item.blue : null;
  const ours = has(fade) || sent ? null : bluePercent(item);
  const blue = has(fade) ? null : sent ?? (ours ? { ...ours, ours: true } : null);
  const pattern = has(fade) ? fadeText(fade) : has(blue?.playside) ? `Blue ${blueFmt(blue)(blue.playside)}` : null;
  const patternTitle = blue && !sent
    ? `Blue share of the blade on the playside, and ${wholePct(blue.backside)} on the backside. Worked out by Inspekt Lens.` : null;
  const float = floatGrade(item.float, row?.wearRemapMin, row?.wearRemapMax);
  return pattern || float ? { fade: has(fade) ? fade : null, blue, pattern, patternTitle, float } : null;
}

// ---- what it costs ---------------------------------------------------------------------
/**
 * The renders a batch of tiles will use: `tiles` tiles at w x h, `cached` of
 * them already held on this computer (free). `remaining` is what the browser
 * session's cap has left (Infinity for no cap).
 * -> { tiles, cached, toFetch, unitsEach, renders, overCap }
 */
export function compareCost({ tiles, cached = 0, w, h, remaining = Infinity }) {
  const n = Math.max(0, tiles | 0);
  const c = Math.min(n, Math.max(0, cached | 0));
  const unitsEach = stillUnits(w, h);
  const toFetch = n - c;
  return { tiles: n, cached: c, toFetch, unitsEach, renders: toFetch * unitsEach, overCap: toFetch > remaining };
}

/**
 * What "Re-render in HQ" says before it starts: the unit cost first, then the
 * total. `size` is the HQ tile, [w, h].
 */
export function hqCostText(cost, size) {
  if (!cost.tiles) return 'Pick at least one item.';
  const each = `An HQ still at ${size[0]} x ${size[1]} counts ${cost.unitsEach} render${cost.unitsEach === 1 ? '' : 's'}.`;
  const held = cost.cached ? `, ${cost.cached} already on this computer` : '';
  return `${each} ${cost.tiles} item${cost.tiles === 1 ? '' : 's'}${held}: ${cost.renders} render${cost.renders === 1 ? '' : 's'}.`;
}

// ---- the grid on the screen ------------------------------------------------------------
/**
 * How `n` tiles of `aspect` (width over height) with a caption `captionH` tall
 * under each fill a `width` x `height` box with `gap` between them: the
 * column count that draws each tile largest with every row on screen. When
 * even that leaves a tile narrower than `minW`, the columns that keep each at
 * least `minW` wide, and the grid scrolls.
 * -> { cols, rows, tileW, imageH, scroll }, tileW and imageH whole pixels.
 */
export function gridFit({ n, width, height, aspect = TILE_ASPECT, captionH = 48, gap = 12, minW = 220 }) {
  const count = Math.max(1, n | 0);
  const W = Math.max(1, Number(width) || 0);
  const H = Math.max(1, Number(height) || 0);
  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const byWidth = (W - (cols - 1) * gap) / cols;
    const byHeight = ((H - (rows - 1) * gap) / rows - captionH) * aspect;
    const w = Math.min(byWidth, byHeight);
    // Larger wins; on a tie (within a pixel), fewer empty cells, then fewer columns.
    const empty = cols * rows - count;
    if (!best || w > best.w + 1 || (Math.abs(w - best.w) <= 1 && empty < best.empty)) best = { cols, rows, w, empty };
  }
  if (best.w >= minW) {
    const tileW = Math.floor(best.w);
    return { cols: best.cols, rows: best.rows, tileW, imageH: Math.floor(tileW / aspect), scroll: false };
  }
  const cols = Math.max(1, Math.min(count, Math.floor((W + gap) / (minW + gap))));
  const tileW = Math.floor(Math.max(1, (W - (cols - 1) * gap) / cols));
  return { cols, rows: Math.ceil(count / cols), tileW, imageH: Math.floor(tileW / aspect), scroll: true };
}

/**
 * Where focus goes from tile `i` of `n` in `cols` columns on an arrow key or
 * Home and End, or null for any other key. Left and right run on through the
 * rows; up and down stay in the column and stop at the edge.
 */
export function moveFocus(i, key, n, cols) {
  const c = Math.max(1, cols | 0);
  const last = Math.max(0, n - 1);
  switch (key) {
    case 'ArrowLeft': return Math.max(0, i - 1);
    case 'ArrowRight': return Math.min(last, i + 1);
    case 'ArrowUp': return i - c >= 0 ? i - c : i;
    case 'ArrowDown': return i + c <= last ? i + c : i;
    case 'Home': return 0;
    case 'End': return last;
    default: return null;
  }
}

/** Which items "View in 3D" opens: the ones selected in the view, 1 to 3 of them. -> ids or null */
export function pick3d(selectedIds, max = COMPARE_3D_MAX) {
  const ids = [...selectedIds];
  return ids.length >= 1 && ids.length <= max ? ids : null;
}

// ---- the picture ---------------------------------------------------------------------------
// "Save picture" draws the tiles on screen into one PNG. Chrome's 2D canvas
// allows 32,767 px a side and 268 million pixels, and holds 4 bytes a pixel.
// The caps here are far inside both: 50 Mpx (200 MB of canvas), which holds 12
// HQ tiles without labels at full size.
export const CANVAS_MAX_SIDE = 16384;
export const PNG_MAX_PIXELS = 50_000_000;

/**
 * Where everything goes in the saved picture, for `n` tiles of tileW x tileH
 * with or without labels. Columns are chosen so the whole picture is closest to
 * `aspect` (16:9), and everything is scaled down, never up, until the picture
 * is within `maxPixels` and `maxSide`.
 *
 * -> { cols, rows, scale, width, height, pixels, cell: { w, h }, image: { w, h },
 *      labelH, gap, pad, footH, rect(i) -> { x, y, w, h, labelY } }
 * Every number is a whole pixel; rect(i) is the image's box for tile i, and
 * labelY the top of its label strip.
 */
export function compareLayout({ n, tileW, tileH, labels = true, maxPixels = PNG_MAX_PIXELS, maxSide = CANVAS_MAX_SIDE, aspect = 16 / 9 }) {
  const count = Math.max(1, n | 0);
  // At scale 1, in proportion to the tile's width: a 1200-px tile has a
  // 120-px label strip, 24-px gaps and a 60-px footer.
  const base = { labelH: labels ? Math.round(tileW * 0.1) : 0, gap: Math.round(tileW * 0.02), footH: Math.round(tileW * 0.05) };
  const sizeAt = (cols) => {
    const rows = Math.ceil(count / cols);
    const w = base.gap * 2 + cols * tileW + (cols - 1) * base.gap;
    const h = base.gap * 2 + rows * (tileH + base.labelH) + (rows - 1) * base.gap + base.footH;
    return { cols, rows, w, h };
  };
  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const s = sizeAt(cols);
    // Closest to the aspect, then the fewest empty cells, then fewer columns.
    const score = Math.abs(Math.log((s.w / s.h) / aspect)) + 0.02 * (s.cols * s.rows - count);
    if (!best || score < best.score - 1e-9) best = { ...s, score };
  }
  const scale = Math.min(1, Math.sqrt(maxPixels / (best.w * best.h)), maxSide / best.w, maxSide / best.h);
  const px = (v) => Math.max(0, Math.floor(v * scale));
  const image = { w: Math.max(1, px(tileW)), h: Math.max(1, px(tileH)) };
  const labelH = px(base.labelH);
  const gap = px(base.gap);
  const footH = px(base.footH);
  const cell = { w: image.w, h: image.h + labelH };
  const width = gap * 2 + best.cols * cell.w + (best.cols - 1) * gap;
  const height = gap * 2 + best.rows * cell.h + (best.rows - 1) * gap + footH;
  return {
    cols: best.cols,
    rows: best.rows,
    scale,
    width,
    height,
    pixels: width * height,
    cell,
    image,
    labelH,
    gap,
    pad: gap,
    footH,
    rect(i) {
      const col = i % best.cols;
      const row = Math.floor(i / best.cols);
      const x = gap + col * (cell.w + gap);
      const y = gap + row * (cell.h + gap);
      return { x, y, w: image.w, h: image.h, labelY: y + image.h };
    },
  };
}

// ---- what a refusal says -------------------------------------------------------------------
/** The sentence for 403 extension_only: a Lens key reached something the extension does not send. */
export const EXTENSION_ONLY_TEXT = 'This key is on the Lens plan and works only here. If you see this, update the extension.';

/** The popup's line for a queue stopped on 402 plan_required: no plan, or the free Lens trial has ended. */
export const PLAN_REQUIRED_STOPPED_TEXT = 'Stopped: this key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan, then press Retry now.';

/**
 * The sentence for the Lens per-minute limit (a 429 rate_limited whose message
 * names a Lens account), or null for any other refusal. The limit and the wait
 * come from the server's sentence; `seconds` (from Retry-After, as the queue
 * read it) wins for the wait when the caller has it.
 */
export function lensRateText(reason, seconds) {
  const msg = typeof reason?.message === 'string' ? reason.message : '';
  if (reason?.code !== 'rate_limited' || !/Lens account/.test(msg)) return null;
  const limit = Number((/limited to (\d+)/.exec(msg) ?? [])[1]) || 240;
  const wait = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : Number((/Retry in (\d+)s/.exec(msg) ?? [])[1]) || 0;
  return `Lens is limited to ${limit} renders a minute; it resumes${wait ? ` in ${wait} s` : ' shortly'}.`;
}

/**
 * The sentence a tile that did not render shows, by the code the server or the
 * queue gave. `words` is another window's own: { text: { code: sentence, or
 * null for the generic one }, retry, pause } (content/hq.js HQ_WORDS).
 */
export function failureText(reason, words = {}) {
  const code = reason && typeof reason.code === 'string' ? reason.code : null;
  const status = Number(reason?.status) || 0;
  const retry = words.retry ?? 'Retry it.';
  const failed = `The render failed (${[status || 'network', code].filter(Boolean).join(' ')}). ${retry}`;
  if (code && words.text && Object.hasOwn(words.text, code)) return words.text[code] ?? failed;
  switch (code) {
    case 'no_key': return 'Compare needs your secret key (cs2sk_). Copy it from your dashboard at inspekt.gg (the Extension key tab on Lens, Keys & origins on other plans) into the Inspekt Lens popup.';
    case 'bad_key': return 'The key in the Inspekt Lens popup cannot render. Paste your secret key (cs2sk_) from your dashboard at inspekt.gg: the Extension key tab on Lens, Keys & origins on other plans.';
    case 'key_unknown': return 'inspekt.gg does not know the key in the popup. If you rotated it, paste the new one from your dashboard.';
    case 'key_disabled': return 'This key has been switched off on inspekt.gg.';
    case 'tenant_suspended': return 'This account is suspended. Email hello@inspekt.gg.';
    case 'not_in_plan': return "This key's plan leaves renders out. Change plan in your inspekt.gg dashboard.";
    case 'plan_required': return 'This key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan, then press Retry now in the Inspekt Lens popup.';
    case 'quota_exceeded': return "This key has used this billing period's renders. They come back when the period resets.";
    case 'session_cap': return 'This browser session has sent as many renders as its cap allows. Raise the session cap in the Inspekt Lens popup.';
    case 'extension_only': return EXTENSION_ONLY_TEXT;
    case 'rate_limited': return lensRateText(reason) ?? `inspekt.gg asked for a pause. ${words.pause ?? 'Retry in a minute.'}`;
    case 'placeholder': return `The render took too long. ${retry}`;
    case 'not_in_catalog': return 'inspekt.gg cannot draw this item yet.';
    case 'hq_unavailable': return 'HQ stills larger than 1600 px are not offered to this key.';
    case 'extension_reloaded': return 'The extension was reloaded. Reload this page to compare.';
    default: return failed;
  }
}

// ---- where the control sits -------------------------------------------------------------
// The floating Compare control has six places, top centre by default: most
// markets leave the middle of their header bar empty (measured 8 October 2026,
// each adapter's compareInset). The picking bar follows the control: along the
// top, below it, at a top place, and along the bottom at a bottom one. The
// choice is kept in storage.sync, which follows the browser profile, with
// storage.local as the fallback where sync is not available, and is applied to
// open pages through storage.onChanged.
export const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
export const POSITION_DEFAULT = 'top-center';
export const POSITION_KEY = 'comparePosition';
export const POSITION_LABEL = {
  'top-left': 'Top left',
  'top-center': 'Top centre',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-center': 'Bottom centre',
  'bottom-right': 'Bottom right',
};
const NARROW_MAX = 640; // a viewport this wide or narrower gets the compact control and a full-width bar
const FAB_H = 34;
const GAP = 8;
const EDGE = 12;
const FAB_BOTTOM = 96; // clear of the chat bubbles markets keep at the bottom right
const TRAY_BOTTOM = 24;

/** A stored value as a position, or null when it is not one of the six. */
function parsePosition(v) {
  return POSITIONS.includes(v) ? v : null;
}

/** Any stored value onto a position: the default when it is not one of the six. */
export const readPosition = (v) => parsePosition(v) ?? POSITION_DEFAULT;

/**
 * An adapter's compareInset held to numbers in range (adapter-api.js):
 *   header         px, the height of the sticky header; the control sits below
 *                  it, 8 px under; 0 when the market has none
 *   centreTop      px, where the control's top edge goes when the header's
 *                  middle is empty, so top centre sits in the header; null when
 *                  the market's middle is not empty
 *   centreMinWidth px, the narrowest viewport where that middle has room
 *   left, right    px, the distance from a side edge (20 by default), for a
 *                  market with a rail there
 */
export function insetOf(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const px = (v, d, max) => (Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : d);
  return {
    header: px(r.header, 0, 200),
    centreTop: px(r.centreTop, null, 200),
    centreMinWidth: px(r.centreMinWidth, 0, 4000),
    left: px(r.left, 20, 400),
    right: px(r.right, 20, 400),
  };
}

/**
 * Where the control and the picking bar go, as numbers and as inline CSS.
 *   top positions    the control sits in the header's empty middle (top centre,
 *                    when the viewport is wide enough) or 8 px below the header;
 *                    the bar sits 8 px below the control or the header
 *   bottom positions the control 96 px up as before, the bar 24 px up
 *   narrow viewports a compact control (the mark and the count) 12 px from the
 *                    edge, and a bar across the width
 */
export function placeCompare({ position, inset, width } = {}) {
  const pos = readPosition(position);
  const [v, h] = pos.split('-');
  const I = insetOf(inset);
  const w = Number.isFinite(width) ? width : 1280;
  const narrow = w <= NARROW_MAX;
  const inHeader = v === 'top' && h === 'center' && !narrow && I.centreTop !== null && w >= I.centreMinWidth;
  const below = I.header ? I.header + GAP : EDGE;
  const fabTop = inHeader ? I.centreTop : below;
  const trayTop = (inHeader ? Math.max(I.header, fabTop + FAB_H) : fabTop + FAB_H) + GAP;
  const sideL = narrow ? EDGE : I.left;
  const sideR = narrow ? EDGE : I.right;
  const edge = h === 'left' ? `left:${sideL}px;` : h === 'right' ? `right:${sideR}px;` : 'left:50%;transform:translateX(-50%);';
  const fabCss = `${v === 'top' ? `top:${fabTop}px;` : `bottom:${FAB_BOTTOM}px;`}${edge}`;
  const trayV = v === 'top' ? `top:${trayTop}px;` : `bottom:${narrow ? EDGE : TRAY_BOTTOM}px;`;
  const trayH = narrow ? 'left:8px;right:8px;' : h === 'left' ? `left:${sideL}px;` : h === 'right' ? `right:${sideR}px;` : 'left:50%;';
  return {
    position: pos, vertical: v, horizontal: h, narrow, inHeader,
    fab: { top: v === 'top' ? fabTop : null, bottom: v === 'bottom' ? FAB_BOTTOM : null, compact: narrow, css: fabCss },
    tray: { top: v === 'top' ? trayTop : null, bottom: v === 'bottom' ? (narrow ? EDGE : TRAY_BOTTOM) : null, centered: !narrow && h === 'center', css: trayV + trayH },
  };
}

const AREAS = ['sync', 'local'];

/** The stored position: storage.sync's if it holds one, else storage.local's, else the default. `storage` is chrome.storage. */
export async function readStoredPosition(storage) {
  for (const area of AREAS) {
    try {
      const got = await storage?.[area]?.get(POSITION_KEY);
      const p = parsePosition(got?.[POSITION_KEY]);
      if (p) return p;
    } catch { /* this area is not there, try the next */ }
  }
  return POSITION_DEFAULT;
}

/** Keeps a position in storage.sync, or in storage.local where sync fails. Returns the area written, or null. */
export async function writeStoredPosition(storage, position) {
  const p = parsePosition(position);
  if (!p) return null;
  try {
    await storage.sync.set({ [POSITION_KEY]: p });
    // A copy left in local from a time sync was down would otherwise answer if sync is later emptied.
    try { await storage.local.remove(POSITION_KEY); } catch { /* none to remove */ }
    return 'sync';
  } catch { /* fall through to local */ }
  try {
    await storage.local.set({ [POSITION_KEY]: p });
    return 'local';
  } catch { return null; }
}
