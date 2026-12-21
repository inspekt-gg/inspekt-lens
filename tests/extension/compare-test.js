#!/usr/bin/env node
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const fileUrl = (...p) => pathToFileURL(path.join(REPO, ...p)).href;
const sample = (name) => require(path.join(__dirname, 'samples', name));
const RUNTIME = require('fs').readFileSync(path.join(REPO, 'extension', 'content', 'runtime.js'), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));

function fakeClock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms), fn }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    async advance(ms) {
      const end = t + ms;
      await flush();
      for (;;) {
        const next = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
        await flush();
      }
      t = end;
      await flush();
    },
  };
}

function fakeNet() {
  const calls = [];
  const request = (url, signal) => new Promise((resolve, reject) => {
    const call = { url, done: false };
    call.respond = async (res) => { call.done = true; resolve(res); await flush(); await flush(); };
    signal.addEventListener('abort', () => { call.done = true; const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    calls.push(call);
  });
  return { calls, request, open: () => calls.filter((c) => !c.done) };
}

const OK = () => ({ status: 200, headers: { 'content-type': 'image/webp', 'x-cs2-counted': '1' }, payload: { type: 'image/webp', bytes: new Uint8Array([1]).buffer } });
const ERR = (status, code, retryAfter) => ({ status, headers: { 'content-type': 'application/json', ...(retryAfter != null ? { 'retry-after': String(retryAfter) } : {}) }, json: { code } });
const G = (n) => `https://inspekt.gg/api/still?id=ak47_cu_ak47_cobra_gen&wear=0.${n}&view=hero&bg=transparent&w=320&h=240&wait=1`;
const C = (n) => `https://inspekt.gg/api/still?id=ak47_cu_ak47_cobra_gen&wear=0.${n}&view=hero&bg=transparent&w=1200&h=630&wait=1`;

async function main() {
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  await import(fileUrl('extension', 'sites', 'csfloat.js'));
  await import(fileUrl('extension', 'sites', 'tradeit.js'));
  const K = await import(fileUrl('extension', 'lib', 'compare.js'));
  const P = await import(fileUrl('extension', 'lib', 'params.js'));
  const Q = await import(fileUrl('extension', 'lib', 'queue.js'));
  const L = globalThis.__inspektLens;
  const csfloat = L.adapters.find((a) => a.name === 'csfloat');
  const tradeit = L.adapters.find((a) => a.name === 'tradeit');
  const u = (s) => new URL(s);

  console.log('\n1. the cost rule and the tile');
  check('a still counts one render up to 1600 x 1600, and one more for each 1600 x 1600 of area past it',
    [[1600, 1600], [1601, 1600], [3200, 1600], [3201, 1600]].map(([w, h]) => K.stillUnits(w, h)), [1, 2, 2, 3]);
  check('a standard tile is 1200 x 630 whatever the server offers', [K.tileSize('standard', 0), K.tileSize('standard', 4096)], [[1200, 630], [1200, 630]]);
  check('an HQ tile keeps that shape at the server\'s bound, up to 2560',
    [K.tileSize('hq', 2560), K.tileSize('hq', 2048), K.tileSize('hq', 4096), K.tileSize('hq', 1601)],
    [[2560, 1344], [2048, 1075], [2560, 1344], [1601, 841]]);
  check('  and is not offered when the server offers 1600 or less', [K.tileSize('hq', 0), K.tileSize('hq', 1600), K.tileSize('hq', undefined)], [null, null, null]);
  check('  a 2560 x 1344 HQ tile counts 2 renders, a 2048 x 1075 one counts 1', [K.stillUnits(2560, 1344), K.stillUnits(2048, 1075)], [2, 1]);

  console.log('\n2. what can be compared');
  const store = tradeit.tap.parse(sample('tradeit-inventory-grid.json'), u('https://tradeit.gg/api/v2/inventory/data?context=store')).map(L.normalizeItem);
  const res = { catalogId: 'x' };
  check('the tradeit.gg store grid: the knife stack and the case stack are left out, the one exact knife is in',
    store.map((i) => K.eligibility(i, res)), [{ ok: false, reason: 'stack', count: 765 }, { ok: true }, { ok: false, reason: 'stack', count: 12 }]);
  check('  and a stack says to open it', K.leftOutText(K.eligibility(store[2], res)), 'This is a stack. Open it to pick one of its items for Compare.');
  check('  a card whose markup shows a stack is one before its item arrives, and after',
    [K.eligibility(undefined, undefined, false, true).reason, K.eligibility(store[1], res, false, true).reason, K.eligibility(store[1], res, false, false).ok],
    ['stack', 'stack', true]);
  check('an item the catalog does not know is left out, one not yet resolved waits, one with no item waits',
    [K.eligibility(store[1], { catalogId: null }), K.eligibility(store[1], undefined), K.eligibility(undefined, res)],
    [{ ok: false, reason: 'not_in_catalog' }, { ok: false, reason: 'pending' }, { ok: false, reason: 'pending' }]);
  const fb = csfloat.tap.parse(sample('csfloat-listings-fade-blue.json')).map(L.normalizeItem);
  check('every CSFloat listing is one exact item', fb.every((i) => K.eligibility(i, res).ok), true);
  check('a card no listing stands behind says so, and a card still waiting for its item does not',
    [K.eligibility(undefined, undefined, true), K.eligibility(undefined, undefined, false), K.eligibility(store[1], res, true)],
    [{ ok: false, reason: 'unmatched' }, { ok: false, reason: 'pending' }, { ok: true }]);
  ok('  the unmatched card\'s title says why and what to do', /could not match this card to its listing/.test(K.leftOutText({ reason: 'unmatched' })) && /Reload the page/.test(K.leftOutText({ reason: 'unmatched' })));

  console.log('\n3. the selection');
  const ids = Array.from({ length: 20 }, (_, i) => `L${i}`);
  check('the cap is 12, and 3 in 3D', [K.COMPARE_MAX, K.COMPARE_3D_MAX], [12, 3]);
  const twelve = new Set(K.firstOnPage(ids));
  check('"First 12" is the first 12 on the page, in page order', [twelve.size, [...twelve][0], [...twelve][11]], [12, 'L0', 'L11']);
  check('a 13th is refused and the selection is as it was', [K.toggle(twelve, 'L15', true).refused, K.toggle(twelve, 'L15', true).selected.size], ['cap', 12]);
  const less = K.toggle(twelve, 'L3', false).selected;
  check('one off, then a new one on', [less.size, K.toggle(less, 'L15', true).selected.has('L15'), K.toggle(less, 'L15', true).refused], [11, true, null]);
  check('picking one already in changes nothing', K.toggle(twelve, 'L1', true).selected.size, 12);
  const m = K.toggle(K.toggle(new Map(), 'b', true, 12, { n: 2 }).selected, 'a', true, 12, { n: 1 }).selected;
  check('a Map of picks keeps what was picked, in the order picked', [...m], [['b', { n: 2 }], ['a', { n: 1 }]]);
  check('the tray counts', [K.countText(0), K.countText(5)], ['Pick up to 12 listings', '5 of 12 picked']);
  check('3D opens 1 to 3 picked, and no other number', [K.pick3d([]), K.pick3d(['a']), K.pick3d(['a', 'b', 'c']), K.pick3d(['a', 'b', 'c', 'd'])],
    [null, ['a'], ['a', 'b', 'c'], null]);
  check('a tile\'s subscriber name round-trips, a colon in the listing id included',
    [K.tileSub('top', 'hq', 'i:00ab'), K.parseTileSub(K.tileSub('top', 'hq', 'i:00ab'))], ['cmp:top:hq:i:00ab', { view: 'top', quality: 'hq', listingId: 'i:00ab' }]);
  ok('  and a card, an HQ side or another view is not one', [null, 'L1', 'hq:front:L1', 'cmp:side:hq:L1', 'cmp:front:huge:L1', 'cmp:0'].every((x) => K.parseTileSub(x) === null));

  console.log('\n4. the order');
  const entries = fb.map((item, order) => ({ item, order }));
  const names = (list) => list.map((e) => e.order);
  check('page order', names(K.sortEntries(entries, 'page')), [0, 1, 2, 3, 4, 5, 6]);
  check('price, dearest first', names(K.sortEntries(entries, 'price')), [4, 6, 1, 3, 2, 5, 0]);
  check('  reversed, cheapest first', names(K.sortEntries(entries, 'price', true)), [0, 5, 2, 3, 1, 6, 4]);
  const byFloat = K.sortEntries(entries, 'float').map((e) => e.item.float);
  ok('float, lowest first', byFloat.every((f, i) => i === 0 || byFloat[i - 1] <= f));
  const byPattern = K.sortEntries(entries, 'pattern').map((e) => e.item.paintSeed);
  ok('pattern, lowest first', byPattern.every((s, i) => i === 0 || byPattern[i - 1] <= s));
  check('fade, highest first, the items with no fade after them in page order',
    K.sortEntries(entries, 'fade').map((e) => [e.order, e.item.fade]),
    [[6, 96.905396], [4, 93.97053], [3, 92.94654], [0, null], [1, null], [2, null], [5, null]]);
  check('  reversed, lowest first, and the ones with none still last',
    names(K.sortEntries(entries, 'fade', true)), [3, 4, 6, 0, 1, 2, 5]);
  check('blue (playside), highest first', K.sortEntries(entries, 'blue').map((e) => [e.order, e.item.blue?.playside ?? null]),
    [[0, 73.87], [1, 70.73], [5, 48.13], [2, 39.12], [3, null], [4, null], [6, null]]);
  check('an unknown sort is page order', names(K.sortEntries(entries, 'colour')), [0, 1, 2, 3, 4, 5, 6]);
  check('ties keep page order', K.sortEntries([{ item: { price: 5 }, order: 1 }, { item: { price: 5 }, order: 0 }], 'price').map((e) => e.order), [0, 1]);
  check('the sorts these CSFloat items can use: all six', K.availableSorts(fb).map((s) => s.key), ['page', 'price', 'float', 'pattern', 'fade', 'blue']);
  const grid = csfloat.tap.parse(sample('csfloat-listings.json')).map(L.normalizeItem);
  check('  a grid with no Fade or Case Hardened: no fade or blue', K.availableSorts(grid).map((s) => s.key), ['page', 'price', 'float', 'pattern']);
  const opened = tradeit.tap.parse(sample('tradeit-inventory-group.json'), u('https://tradeit.gg/api/v2/inventory/data?context=store')).map(L.normalizeItem);
  check('  tradeit.gg\'s exact items: price, float and pattern', K.availableSorts(opened).map((s) => s.key), ['page', 'price', 'float', 'pattern']);
  check('the float, fade and blue sorts say their direction, and so do their reverses',
    K.availableSorts(fb).filter((s) => ['float', 'fade', 'blue'].includes(s.key)).map((s) => [s.label, s.rev]),
    [['Float, low to high', 'Float, high to low'], ['Fade, high to low', 'Fade, low to high'], ['Blue, high to low', 'Blue, low to high']]);
  {
    const CH = (seed, paintIndex = 44) => ({ marketHashName: '★ Karambit | Case Hardened (Field-Tested)', defIndex: 507, paintIndex, paintSeed: seed, float: 0.2 });
    const list = [CH(152), { marketHashName: 'AK-47 | Redline (Field-Tested)', paintSeed: 5, float: 0.2 }, CH(387, 1482), CH(670)]
      .map((item, order) => {
        const g = K.gradeOf(item, { wearRemapMin: 0, wearRemapMax: 1 });
        return { item: g?.blue != null ? { ...item, blue: g.blue } : item, order };
      });
    check('  Blue, high to low: 89, 74.5, 71.5, then the Redline with none; it shows once one item has a blue',
      [K.sortEntries(list, 'blue').map((e) => e.item.paintSeed), K.availableSorts(list.map((e) => e.item)).map((s) => s.key)],
      [[387, 152, 670, 5], ['page', 'float', 'pattern', 'blue']]);
    ok('  content/compare-view.js gives an item the grade\'s blue when the site sent none',
      /if \(item\.blue == null && grade\?\.blue != null\) item = \{ \.\.\.item, blue: grade\.blue \};/.test(require('fs').readFileSync(path.join(REPO, 'extension', 'content', 'compare-view.js'), 'utf8')));
  }
  {
    const M = (seed, float) => ({ marketHashName: 'M4A1-S | Fade (Factory New)', paintSeed: seed, float });
    const list = [M(130, 0.031), { marketHashName: 'AK-47 | Redline (Field-Tested)', paintSeed: 5, float: 0.2 }, M(786, 0.011), M(360, 0.05)]
      .map((item, order) => {
        const g = K.gradeOf(item, { wearRemapMin: 0, wearRemapMax: 0.08 });
        return { item: g?.fade != null ? { ...item, fade: g.fade } : item, order };
      });
    check('Fade, high to low: 99.8, 99.1, 80.0, then the Redline with none',
      K.sortEntries(list, 'fade').map((e) => e.item.paintSeed), [786, 360, 130, 5]);
    check('Float, low to high', K.sortEntries(list, 'float').map((e) => e.item.float), [0.011, 0.031, 0.05, 0.2]);
    check('  and high to low', K.sortEntries(list, 'float', true).map((e) => e.item.float), [0.2, 0.05, 0.031, 0.011]);
  }

  console.log('\n5. the labels');
  check('a Ruby Butterfly: name, price, phase, float, pattern', K.tileLabel(grid[0]),
    { title: '★ Butterfly Knife | Doppler (Factory New)', detail: '$4,868.88 · Ruby · Float 0.015310 · Pattern 328' });
  check('a Fade: its percentage to one place, after the price, where a cut caption keeps it', K.tileLabel(fb[3]).detail, '$205.00 · Fade 92.9% · Float 0.014637 · Pattern 919');
  check('  cut, not rounded, as CSFloat shows it (99.86 is 99.8)', K.tileLabel({ fade: 99.862 }).detail, 'Fade 99.8%');
  check('  and with its grade, the float\'s place in its exterior after the float',
    K.tileLabel(fb[3], K.gradeOf(fb[3], { wearRemapMin: 0, wearRemapMax: 0.08 })).detail, '$205.00 · Fade 92.9% · Float 0.014637 · FN top 21% · Pattern 919');
  check('a Case Hardened: CSFloat\'s blue after the price, the playside then the back, to one decimal as it sends it',
    K.tileLabel(fb[0]).detail.split(' · ').slice(0, 2), ['$38.00', 'Blue 73.9%, back 6.2%']);
  check('the tradeit.gg store\'s Sapphire, at the store\'s price', K.tileLabel(store[1]).detail, '$6,534.51 · Sapphire · Float 0.021527 · Pattern 429');
  check('an item known by its inspect link alone: the name and nothing it does not have', K.tileLabel(L.normalizeItem({ listingId: 'i:x' })),
    { title: 'Item', detail: '' });
  check('a price in another currency still reads', K.formatPrice(1250, 'EUR'), '€12.50');
  check('  and none without a currency', K.formatPrice(1250, null), null);

  console.log('\n6. what HQ costs');
  check('10 standard tiles, 2 already here: 8 renders', K.compareCost({ tiles: 10, cached: 2, w: 1200, h: 630 }),
    { tiles: 10, cached: 2, toFetch: 8, unitsEach: 1, renders: 8, overCap: false });
  check('12 HQ tiles at 2560 x 1344: 24 renders', K.compareCost({ tiles: 12, w: 2560, h: 1344 }).renders, 24);
  check('more to fetch than the session has left is over the cap', K.compareCost({ tiles: 12, cached: 2, w: 1200, h: 630, remaining: 9 }).overCap, true);
  check('the sentence says what one HQ still counts first, then the total',
    [K.hqCostText(K.compareCost({ tiles: 3, w: 2560, h: 1344 }), [2560, 1344]), K.hqCostText(K.compareCost({ tiles: 10, cached: 4, w: 2560, h: 1344 }), [2560, 1344]),
      K.hqCostText(K.compareCost({ tiles: 0, w: 2560, h: 1344 }), [2560, 1344])],
    ['An HQ still at 2560 x 1344 counts 2 renders. 3 items: 6 renders.', 'An HQ still at 2560 x 1344 counts 2 renders. 10 items, 4 already on this computer: 12 renders.',
      'Pick at least one item.']);

  console.log('\n7. the grid on the screen, the keys and the saved picture');
  let fill = true;
  let fitBad = [];
  for (const [W, H] of [[1920, 1080 - 56], [1440, 900 - 56], [1280, 720 - 56], [2560, 1440 - 56], [1024, 768 - 56]]) {
    for (let n = 1; n <= 12; n++) {
      const g = K.gridFit({ n, width: W, height: H, captionH: 50, gap: 12 });
      const usedW = g.cols * g.tileW + (g.cols - 1) * 12;
      const usedH = g.rows * (g.imageH + 50) + (g.rows - 1) * 12;
      if (g.cols * g.rows < n || usedW > W) { fill = false; fitBad.push([W, H, n, 'cells']); }
      if (!g.scroll && usedH > H + 1) { fill = false; fitBad.push([W, H, n, 'rows']); }
      for (let c = 1; c <= n; c++) {
        const r = Math.ceil(n / c);
        const w = Math.min((W - (c - 1) * 12) / c, ((H - (r - 1) * 12) / r - 50) * K.TILE_ASPECT);
        if (!g.scroll && w > g.tileW + 2) { fill = false; fitBad.push([W, H, n, c, 'larger']); }
      }
    }
  }
  ok('1 to 12 tiles on five screens: every tile on screen, and none could be drawn larger', fill || console.log(fitBad.slice(0, 5)));
  const g10 = K.gridFit({ n: 10, width: 1888, height: 992, captionH: 50, gap: 12 });
  ok(`10 tiles on a 1920 x 1080 screen: ${g10.cols} x ${g10.rows}, each still ${g10.tileW} x ${g10.imageH}, no scrolling`, !g10.scroll && g10.tileW >= 400);
  const g1 = K.gridFit({ n: 1, width: 1888, height: 992, captionH: 50, gap: 12 });
  ok(`one tile takes the screen: ${g1.tileW} x ${g1.imageH}`, g1.tileW >= 1700 && g1.imageH + 50 <= 992);
  const narrow = K.gridFit({ n: 12, width: 360, height: 600, captionH: 50, gap: 12 });
  check('12 on a phone: one column at full width, and the grid scrolls', [narrow.cols, narrow.scroll, narrow.tileW], [1, true, 360]);
  check('the arrow keys run through the rows, and up and down stop at the edge',
    [K.moveFocus(3, 'ArrowRight', 10, 4), K.moveFocus(4, 'ArrowLeft', 10, 4), K.moveFocus(1, 'ArrowDown', 10, 4), K.moveFocus(7, 'ArrowDown', 10, 4),
      K.moveFocus(1, 'ArrowUp', 10, 4), K.moveFocus(9, 'ArrowRight', 10, 4), K.moveFocus(0, 'ArrowLeft', 10, 4), K.moveFocus(5, 'Home', 10, 4), K.moveFocus(5, 'End', 10, 4), K.moveFocus(5, 'a', 10, 4)],
    [4, 3, 5, 7, 1, 9, 0, 0, 9, null]);
  let inside = true;
  let fits = true;
  let never = true;
  const bad = [];
  for (const [tw, th] of [[1200, 630], [2560, 1344], [2048, 1075]]) {
    for (let n = 1; n <= 12; n++) {
      const lay = K.compareLayout({ n, tileW: tw, tileH: th });
      if (lay.pixels > K.PNG_MAX_PIXELS || lay.width > K.CANVAS_MAX_SIDE || lay.height > K.CANVAS_MAX_SIDE) { fits = false; bad.push([tw, n, 'fit']); }
      if (lay.scale > 1) never = false;
      const rects = Array.from({ length: n }, (_, i) => lay.rect(i));
      for (const r of rects) {
        if (r.x < 0 || r.y < 0 || r.x + lay.cell.w > lay.width || r.labelY + lay.labelH > lay.height - lay.footH) { inside = false; bad.push([tw, n, 'inside']); break; }
      }
      for (let a = 0; a < rects.length && inside; a++) {
        for (let b = a + 1; b < rects.length; b++) {
          const A = rects[a]; const B = rects[b];
          if (A.x < B.x + lay.cell.w && B.x < A.x + lay.cell.w && A.y < B.y + lay.cell.h && B.y < A.y + lay.cell.h) { inside = false; bad.push([tw, n, 'overlap']); break; }
        }
      }
    }
  }
  ok('the saved picture, 1 to 12 tiles at three sizes: within 50 Mpx and 16,384 px a side', fits || console.log(bad.slice(0, 5)));
  ok('  every tile inside the picture, above the footer, none overlapping', inside || console.log(bad.slice(0, 5)));
  ok('  never scaled up', never);
  const h12 = K.compareLayout({ n: 12, tileW: 2560, tileH: 1344 });
  ok(`  12 HQ tiles with labels, 4 across, are drawn at ${Math.round(h12.scale * 100)}% to fit`, h12.cols === 4 && h12.rows === 3 && h12.scale > 0.95 && h12.scale < 1);
  check('  12 standard tiles at full size', K.compareLayout({ n: 12, tileW: 1200, tileH: 630 }).scale, 1);

  console.log('\n8. the compare lane');
  function rig(options = {}) {
    const clock = fakeClock();
    const net = fakeNet();
    const delivered = [];
    const failed = [];
    const q = new Q.RenderQueue({
      request: net.request,
      deliver: (url, payload, subIds) => delivered.push({ url, subIds }),
      fail: (url, reason, subIds) => failed.push({ url, reason, subIds }),
      now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    }, { cancelGraceMs: 0, concurrency: 3, ...options });
    q.setKeyState('ok');
    q.setEnabled(true);
    return { q, clock, net, delivered, failed };
  }
  {
    const { q, net } = rig();
    const open = (w) => net.open().filter((c) => c.url.includes(`w=${w}`)).map((c) => c.url);
    for (let i = 0; i < 6; i++) q.want(`9|cmp:${i}`, C(i), true, { lane: 'compare' });
    await flush(); await flush();
    check('two compare tiles in flight by default, in the order asked for', open(1200), [C(0), C(1)]);
    check('  the snapshot says so', [q.snapshot().compare, q.snapshot().compareConcurrency], [{ queued: 4, rendering: 2 }, 2]);
    for (let i = 0; i < 4; i++) q.want(`1|g${i}`, G(i));
    await flush(); await flush();
    check('four grid cards arrive: three go out at the grid\'s own concurrency, beside the two tiles',
      [open(320).length, open(1200)], [3, [C(0), C(1)]]);
    await net.calls[0].respond(OK());
    check('a tile done while a grid card waits for a grid slot: no tile takes its turn',
      [open(320).length, open(1200), q.snapshot().compare.queued], [3, [C(1)], 4]);
    for (const c of net.open().filter((x) => x.url.includes('w=320'))) await c.respond(OK());
    check('the last grid card goes, and with no grid card waiting the tiles carry on, two at a time, in order',
      [open(320), open(1200)], [[G(3)], [C(1), C(2)]]);
    q.setCompareConcurrency(3);
    await flush(); await flush();
    check('set to 3, a third goes', open(1200), [C(1), C(2), C(3)]);
  }
  {
    const { q, net, clock } = rig();
    for (let i = 0; i < 3; i++) q.want(`9|cmp:${i}`, C(i), true, { lane: 'compare' });
    await flush(); await flush();
    await net.open()[0].respond(ERR(429, 'rate_limited', 30));
    check('a 429 that is not the quota pauses the compare lane alone', [q.state, q.comparePausedUntil > clock.now(), q.pausedUntil], ['running', true, 0]);
    q.want('1|g0', G(0));
    await flush(); await flush();
    ok('  a grid card goes out meanwhile', net.open().some((c) => c.url === G(0)));
    const before = net.calls.length;
    await clock.advance(10_000);
    check('  no new tile within the pause', net.calls.filter((c) => c.url.includes('w=1200')).length, before - 1);
    await clock.advance(21_000);
    ok('  and after it the tiles go again', net.open().filter((c) => c.url.includes('w=1200')).length === 2);
  }
  {
    const { q, net, failed } = rig();
    for (let i = 0; i < 4; i++) q.want(`9|cmp:${i}`, C(i), true, { lane: 'compare' });
    q.want('1|g0', G(0));
    await flush(); await flush();
    const tile = net.open().find((c) => c.url === C(0));
    await tile.respond(ERR(429, 'quota_exceeded', 86400));
    check('the month\'s quota pauses both lanes', [q.state, q.blocked()?.code], ['paused', 'quota_exceeded']);
    check('  and the waiting tiles fail at once with the reason, so the page can say it',
      failed.map((f) => [f.subIds[0], f.reason.code]).sort(), [['9|cmp:0', 'quota_exceeded'], ['9|cmp:2', 'quota_exceeded'], ['9|cmp:3', 'quota_exceeded']]);
  }
  {
    const { q, net } = rig();
    for (let i = 0; i < 2; i++) q.want(`9|cmp:${i}`, C(i), true, { lane: 'compare' });
    q.setEnabled(false);
    await flush(); await flush();
    check('the grid toggle going off leaves the tiles running', net.open().length, 2);
    check('  and a tile is wanted with the toggle off', q.want('9|cmp:5', C(5), true, { lane: 'compare' }), true);
    check('  where a card is not', q.want('1|g9', G(9)), false);
  }
  {
    const { q, net } = rig({ concurrency: 1, compareConcurrency: 1 });
    q.want('1|g0', G(0));
    q.want('9|cmp:0', C(7), true, { lane: 'compare' });
    q.want('1|hq:front:x', C(7), true, { always: true });
    await flush(); await flush();
    check('a tile the HQ view also wants is a grid job and goes first', net.open().map((c) => c.url), [G(0)].concat([]));
    await net.open()[0].respond(OK());
    check('  then the shared one, once, for both', net.open().map((c) => c.url), [C(7)]);
  }
  {
    const { q } = rig();
    q.want('9|cmp:0', C(1), false, { lane: 'compare' });
    check('a tile wanted as not visible still counts as wanted (the page has no cards)', q.jobs.size, 1);
  }

  console.log('\n9. the tile URL and the words');
  const row = { id: 'ak47_cu_ak47_cobra_gen', weapon: 'weapon_ak47', wearRemapMin: 0.1, wearRemapMax: 0.7 };
  const item = { listingId: 'a', float: 0.25, paintSeed: 12, stickers: [], charm: null, inspectLink: '' };
  const q2560 = Object.fromEntries(new URL(P.buildStillUrl(item, row, { view: 'front', w: 2560, h: 1344 })).searchParams);
  check('an HQ tile at 2560 x 1344 is asked for at that size', [q2560.w, q2560.h, q2560.view, q2560.bg], ['2560', '1344', 'front', 'transparent']);
  const q2048 = Object.fromEntries(new URL(P.buildStillUrl(item, row, { view: 'hero', w: 2048, h: 1075 })).searchParams);
  check('  at 2048 x 1075 too', [q2048.w, q2048.h], ['2048', '1075']);
  const odd = Object.fromEntries(new URL(P.buildStillUrl(item, row, { w: 2560, h: 1440 })).searchParams);
  check('any other size falls back to the smallest, as it always did', [odd.w, odd.h], ['320', '240']);
  check('the standard tile is the HQ view\'s 1200 x 630, so the two share a cached still', P.buildStillUrl(item, row, { view: 'front', w: 1200, h: 630 }),
    P.buildHqUrls(item, row).front);
  check('the four views /api/still draws are the view switcher\'s', K.COMPARE_VIEWS.map((v) => new URL(P.buildStillUrl(item, row, { view: v, w: 1200, h: 630 })).searchParams.get('view')),
    ['front', 'back', 'hero', 'top']);
  check('a refusal says why, in the popup\'s words', [K.failureText({ code: 'quota_exceeded' }), K.failureText({ code: 'hq_unavailable' }), K.failureText({ status: 503 })],
    ["This key has used this billing period's renders. They come back when the period resets.", 'HQ stills larger than 1600 px are not offered to this key.', 'The render failed (503). Retry it.']);
  check('plan_required names the ended trial, the dashboard address and the popup\'s Retry now', K.failureText({ status: 402, code: 'plan_required' }),
    'This key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan, then press Retry now in the Inspekt Lens popup.');
  check('extension_only says the Lens key works only here',
    K.failureText({ status: 403, code: 'extension_only' }), 'This key is on the Lens plan and works only here. If you see this, update the extension.');
  const lensMsg = 'Too many requests: a Lens account is limited to 300 stills and 3D views a minute, which is more than one person browsing asks for. Retry in 12s.';
  check('the Lens per-minute 429 names its limit and the wait from the answer',
    K.failureText({ status: 429, code: 'rate_limited', message: lensMsg }), 'Lens is limited to 300 renders a minute; it resumes in 12 s.');
  check('  the wait comes from Retry-After when the caller has it', K.lensRateText({ status: 429, code: 'rate_limited', message: lensMsg }, 7.2),
    'Lens is limited to 300 renders a minute; it resumes in 8 s.');
  check('  a burst 429 on another plan keeps the old sentence', K.failureText({ status: 429, code: 'rate_limited', message: 'Too many requests: 10 every 10 seconds.' }),
    'inspekt.gg asked for a pause. Retry in a minute.');
  const bg = require('fs').readFileSync(path.join(REPO, 'extension', 'background.js'), 'utf8');
  ok('background.js queues each tile in the compare lane under its subscriber name',
    /queue\.want\(sub\(t\.listingId\), t\.url, true, \{ lane: 'compare' \}\)/.test(bg) && /tileSub\(view, quality, id\)/.test(bg));
  ok('  only the secret key compares, and no needs_secret_key code is left', /case 'secret': return null;/.test(bg) && !/case 'publishable'/.test(bg) && !/needs_secret_key/.test(bg));
  ok('the compare page in an extension tab is gone: /embed would refuse its origin',
    !require('fs').existsSync(path.join(REPO, 'extension', 'compare.html')) && !/compare\.html/.test(bg));
}

async function onAPage() {
  console.log('\n10. picking on a page');
  const { FakeDocument, FakeWindow } = require('./fake-dom');
  await import(pathToFileURL(path.join(REPO, 'extension', 'content', 'adapter-api.js')).href);
  await import(pathToFileURL(path.join(REPO, 'extension', 'content', 'theme.js')).href);
  await import(pathToFileURL(path.join(REPO, 'extension', 'content', 'modal.js')).href);
  await import(pathToFileURL(path.join(REPO, 'extension', 'content', 'compare.js')).href);
  const K = await import(fileUrl('extension', 'lib', 'compare.js'));
  const L = globalThis.__inspektLens;
  const doc = new FakeDocument();
  const win = new FakeWindow(doc);
  win.innerHeight = 1080;
  win.innerWidth = 1920;
  doc.defaultView = win;
  const log = [];
  win.getComputedStyle = (el) => { log.push('read'); return { position: el.getAttribute('data-pos') || 'static', paddingRight: '0px' }; };
  const pageSaw = [];
  doc.addEventListener('click', (e) => pageSaw.push(e.target));
  doc.addEventListener('keydown', (e) => pageSaw.push(e.key));
  const cards = [];
  for (let i = 0; i < 15; i++) {
    const card = doc.createElement('div');
    const mount = doc.createElement('div');
    if (i === 0) mount.setAttribute('data-pos', 'relative');
    if (i === 1) mount.setAttribute('style', 'width: 10px');
    const pic = doc.createElement('img');
    mount.append(pic);
    card.append(mount);
    doc.body.append(card);
    const set = mount.setAttribute.bind(mount);
    mount.setAttribute = (n, v) => { if (n === 'style') log.push('write'); return set(n, v); };
    const add = mount.appendChild.bind(mount);
    mount.appendChild = (n) => { log.push('write'); return add(n); };
    const listingId = `L${i}`;
    const item = i === 14 ? { listingId, stack: 3 } : { listingId, marketHashName: `AK-47 | Item ${i}`, float: 0.1 + i / 100, paintSeed: i, price: 1000 - i * 10, currency: 'USD' };
    const grade = i === 3 ? K.gradeOf(item, { wearRemapMin: 0, wearRemapMax: 1 }) : null;
    cards.push({ listingId, card, picture: pic, item, resolved: { catalogId: 'ak47_x', studioUrl: `https://inspekt.gg/?s=ak47_x&seed=${i}`, title: `AK-47 | Item ${i}`, facts: [], grade } });
  }
  let reads = 0;
  const sent = [];
  const embeds = [];
  let listPage = true;
  L.compare.attach({
    doc, win, cards: () => { reads++; return cards; }, send: (m) => { sent.push(m); return true; },
    listPage: () => listPage, settings: () => ({ compareButton: true }), site: 'https://csfloat.com',
    embed: (item, view) => { embeds.push([item.listingId, view]); return Promise.resolve(item.listingId === 'L4' ? { error: { code: 'origin_not_allowed' } } : { url: `https://inspekt.gg/embed?s=ak47_x&view=${view}&key=t` }); },
  });
  const ctl = doc.documentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE');
  ok('the control hangs off <html> in a closed shadow root', ctl && ctl.shadow.mode === 'closed');
  const style = ctl.shadow.findTag('style')[0].textContent;
  ok('  in the theme: the tokens, the glass and the accent, and no blue of its own',
    /--il-accent: #ff6b2c/.test(style) && /var\(--il-surface-glass-strong\)/.test(style) && !/#7aa7ff/i.test(style));
  const fab = ctl.shadow.find('fab');
  check('  the control carries the brand mark and the word', [fab.findTag('svg').length > 0, fab.textContent], [true, 'Compare']);
  const tray = ctl.shadow.find('tray');
  check('not picking, the tray is hidden and no card was read', [tray.hidden, reads], [true, 0]);
  check('  and nothing was written into the page\'s cards', log, []);

  doc.dispatch(fab, 'click');
  const picks = cards.map((c) => c.picture.parentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE-PICK'));
  check('picking, every card has an overlay and the tray shows', [picks.every(Boolean), tray.hidden, fab.hidden], [true, false, true]);
  const firstWrite = log.indexOf('write');
  check('  every computed position was read before the first write', [log.filter((x) => x === 'read').length, log.lastIndexOf('read') < firstWrite], [15, true]);
  check('  a static mount is made relative, and one already positioned is left alone',
    [cards[2].picture.parentElement.getAttribute('style'), cards[0].picture.parentElement.getAttribute('style')], ['position: relative;', null]);
  check('nothing is picked to start with, and the stack says why it is out',
    [picks.slice(0, 14).every((p) => p.shadow.find('frame').className === 'frame off'), picks[14].shadow.find('tag').textContent, tray.find('count').textContent],
    [true, 'Stack', 'Pick up to 12 listings']);
  const go = tray.find('go');
  check('  and Compare waits for a pick', go.disabled, true);
  doc.dispatch(picks[3], 'click');
  doc.dispatch(picks[1], 'click');
  const f3 = picks[3].shadow.find('frame');
  check('a click picks a listing, which wears the accent and its number, and the page never hears the click',
    [f3.className, picks[3].shadow.find('box').textContent, picks[1].shadow.find('box').textContent, f3.getAttribute('aria-checked'), pageSaw.length],
    ['frame on', '1', '2', 'true', 0]);
  check('  the tray counts them, and lights a dot each', [tray.find('count').textContent, tray.findAll('on').length, go.textContent, go.disabled], ['2 of 12 picked', 2, 'Compare 2', false]);
  doc.dispatch(picks[5].shadow.find('frame'), 'keydown', { key: ' ' });
  check('Space on a focused overlay picks it too', picks[5].shadow.find('frame').className, 'frame on');
  doc.dispatch(picks[1], 'click');
  check('a second click puts it back, and the numbers close up', [picks[1].shadow.find('frame').className, picks[5].shadow.find('box').textContent], ['frame off', '2']);
  for (const i of [0, 2, 4, 6, 7, 8, 9, 10, 11, 12]) doc.dispatch(picks[i], 'click');
  check('12 picked', tray.find('count').textContent, '12 of 12 picked');
  doc.dispatch(picks[13], 'click');
  check('  a 13th is refused, and the tray says so', [picks[13].shadow.find('frame').className, tray.find('say').textContent, tray.find('say').className],
    ['frame off', 'A comparison holds up to 12 listings. Put one back first.', 'say warn']);
  doc.dispatch(picks[14], 'click');
  check('  a stack cannot be picked', picks[14].shadow.find('frame').className, 'frame out');
  const STACK_LINE = 'This is a stack. Open it to pick one of its items for Compare.';
  check('  hovering it says to open it, and a click says so in the tray and picks nothing',
    [picks[14].getAttribute('title'), tray.find('say').textContent, tray.find('say').className, tray.find('count').textContent, pageSaw.length],
    [STACK_LINE, STACK_LINE, 'say warn', '12 of 12 picked', 0]);
  cards[13].stacked = true;
  L.compare.refresh();
  check('a card the adapter marks stacked is out, says Stack, and has the line on hover',
    [picks[13].shadow.find('frame').className, picks[13].shadow.find('tag').textContent, picks[13].getAttribute('title')], ['frame out', 'Stack', STACK_LINE]);
  delete cards[13].stacked;
  L.compare.refresh();
  check('  unmarked, it can be picked again', picks[13].shadow.find('frame').className, 'frame off');
  doc.dispatch(doc.body, 'keydown', { key: 'Escape' });
  check('Escape stops picking: every overlay goes, the picks stay, and the control counts them',
    [cards.map((c) => c.picture.parentElement.children.length).every((n) => n === 1), tray.hidden, fab.hidden, ctl.shadow.find('n').textContent],
    [true, true, false, '12']);
  check('  and each mount\'s style is back exactly', cards.slice(0, 3).map((c) => c.picture.parentElement.getAttribute('style')), [null, 'width: 10px', null]);
  doc.dispatch(fab, 'click');
  doc.dispatch(tray.find('go'), 'click');

  console.log('\n11. the compare view');
  const vh = doc.documentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE-VIEW');
  const V = () => L.compare.state().view;
  ok('Compare opens the view over the page: a <dialog> in the top layer, in a closed shadow root off <html>',
    vh && vh.shadow.mode === 'closed' && doc.topLayer.length === 1 && doc.topLayer[0].tagName === 'DIALOG');
  check('  the tray steps aside while it is open', tray.hidden, true);
  const want0 = sent.filter((m) => m.type === 'compare-want');
  check('  it asks for every pick\'s standard still in the front view, in the order picked',
    [want0.length, want0[0].view, want0[0].quality, want0[0].items.map((i) => i.listingId)],
    [1, 'front', 'standard', ['L3', 'L5', 'L0', 'L2', 'L4', 'L6', 'L7', 'L8', 'L9', 'L10', 'L11', 'L12']]);
  const vs = vh.shadow;
  const tiles = vs.findAll('tile');
  check('  twelve tiles, each with a loading shimmer', [tiles.length, tiles.every((t) => !t.find('skel').hidden && t.find('err').hidden)], [12, true]);
  check('  fitted to a 1920 x 1080 screen with every row on it', [V().cols, /repeat\(4, \d+px\)/.test(vs.find('grid').getAttribute('style'))], [4, true]);
  ok('  the view wears the theme', /--il-accent: #ff6b2c/.test(vs.findTag('style')[0].textContent) && /var\(--il-accent\)/.test(vs.findTag('style')[0].textContent));
  const img = 'data:image/webp;base64,AAAA';
  L.compare.onTiles(['cmp:front:standard:L3', 'cmp:front:standard:L5'], { src: img });
  L.compare.onTiles(['cmp:front:standard:L0'], { reason: { status: 429, code: 'quota_exceeded' } });
  L.compare.onTiles(['L7', 'hq:front:L7'], { src: img });
  const tileOf = (id) => tiles.find((t) => t.getAttribute('data-id') === id);
  check('a still arrives in its tile, and the shimmer goes', [tileOf('L3').findTag('img')[0].getAttribute('src'), tileOf('L3').find('skel').hidden], [img, true]);
  check('a refused one says why, with Retry', [tileOf('L0').find('err').hidden, tileOf('L0').find('err').findTag('p')[0].textContent],
    [false, "This key has used this billing period's renders. They come back when the period resets."]);
  check('  a card\'s picture or an HQ side is not a tile\'s', tileOf('L7').find('skel').hidden, false);
  check('  the bar counts them', vs.find('sub').textContent, '12 items from csfloat.com · 2 of 12 rendered');
  check('  each tile names the item, then price, float, the float\'s grade when the background sent one, and pattern',
    [tileOf('L3').find('name').textContent, tileOf('L3').find('detail').textContent, tileOf('L5').find('detail').textContent],
    ['AK-47 | Item 3', '$9.70 · Float 0.130000 · MW top 75% · Pattern 3', '$9.50 · Float 0.150000 · Pattern 5']);
  check('  and a float bar along the caption\'s top edge, its mark at the float', [tileOf('L3').find('fbar')?.find('at').getAttribute('style'), tileOf('L5').find('fbar')],
    ['left: 13%;', null]);
  check('  with nothing picked the bar says how to pick', vs.find('picked').textContent, 'Tick items to compare in 3D');
  sent.length = 0;
  doc.dispatch(tileOf('L0').find('err').findTag('button')[0], 'click');
  check('Retry asks for that one again', [sent.length, sent[0]?.type, sent[0]?.items.map((i) => i.listingId), tileOf('L0').find('skel').hidden], [1, 'compare-want', ['L0'], false]);

  const tickOf = (id) => tileOf(id).find('check');
  check('each tile has a tick box in its corner, a checkbox, not ticked',
    [tickOf('L3').tagName, tickOf('L3').getAttribute('role'), tickOf('L3').getAttribute('aria-checked'), tickOf('L3').getAttribute('aria-label')],
    ['BUTTON', 'checkbox', 'false', 'Pick AK-47 | Item 3']);
  doc.dispatch(tickOf('L3'), 'click');
  check('a click on the tick box picks the tile', [tileOf('L3').className, tickOf('L3').getAttribute('aria-checked'), vs.find('picked').textContent], ['tile on', 'true', '1 of 12 picked']);
  doc.dispatch(tickOf('L3'), 'click');
  check('  a second click unpicks it', [tileOf('L3').className, tickOf('L3').getAttribute('aria-checked'), V().picked], ['tile', 'false', []]);
  doc.dispatch(tickOf('L3'), 'click');
  check('  the focused tile\'s tick box is in the Tab order, the others are not',
    [tickOf('L3').getAttribute('tabindex'), tickOf('L5').getAttribute('tabindex')], ['0', '-1']);
  const focusOrder = () => V().focus;
  doc.dispatch(tileOf('L3'), 'keydown', { key: 'ArrowRight' });
  check('the right arrow moves to the next tile', focusOrder(), 'L5');
  doc.dispatch(tileOf('L5'), 'keydown', { key: 'ArrowDown' });
  check('  down goes a row on, four along', focusOrder(), 'L6');
  doc.dispatch(tileOf('L6'), 'keydown', { key: ' ' });
  check('  Space picks it', V().picked, ['L3', 'L6']);
  check('  and the page heard none of it', pageSaw.filter((k) => k !== 'Escape'), []);

  const solo = () => doc.documentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-MODAL');
  doc.dispatch(tileOf('L5').find('pic'), 'click');
  await flush();
  check('a click on a tile\'s picture opens that item alone in the 3D window, over the view, picks unchanged',
    [Boolean(solo()), doc.topLayer.length, V().solo, embeds, solo()?.shadow.findTag('iframe').length, V().picked],
    [true, 2, true, [['L5', 'front']], 1, ['L3', 'L6']]);
  check('  its header names the item', solo().shadow.findTag('h2')[0]?.textContent, 'AK-47 | Item 5');
  doc.dispatch(doc.body, 'keydown', { key: 'Escape' });
  check('  Escape closes the window alone: the view is there with its picks, view and order',
    [Boolean(solo()), doc.topLayer.length, V().open, V().solo, V().mode, V().view, V().picked, V().order[0]], [false, 1, true, false, 'grid', 'front', ['L3', 'L6'], 'L3']);
  embeds.length = 0;
  tileOf('L4').focus();
  doc.dispatch(tileOf('L4'), 'keydown', { key: 'Enter' });
  await flush();
  check('Enter on a focused tile opens it too, and an item the window cannot show says why',
    [doc.topLayer.length, embeds, solo()?.shadow.find('code').textContent], [2, [['L4', 'front']], 'origin_not_allowed']);
  doc.dispatch(solo().shadow.find('close'), 'click');
  check('  its close button comes back to the view as it was', [Boolean(solo()), doc.topLayer.length, V().open, V().picked], [false, 1, true, ['L3', 'L6']]);
  embeds.length = 0;

  sent.length = 0;
  const viewBtns = vs.find('seg').findTag('button');
  check('the switcher offers the four views /api/still draws, front on', [viewBtns.map((b) => b.textContent), viewBtns[0].className], [['Front', 'Back', 'Hero', 'Top'], 'on']);
  doc.dispatch(viewBtns[1], 'click');
  const rel = sent.find((m) => m.type === 'compare-release');
  const w1 = sent.find((m) => m.type === 'compare-want');
  check('Back hands back the front stills still on their way and asks for the back',
    [rel.ids.length, rel.ids.every((x) => x.startsWith('cmp:front:standard:')), w1.view, w1.quality, w1.items.length], [10, true, 'back', 'standard', 12]);
  check('  every tile waits again', tiles.every((t) => !t.find('skel').hidden), true);
  for (const t of tiles) L.compare.onTiles([`cmp:back:standard:${t.getAttribute('data-id')}`], { src: img });
  check('  and fills in the back view', [tiles.every((t) => t.find('skel').hidden), vs.find('sub').textContent], [true, '12 items from csfloat.com · Back view']);

  sent.length = 0;
  const hqBtn = vs.findAll('btn').find((b) => b.textContent === 'Re-renderHQ');
  doc.dispatch(hqBtn, 'click');
  const ask = vs.find('ask');
  const plan = sent.find((m) => m.type === 'compare-plan');
  check('Re-render HQ asks what it uses first, for the picked: nothing goes out yet',
    [ask.hidden, plan.view, plan.quality, plan.items.map((i) => i.listingId), sent.some((m) => m.type === 'compare-want'), ask.find('say').textContent],
    [false, 'back', 'hq', ['L3', 'L6'], false, 'Working out what it uses…']);
  const askGo = ask.findAll('primary')[0];
  check('  and cannot start before it knows', askGo.disabled, true);
  L.compare.onMessage({ type: 'compare-plan', reqId: plan.reqId, plan: { refusal: null, blocked: null, hqTile: [2560, 1344], cost: K.compareCost({ tiles: 2, w: 2560, h: 1344 }), remaining: 300, cap: 300 } });
  check('  then says what one HQ still counts, and the total', [ask.find('say').textContent, askGo.disabled],
    ['An HQ still at 2560 x 1344 counts 2 renders. 2 items: 4 renders.', false]);
  sent.length = 0;
  doc.dispatch(ask.find('seg').findTag('button')[1], 'click');
  check('All asks again for every item', sent.find((m) => m.type === 'compare-plan')?.items.length, 12);
  const p2 = sent.find((m) => m.type === 'compare-plan');
  L.compare.onMessage({ type: 'compare-plan', reqId: p2.reqId, plan: { refusal: null, blocked: null, hqTile: [2560, 1344], cost: K.compareCost({ tiles: 12, w: 2560, h: 1344, remaining: 10 }), remaining: 10, cap: 300 } });
  check('  and refuses beforehand what the session cap would refuse', [/has 10 of its 300 renders left/.test(ask.find('say').textContent), askGo.disabled], [true, true]);
  doc.dispatch(ask.find('seg').findTag('button')[0], 'click');
  const p3 = sent.filter((m) => m.type === 'compare-plan').at(-1);
  L.compare.onMessage({ type: 'compare-plan', reqId: p3.reqId, plan: { refusal: null, blocked: null, hqTile: [2560, 1344], cost: K.compareCost({ tiles: 2, w: 2560, h: 1344 }), remaining: 300, cap: 300 } });
  sent.length = 0;
  doc.dispatch(askGo, 'click');
  const wh = sent.find((m) => m.type === 'compare-want');
  check('the HQ still is asked for once it is confirmed, and the question goes', [wh.view, wh.quality, wh.items.map((i) => i.listingId), ask.hidden], ['back', 'hq', ['L3', 'L6'], true]);
  check('  the tile keeps its standard still, with an HQ badge on its way', [tileOf('L3').find('badge').className, tileOf('L3').find('badge').hidden], ['badge hq busy', false]);
  const hqImg = 'data:image/webp;base64,BBBB';
  L.compare.onTiles(['cmp:back:hq:L3'], { src: hqImg });
  L.compare.onTiles(['cmp:back:hq:L6'], { reason: { status: 400, code: 'bad_size' } });
  check('  then shows the HQ still, or says the HQ one failed and keeps the standard one',
    [tileOf('L3').findTag('img')[0].getAttribute('src'), tileOf('L3').find('badge').className, tileOf('L6').find('badge').textContent, tileOf('L6').findTag('img')[0].getAttribute('src')],
    [hqImg, 'badge hq', 'HQ failed', img]);
  check('Save picture is offered once every tile is here, where the browser can draw one', [vs.findAll('icon')[0].disabled, /cannot draw/.test(vs.findAll('icon')[0].getAttribute('title'))], [true, true]);

  const three = vs.findAll('primary').find((b) => /View in 3D/.test(b.textContent));
  check('View in 3D is on for 2 picked', three.disabled, false);
  for (const id of ['L5', 'L8']) doc.dispatch(tickOf(id), 'click');
  check('  and off for 4, saying why', [three.disabled, three.getAttribute('title')], [true, '3D shows up to 3 at once; 4 are picked.']);
  doc.dispatch(tickOf('L8'), 'click');
  doc.dispatch(tickOf('L5'), 'click');
  doc.dispatch(tickOf('L4'), 'click');
  doc.dispatch(three, 'click');
  await flush(); await flush();
  const panes = vs.findAll('pane');
  check('3 picked open side by side in 3D, each asked for in the view on screen',
    [panes.length, embeds, vs.find('three').getAttribute('style')], [3, [['L3', 'back'], ['L4', 'back'], ['L6', 'back']], 'grid-template-columns: repeat(3, minmax(0, 1fr));']);
  const frames = vs.findTag('iframe');
  check('  each a frame of the embed that names this site\'s origin as its referrer, and a refused one says why',
    [frames.length, frames.every((f) => f.getAttribute('referrerpolicy') === 'strict-origin'), panes[1].find('perr').hidden, panes[1].find('code').textContent],
    [2, true, false, 'origin_not_allowed']);
  const posted = [];
  for (const f of frames) f.contentWindow.postMessage = (m, o) => posted.push([f.getAttribute('src'), m, o]);
  const seg3 = vs.findAll('seg').find((s) => s.getAttribute('aria-label') === 'Turn every viewer to');
  doc.dispatch(seg3.findTag('button')[2], 'click');
  check('one switch turns every viewer, through the embed\'s own setView',
    posted.map(([, m, o]) => [m.channel, m.type, m.view, o]), [['cs2embed', 'setView', 'hero', 'https://inspekt.gg'], ['cs2embed', 'setView', 'hero', 'https://inspekt.gg']]);
  win.message({ channel: 'cs2embed', type: 'interactive' }, { origin: 'https://inspekt.gg', source: frames[0].contentWindow });
  win.message({ channel: 'cs2embed', type: 'interactive' }, { origin: 'https://evil.example', source: frames[1].contentWindow });
  check('  a viewer that says it is ready lifts its veil; a message from elsewhere does nothing', [panes[0].find('veil').className, panes[2].find('veil').className], ['veil gone', 'veil']);
  doc.dispatch(doc.body, 'keydown', { key: 'Escape' });
  check('Escape goes back to the grid and takes the frames away', [V().mode, vs.findTag('iframe').length, vs.find('grid').hidden, doc.topLayer.length], ['grid', 0, false, 1]);
  doc.dispatch(three, 'click');
  await flush(); await flush();
  const f2 = vs.findTag('iframe')[0];
  win.message({ channel: 'inspekt-lens/embed-keys', type: 'escape' }, { origin: 'https://inspekt.gg', source: f2.contentWindow });
  check('  and so does Escape pressed inside a viewer', V().mode, 'grid');

  sent.length = 0;
  doc.dispatch(viewBtns[3], 'click');
  doc.dispatch(doc.body, 'keydown', { key: 'Escape' });
  check('Escape in the grid closes the view, handing back every still still out',
    [doc.documentElement.children.some((n) => n.tagName === 'INSPEKT-LENS-COMPARE-VIEW'), doc.topLayer.length, sent.at(-1).type, sent.at(-1).ids.length, sent.at(-1).ids.every((x) => x.startsWith('cmp:top:'))],
    [false, 0, 'compare-release', 12, true]);
  check('  picking carries on with the picks as they were, and focus is back on Compare',
    [tray.hidden, tray.find('go').textContent, doc.activeElement === ctl], [false, 'Compare 12', true]);
  check('  the page heard no Escape', pageSaw.filter((k) => k === 'Escape').length, 0);
  doc.dispatch(tray.findAll('btn').find((b) => b.textContent === 'Clear'), 'click');
  check('Clear empties the picks', tray.find('count').textContent, 'Pick up to 12 listings');
  listPage = false;
  L.compare.refresh();
  check('off a list page the control goes', doc.documentElement.children.some((n) => n.tagName === 'INSPEKT-LENS-COMPARE'), false);
  {
    const d2 = new FakeDocument();
    let has = false;
    L.compare.attach({ doc: d2, win: new FakeWindow(d2), cards: () => [], hasCards: () => has, send: () => true, listPage: () => true, settings: () => ({ compareButton: true }), site: 'https://csfloat.com' });
    L.compare.refresh();
    const drawn = () => d2.documentElement.children.some((n) => n.tagName === 'INSPEKT-LENS-COMPARE');
    const before = drawn();
    has = true;
    L.compare.refresh();
    check('a list page with no cards has no control, and gets one when cards arrive', [before, drawn()], [false, true]);
  }
  L.compare.teardown();

  console.log('\n12. where the control sits');
  const K2 = await import(fileUrl('extension', 'lib', 'compare.js'));
  await import(fileUrl('extension', 'sites', 'dmarket.js'));
  const insetOf = (name) => L.adapters.find((a) => a.name === name).compareInset;
  const csf = insetOf('csfloat');
  const trd = insetOf('tradeit');
  const dmk = insetOf('dmarket');
  check('six places, top centre the default, and anything else reads as the default',
    [K2.POSITIONS.length, K2.POSITION_DEFAULT, K2.readPosition('middle'), K2.readPosition(undefined), K2.readPosition('bottom-left')],
    [6, 'top-center', 'top-center', 'top-center', 'bottom-left']);
  const at = (position, inset, width) => K2.placeCompare({ position, inset, width });
  check('no inset: top centre is 12 px down, and the bar sits 8 px under the control',
    [at('top-center', null, 1440).fab.css, at('top-center', null, 1440).tray.css],
    ['top:12px;left:50%;transform:translateX(-50%);', 'top:54px;left:50%;']);
  check('bottom right is where it was: 96 px up and 20 in, the bar 24 px up',
    [at('bottom-right', null, 1440).fab.css, at('bottom-right', null, 1440).tray.css, at('bottom-right', null, 1440).tray.centered],
    ['bottom:96px;right:20px;', 'bottom:24px;right:20px;', false]);
  check('  and the other bottom and top places follow the same rules',
    ['bottom-left', 'bottom-center', 'top-left', 'top-right'].map((p) => [at(p, null, 1440).fab.css, at(p, null, 1440).tray.css]),
    [['bottom:96px;left:20px;', 'bottom:24px;left:20px;'], ['bottom:96px;left:50%;transform:translateX(-50%);', 'bottom:24px;left:50%;'],
      ['top:12px;left:20px;', 'top:54px;left:20px;'], ['top:12px;right:20px;', 'top:54px;right:20px;']]);
  check('CSFloat at 1440: top centre sits in the header\'s empty middle (18 px down) and the bar below the 70 px header',
    [at('top-center', csf, 1440).inHeader, at('top-center', csf, 1440).fab.top, at('top-center', csf, 1440).tray.top], [true, 18, 78]);
  check('  too narrow for that, it goes 8 px under the header and the bar under it',
    [at('top-center', csf, 1100).inHeader, at('top-center', csf, 1100).fab.top, at('top-center', csf, 1100).tray.top], [false, 78, 120]);
  check('  the top corners are under the header whatever the width, and DMarket\'s left rail is cleared',
    [at('top-left', csf, 1920).fab.top, at('top-right', trd, 1920).fab.top, at('top-left', dmk, 1920).fab.css], [78, 80, 'top:72px;left:76px;']);
  const nar = at('top-center', csf, 500);
  check('under 640 px: the compact control 12 px from its edge and a bar across the width',
    [nar.fab.compact, nar.inHeader, nar.tray.css, at('bottom-right', csf, 500).fab.css, at('bottom-right', csf, 500).tray.css],
    [true, false, 'top:120px;left:8px;right:8px;', 'bottom:96px;right:12px;', 'bottom:12px;left:8px;right:8px;']);
  const gaps = {
    csfloat: [[1440, 523, 1046], [1280, 523, 886], [1024, 433, 710]],
    tradeit: [[1440, 526, 1252], [1280, 526, 1092], [1024, 511, 844]],
    dmarket: [[1440, 219, 882], [1280, 219, 722]],
  };
  const insets = { csfloat: csf, tradeit: trd, dmarket: dmk };
  const rows = Object.entries(gaps).flatMap(([name, list]) => list.map(([w, l, r]) => {
    const fits = w / 2 - 80 >= l + 8 && w / 2 + 80 <= r - 8;
    return [name, w, fits, at('top-center', insets[name], w).inHeader];
  }));
  check('each market\'s measured widths: in the header only where it clears the header\'s controls', rows.filter((x) => x[2] !== x[3]), []);
  check('  the control (34 px) fits inside every header it sits in',
    Object.values(insets).map((i) => i.centreTop >= 0 && i.centreTop + 34 <= i.header), [true, true, true]);
  check('an inset is held to numbers in range', K2.insetOf({ header: -5, centreTop: 'x', centreMinWidth: 99999, left: 1.6 }),
    { header: 0, centreTop: null, centreMinWidth: 4000, left: 2, right: 20 });

  const area = (data = {}, fail = false) => ({
    data,
    get: async (k) => { if (fail) throw new Error('no sync'); return { [k]: data[k] }; },
    set: async (o) => { if (fail) throw new Error('no sync'); Object.assign(data, o); },
    remove: async (k) => { delete data[k]; },
  });
  check('read: sync first, then local, then the default',
    [await K2.readStoredPosition({ sync: area({ comparePosition: 'bottom-left' }), local: area({ comparePosition: 'top-right' }) }),
      await K2.readStoredPosition({ sync: area({}), local: area({ comparePosition: 'top-right' }) }),
      await K2.readStoredPosition({ sync: area({}, true), local: area({ comparePosition: 'bottom-center' }) }),
      await K2.readStoredPosition({ sync: area({ comparePosition: 'nowhere' }), local: area({}) }),
      await K2.readStoredPosition(undefined)],
    ['bottom-left', 'top-right', 'bottom-center', 'top-center', 'top-center']);
  const wsync = area({}); const wlocal = area({ comparePosition: 'top-left' });
  check('write: to sync, and the older local copy goes',
    [await K2.writeStoredPosition({ sync: wsync, local: wlocal }, 'bottom-right'), wsync.data.comparePosition, 'comparePosition' in wlocal.data], ['sync', 'bottom-right', false]);
  const fsync = area({}, true); const flocal = area({});
  check('  with no sync it goes to local, and a value that is not a place is refused',
    [await K2.writeStoredPosition({ sync: fsync, local: flocal }, 'top-right'), flocal.data.comparePosition, await K2.writeStoredPosition({ sync: wsync, local: wlocal }, 'moon')],
    ['local', 'top-right', null]);

  const listeners = [];
  const syncArea = area({ comparePosition: 'bottom-right' });
  globalThis.chrome = { storage: { sync: syncArea, local: area({}), onChanged: { addListener: (f) => listeners.push(f), removeListener: (f) => listeners.splice(listeners.indexOf(f), 1) } } };
  win.innerWidth = 1920;
  L.compare.attach({
    doc, win, cards: () => [], send: () => true, listPage: () => true, settings: () => ({ compareButton: true }), site: 'https://csfloat.com', inset: csf,
  });
  const ctl2 = () => doc.documentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE');
  check('nothing is drawn before the stored place is read', ctl2(), undefined);
  await flush(); await flush();
  const css2 = () => [ctl2().shadow.find('fab').getAttribute('style'), ctl2().shadow.find('tray').getAttribute('style'), ctl2().shadow.find('fab').className, ctl2().shadow.find('tray').className];
  check('the control opens where the profile keeps it, with the bar to match', css2(), ['bottom:96px;right:20px;', 'bottom:24px;right:20px;', 'fab', 'tray']);
  check('  below the 3D window and the HQ view in the stack, so they cover it', /z-index: 2147483646/.test(ctl2().getAttribute('style')), true);
  await syncArea.set({ comparePosition: 'top-center' });
  for (const f of [...listeners]) f({ comparePosition: { newValue: 'top-center' } }, 'sync');
  await flush(); await flush();
  check('a change in storage moves it at once, with no reload: top centre, in the header',
    css2(), ['top:18px;left:50%;transform:translateX(-50%);', 'top:78px;left:50%;', 'fab', 'tray c top']);
  for (const f of [...listeners]) f({ somethingElse: { newValue: 1 } }, 'sync');
  win.innerWidth = 1100;
  for (const l of win.listeners.filter((x) => x.type === 'resize')) l.fn();
  check('  a narrower window drops it under the header',
    css2().slice(0, 2), ['top:78px;left:50%;transform:translateX(-50%);', 'top:120px;left:50%;']);
  win.innerWidth = 500;
  for (const l of win.listeners.filter((x) => x.type === 'resize')) l.fn();
  check('  and a phone width gets the compact control and a full-width bar',
    css2(), ['top:78px;left:50%;transform:translateX(-50%);', 'top:120px;left:8px;right:8px;', 'fab compact', 'tray top']);
  doc.dispatch(ctl2().shadow.find('fab'), 'click');
  check('  picking, the bar is where it was placed',
    [ctl2().shadow.find('tray').hidden, ctl2().shadow.find('tray').getAttribute('style')], [false, 'top:120px;left:8px;right:8px;']);
  check('  the position is on the state for a look from the console', L.compare.state().position, 'top-center');
  L.compare.teardown();
  check('teardown takes the listeners away', [listeners.length, win.listeners.filter((x) => x.type === 'resize').length], [0, 0]);
  delete globalThis.chrome;

  const fs = require('fs');
  const popupHtml = fs.readFileSync(path.join(REPO, 'extension', 'popup.html'), 'utf8');
  check('the popup\'s Compare button position is a group of the six places, in page order',
    [...popupHtml.matchAll(/name="comparePosition" value="([a-z-]+)"/g)].map((m) => m[1]),
    ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right']);
  const popupJs = fs.readFileSync(path.join(REPO, 'extension', 'popup.js'), 'utf8');
  ok('  it writes through writeStoredPosition and follows storage.sync and storage.local changes',
    /writeStoredPosition\(chrome\.storage, position\)/.test(popupJs) && /area === 'sync' \|\| area === 'local'\) && POSITION_KEY in changes/.test(popupJs));
}

async function csfloatSearchPage() {
  console.log('\n13. the CSFloat search page, all 12 cards');
  const { FakeDocument, FakeWindow } = require('./fake-dom');
  const K = await import(fileUrl('extension', 'lib', 'compare.js'));
  const X = await import(fileUrl('extension', 'lib', 'inspect.js'));
  const CAT = await import(fileUrl('extension', 'lib', 'catalog.js'));
  const L = globalThis.__inspektLens;
  const csfloat = L.adapters.find((a) => a.name === 'csfloat');
  const listings = sample('csfloat-search-ak-case-hardened.json').data;
  const items = csfloat.tap.parse({ data: listings }).map(L.normalizeItem);
  check('the page\'s 12 listings are 12 items, each with a hex payload of its own', [items.length, items.every((i) => i.inspectLink.startsWith(L.INSPECT_PREFIX))], [12, true]);
  const sad = listings.map((l, i) => (l.item.inspect_link && !L.inspectHex(l.item.inspect_link) ? i + 1 : null)).filter(Boolean);
  check('  the five that carry an unmasked link are cards 6, 8, 9, 10 and 11', sad, [6, 8, 9, 10, 11]);
  check('  and each of them carries its asset key', items.filter((_, i) => sad.includes(i + 1)).every((i) => /^A\d+D\d+$/.test(i.inspectAlt)), true);
  check('  the owner\'s Steam id is not kept in the key', JSON.stringify(items).includes('7656119'), false);

  const index = L.makeItemIndex();
  for (const i of items) index.add(i);
  const hrefOf = (l) => l.item.inspect_link || l.item.serialized_inspect;
  check('each card finds its own listing by the link it carries, in page order',
    listings.map((l) => index.find(hrefOf(l))), items.map((i) => i.listingId));
  check('  and by the hex link when the page writes that one', listings.map((l) => index.find(l.item.serialized_inspect)), items.map((i) => i.listingId));
  check('  a link no listing has finds nothing',
    [index.find('steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A1D2'), index.find(''), index.find('x')], ['', '', '']);
  const gone = L.makeItemIndex();
  gone.add(items[5]);
  gone.drop(items[5]);
  check('  a dropped item is forgotten', gone.find(hrefOf(listings[5])), '');
  ok('  the runtime matches cards through it, and keeps the cards it cannot match for the picker',
    /L\.makeItemIndex\(\)/.test(RUNTIME) && /byLink\.find\(/.test(RUNTIME) && /unmatched: true/.test(RUNTIME));

  const row = {
    id: 'ak47_aq_oiled_gen', name: 'AK-47 | Case Hardened', itemIndex: 7, paintKitIndex: 44, generated: true, weapon: 'weapon_ak47', weaponName: 'AK-47', kit: 'aq_oiled',
    style: 8, rarity: 'legendary', wearRemapMin: 0, wearRemapMax: 1, wearDefault: 0, seedDefault: 29, collection: 'The Arms Deal Collection',
  };
  const catalog = CAT.buildCatalogIndex([row]);
  const answer = (item) => ({ catalogId: CAT.lookupCatalog(catalog, X.mergeInspect(item))?.id ?? null });
  const eligible = items.map((i) => K.eligibility(i, answer(i)));
  check('every one of the 12 is an exact item the catalog draws, so every card can be picked', eligible.map((e) => e.ok), Array(12).fill(true));

  const doc = new FakeDocument();
  const win = new FakeWindow(doc);
  win.innerHeight = 1080;
  win.innerWidth = 1920;
  doc.defaultView = win;
  win.getComputedStyle = () => ({ position: 'relative', paddingRight: '0px' });
  const cards = [];
  const make = (entry) => {
    const card = doc.createElement('div');
    const mount = doc.createElement('div');
    const pic = doc.createElement('img');
    mount.append(pic);
    card.append(mount);
    doc.body.append(card);
    cards.push({ card, picture: pic, ...entry });
  };
  items.forEach((item, i) => make({ listingId: index.find(hrefOf(listings[i])), item, resolved: answer(item) }));
  make({ listingId: 'unmatched:0', item: undefined, resolved: undefined, unmatched: true });
  L.compare.attach({
    doc, win, cards: () => cards, send: () => true, listPage: () => true, settings: () => ({ compareButton: true }), site: 'https://csfloat.com',
  });
  const ctl = doc.documentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE');
  doc.dispatch(ctl.shadow.find('fab'), 'click');
  const picks = cards.map((c) => c.picture.parentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE-PICK'));
  check('picking, every one of the 13 cards has an overlay', picks.every(Boolean), true);
  check('  the 12 listings are offered for picking, with no reason attached',
    picks.slice(0, 12).map((p) => [p.shadow.find('frame').className, p.shadow.find('frame').getAttribute('role')]), Array(12).fill(['frame off', 'checkbox']));
  check('  the card with no listing is not a pick target and says why, on its badge and on hover',
    [picks[12].shadow.find('frame').className, picks[12].shadow.find('tag').textContent, /could not match this card to its listing/.test(picks[12].getAttribute('title'))],
    ['frame out', 'Not drawn', true]);
  for (const p of picks.slice(0, 12)) doc.dispatch(p, 'click');
  const tray = ctl.shadow.find('tray');
  check('  clicking all 12 picks all 12, numbered in page order',
    [tray.find('count').textContent, picks.slice(0, 12).map((p) => p.shadow.find('box').textContent)], ['12 of 12 picked', Array.from({ length: 12 }, (_, i) => String(i + 1))]);
  doc.dispatch(picks[12], 'click');
  check('  a click on the unmatched card picks nothing', tray.find('count').textContent, '12 of 12 picked');
  L.compare.teardown();
}

async function fadeAndFloat() {
  console.log('\n14. the fade percentage and the float grade');
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  await import(fileUrl('extension', 'sites', 'csfloat.js'));
  const F = await import(fileUrl('extension', 'lib', 'fade.js'));
  const K = await import(fileUrl('extension', 'lib', 'compare.js'));
  const L = globalThis.__inspektLens;
  const csfloat = L.adapters.find((a) => a.name === 'csfloat');
  const pct = (name, seed) => F.fadePercent({ marketHashName: name, paintSeed: seed });
  const text = (name, seed) => { const p = pct(name, seed); return p == null ? null : F.fadeText(p); };

  const seen = [[360, 99.1], [130, 80.0], [197, 96.4], [292, 99.1], [195, 83.5], [83, 83.9], [786, 99.8], [534, 98.4], [285, 86.0], [297, 86.7], [939, 91.6], [894, 84.6]];
  check('the 12 M4A1-S | Fade seeds read from CSFloat, to one decimal',
    seen.map(([s]) => [s, text('M4A1-S | Fade (Factory New)', s)]), seen.map(([s, p]) => [s, `Fade ${p.toFixed(1)}%`]));
  const fb = csfloat.tap.parse(sample('csfloat-listings-fade-blue.json')).map(L.normalizeItem).filter((i) => i.fade != null);
  check('  and the three Fades in the saved CSFloat listings, against the fade CSFloat sent',
    fb.map((i) => [i.marketHashName, F.fadeText(F.fadePercent(i))]), fb.map((i) => [i.marketHashName, F.fadeText(i.fade)]));
  const close = (got, want) => got != null && Math.abs(got - want) < 1e-9;
  check('the lowest figure is best on the Karambit: seed 412 is 100% and 763 is 80%',
    [pct('★ Karambit | Fade (Factory New)', 412), pct('★ Karambit | Fade (Factory New)', 763)], [100, 80]);
  check('the AWP, MP7, StatTrak Glock-18, Amber Fade AUG and Acid Fade SSG 08 match the calculator\'s tables',
    [['AWP | Fade (Factory New)', 1, 95.1320370612319], ['StatTrak™ MP7 | Fade (Factory New)', 700, 96.30399683861138],
      ['StatTrak™ Glock-18 | Fade (Minimal Wear)', 0, 84.8679629387681], ['AUG | Amber Fade (Field-Tested)', 900, 92.01548248930088],
      ['SSG 08 | Acid Fade (Factory New)', 33, 96.25843055686192]].map(([n, s, want]) => close(pct(n, s), want)),
    [true, true, true, true, true]);
  check('no number for gloves, a Marble Fade, another finish, no seed or a seed past 1000',
    [pct('★ Specialist Gloves | Fade (Field-Tested)', 360), pct('★ Karambit | Marble Fade (Factory New)', 412), pct('AK-47 | Redline (Field-Tested)', 360),
      pct('M4A1-S | Fade (Factory New)', null), pct('M4A1-S | Fade (Factory New)', 1001), pct('', 360), F.fadePercent(null)],
    [null, null, null, null, null, null, null]);

  const g = (f, lo, hi) => { const r = K.floatGrade(f, lo, hi); return r && [r.text, r.at]; };
  check('a float at an exterior\'s edge is the top 1% of the next one; just under it, the last of its own',
    [g(0.07, 0, 1), g(0.0699, 0, 1), g(0.45, 0, 1)], [['MW top 1%', 7], ['FN top 100%', 7], ['BS top 1%', 45]]);
  check('  mid-band is about 50%', [g(0.11, 0, 1)[0], g(0.265, 0, 1)[0]], ['MW top 50%', 'FT top 50%']);
  check('on a skin from 0 to 0.08 the exteriors are cut to its range, and so is the bar',
    [g(0.035, 0, 0.08), g(0.075, 0, 0.08), K.floatGrade(0.035, 0, 0.08).bar],
    [['FN top 50%', 43.8], ['MW top 50%', 93.8], 'linear-gradient(90deg, #7fce96 0% 87.5%, #b6d36f 87.5% 100%)']);
  check('  and one from 0.06 to 0.8 starts its FN at 0.06', [g(0.065, 0.06, 0.8)[0], g(0.5, 0.06, 0.8)[0]], ['FN top 50%', 'BS top 14%']);
  check('no float, no grade; a range that is not one is read as 0 to 1', [K.floatGrade(null, 0, 1), g(0.11, 0.5, 0.2)[0]], [null, 'MW top 50%']);

  const m4 = { marketHashName: 'M4A1-S | Fade (Factory New)', paintSeed: 786, float: 0.035 };
  check('an item\'s grade: the pattern figure as the badge shows it, and the float on its own range',
    (({ pattern, float }) => [pattern, float.text])(K.gradeOf(m4, { wearRemapMin: 0, wearRemapMax: 0.08 })), ['Fade 99.8%', 'FN top 50%']);
  check('  the site\'s own fade wins where it sends one', K.gradeOf({ ...m4, fade: 91.25 }, null).pattern, 'Fade 91.2%');
  check('  a stack, or an item with neither figure, has none',
    [K.gradeOf({ ...m4, stack: 9 }, null), K.gradeOf({ marketHashName: 'Danger Zone Case' }, null)], [null, null]);
  check('  an AK-47 has a float grade and no pattern figure', (({ fade, pattern, float }) => [fade, pattern, float.text])(K.gradeOf({ marketHashName: 'AK-47 | Redline (Field-Tested)', paintSeed: 3, float: 0.2 }, { wearRemapMin: 0.1, wearRemapMax: 0.7 })),
    [null, null, 'FT top 22%']);

  const B = await import(fileUrl('extension', 'lib', 'blue-gem.js'));
  const { BLUE_GEM } = await import(fileUrl('extension', 'lib', 'blue-gem-table.js'));
  const ch = (defIndex, paintIndex, paintSeed) => B.bluePercent({ defIndex, paintIndex, paintSeed });
  const defs = Object.keys(BLUE_GEM.items).map(Number);
  check('the table: 20 knives, each side 1,001 seeds, and every seed of every knife reads',
    [defs.length, defs.every((d) => [0, 500, 1000].every((s) => {
      const b = ch(d, 44, s);
      return b && [b.playside, b.backside].every((v) => v >= 0 && v <= 100);
    })), defs.every((d) => ['playside', 'backside'].every((side) => Buffer.from(BLUE_GEM.items[d][side], 'base64').length === 1001))],
    [20, true, true]);
  check('  the Karambit\'s playside: seed 152 is 74.5%, 670 is 71.5% and 387 is 89%',
    [ch(507, 44, 152).playside, ch(507, 44, 670).playside, ch(507, 44, 387).playside], [74.5, 71.5, 89]);
  check('  paint 1482, the knives\' second Case Hardened, reads the same as 44',
    [152, 670, 387].map((s) => JSON.stringify(ch(507, 1482, s)) === JSON.stringify(ch(507, 44, s))), [true, true, true]);
  check('  no figure for a gun with paint 44 (AK-47, Five-SeveN), another paint, a seed past 0 to 1000, no seed, or no def index',
    [ch(7, 44, 661), ch(3, 44, 278), ch(507, 38, 152), ch(507, 44, 1001), ch(507, 44, -1), ch(507, 44, 1.5), ch(507, 44, null), ch(null, 44, 152), B.bluePercent(null)],
    [null, null, null, null, null, null, null, null, null]);

  const kara = { marketHashName: '★ Karambit | Case Hardened (Field-Tested)', defIndex: 507, paintIndex: 44, paintSeed: 152, float: 0.2 };
  const kg = K.gradeOf(kara, { wearRemapMin: 0, wearRemapMax: 1 });
  check('a Case Hardened knife\'s grade: "Blue 74%" in the fade\'s place, beside the float grade, with the backside in its title',
    [kg.pattern, kg.blue.playside, kg.patternTitle, kg.float.text, kg.fade],
    ['Blue 74%', 74.5, `Blue share of the blade on the playside, and ${Math.floor(ch(507, 44, 152).backside)}% on the backside. Worked out by Inspekt Lens.`, 'FT top 22%', null]);
  check('  the site\'s own blue wins where it sends one (CSFloat), with no "worked out" title',
    (({ pattern, blue, patternTitle }) => [pattern, blue, patternTitle])(K.gradeOf({ ...kara, blue: { playside: 73.87, backside: 6.22 } }, null)),
    ['Blue 73.9%', { playside: 73.87, backside: 6.22 }, null]);
  check('  a Fade has no blue, and a Case Hardened gun no pattern figure',
    [K.gradeOf(m4, null).blue, K.gradeOf({ marketHashName: 'AK-47 | Case Hardened (Field-Tested)', defIndex: 7, paintIndex: 44, paintSeed: 661, float: 0.2 }, null).pattern],
    [null, null]);
  check('  a stack gets none', K.gradeOf({ ...kara, stack: 4 }, null), null);
  check('  the caption: the blue after the price, playside then back',
    K.tileLabel({ ...kara, blue: kg.blue, price: 125000, currency: 'USD' }, kg).detail.split(' · ').slice(0, 2),
    ['$1,250.00', `Blue 74%, back ${Math.floor(ch(507, 44, 152).backside)}%`]);
}

main()
  .then(onAPage)
  .then(csfloatSearchPage)
  .then(fadeAndFloat)
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
