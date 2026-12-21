#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');
const harness = require('./runtime-harness');

const REPO = path.resolve(__dirname, '..', '..');
const fileUrl = (...p) => pathToFileURL(path.join(REPO, ...p)).href;
const sample = (name) => require(path.join(__dirname, 'samples', name));
const ROWS = require('./skins-fixture.json');
const u = (s) => new URL(s);

async function main() {
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  await import(fileUrl('extension', 'sites', 'csfloat.js'));
  await import(fileUrl('extension', 'sites', 'tradeit.js'));
  await import(fileUrl('extension', 'sites', 'dmarket.js'));
  await import(fileUrl('extension', 'sites', 'marketcsgo.js'));
  await import(fileUrl('extension', 'sites', 'steam.js'));
  const X =await import(fileUrl('extension', 'lib', 'inspect.js'));
  const C = await import(fileUrl('extension', 'lib', 'catalog.js'));
  const P = await import(fileUrl('extension', 'lib', 'params.js'));
  const L = globalThis.__inspektLens;
  const csfloat = L.adapters.find((a) => a.name === 'csfloat');
  const tradeit = L.adapters.find((a) => a.name === 'tradeit');
  const index = C.buildCatalogIndex(ROWS);
  const through = (raw) => {
    const item = X.mergeInspect(L.normalizeItem(raw));
    const row = C.lookupCatalog(index, item);
    return {
      item,
      id: row?.id ?? null,
      still: row ? P.buildStillUrl(item, row, { view: 'front', w: 320, h: 240 }) : null,
      studio: row ? P.buildStudioUrl(item, row) : null,
      note: row ? P.linkNote(item, row) : null,
    };
  };

  console.log('\n1. CSFloat');
  const cm = (s, m = 'GET') => csfloat.tap.match(u(s), m);
  check('match: the grid, one listing, its similar listings',
    [cm('https://csfloat.com/api/v1/listings?limit=40&min_ref_qty=20'), cm('https://csfloat.com/api/v1/listings/9000000000000000101'),
      cm('https://csfloat.com/api/v1/listings/9000000000000000119/similar')], [true, true, true]);
  check('  not buy orders, the schema, history, a POST or another host',
    [cm('https://csfloat.com/api/v1/listings/1/buy-orders?limit=10'), cm('https://csfloat.com/api/v1/schema'),
      cm('https://csfloat.com/api/v1/history/x/graph'), cm('https://csfloat.com/api/v1/listings', 'POST'), cm('https://evil.example/api/v1/listings')],
    [false, false, false, false, false]);
  const grid = csfloat.tap.parse(sample('csfloat-listings.json'));
  check('the grid: 3 items, by listing id', grid.map((i) => i.listingId), ['9000000000000000117', '9000000000000000119', '9000000000000000101']);
  const ruby = L.normalizeItem(grid[0]);
  check('  a Ruby Butterfly: indexes, seed, float, phase, name', [ruby.defIndex, ruby.paintIndex, ruby.paintSeed, ruby.float, ruby.phase, ruby.marketHashName],
    [515, 415, 328, 0.01531018503010273, 'Ruby', '★ Butterfly Knife | Doppler (Factory New)']);
  ok('  its inspect link is stored on the canonical prefix', ruby.inspectLink.startsWith(L.INSPECT_PREFIX));
  const howl = L.normalizeItem(grid[1]);
  check('  the Howl keeps all 5 stickers, slot 6 included, with names',
    howl.stickers.map((s) => [s.slot, s.id, s.name]),
    [[0, 103, 'Howling Dawn'], [6, 5952, 'Showdown (Foil)'], [6, 7916, 'Taste Buddy (Holo)'], [3, 7916, 'Taste Buddy (Holo)'], [6, 7916, 'Taste Buddy (Holo)']]);
  const fuel = L.normalizeItem(grid[2]);
  check('  the Fuel Injector: StatTrak, its charm with pattern and spot',
    [fuel.stattrak, fuel.charm], [true, { id: 21, pattern: 64635, x: 24.635414, y: 0.21253774, z: 1.7878605 }]);
  check('a single listing (a direct load of /item/<id>)', csfloat.tap.parse(sample('csfloat-listing-by-id.json')).map((i) => i.listingId), ['9000000000000000101']);
  const similar = sample('csfloat-similar.json').data;
  check('/similar as the bare array it is', csfloat.tap.parse(similar).length, 3);
  check('nothing from junk', [csfloat.tap.parse(null), csfloat.tap.parse({ code: 1, message: 'You need to be logged in' }), csfloat.tap.parse([{ id: 1 }])], [[], [], []]);

  console.log('\n2. tradeit.gg');
  const tm = (s, m = 'GET') => tradeit.tap.match(u(s), m);
  check('match: the inventory data, store and trade', [
    tm('https://tradeit.gg/api/v2/inventory/data?gameId=730&offset=0&limit=120&context=store&fresh=true&isForStore=1'),
    tm('https://tradeit.gg/api/v2/inventory/data?gameId=730&context=trade&isForStore=0'),
    tm('https://tradeit.gg/api/v2/inventory/reserve-items'), tm('https://tradeit.gg/api/v2/navigation/category/730'),
    tm('https://tradeit.gg/api/v2/inventory/data', 'POST')], [true, true, false, false, false]);
  const store = tradeit.tap.parse(sample('tradeit-inventory-grid.json')).map(L.normalizeItem);
  check('the store grid: a case stack, one exact knife, a knife stack', store.map((i) => [i.listingId, i.stack]),
    [['g:337873', 765], ['a:50000000136', null], ['g:185465', 12]]);
  check('  the phase comes out of the name', store.map((i) => i.marketHashName),
    ['Recoil Case', '★ Butterfly Knife | Doppler (Factory New)', '★ M9 Bayonet | Doppler (Factory New)']);
  ok('  only the exact item has an inspect link', !store[0].inspectLink && store[1].inspectLink.startsWith(L.INSPECT_PREFIX) && !store[2].inspectLink);
  const group = tradeit.tap.parse(sample('tradeit-inventory-group.json')).map(L.normalizeItem);
  check('an opened stack: 3 exact Redlines with their seeds', group.map((i) => [i.listingId, i.paintSeed, i.stack]),
    [['a:50000000137', 745, null], ['a:50000000138', 181, null], ['a:50000000139', 552, null]]);
  check('  stickers by id and slot, named from the parallel list', group[0].stickers.map((s) => [s.slot, s.id, s.name]),
    [[0, 2389, 'Cheongsam'], [1, 5942, 'Kawaii T (Holo)']]);
  const serpent = L.normalizeItem(tradeit.tap.parse(sample('tradeit-inventory-trade-stattrak.json'))[0]);
  check('a StatTrak item, known by its tag', [serpent.stattrak, serpent.marketHashName], [true, 'StatTrak™ AK-47 | Fire Serpent (Factory New)']);
  check('nothing from junk', [tradeit.tap.parse(null), tradeit.tap.parse({ items: [{}] })], [[], []]);
  const vueRow = (r, extra) => { const o = { ...r, ...extra }; delete o.insl; return o; };
  const gridRows = sample('tradeit-inventory-grid.json').items;
  const fromVue = L.normalizeItem(tradeit.tap.parse({ items: [vueRow(gridRows[1], { steamInspectLink: `steam://run/730//+csgo_econ_action_preview%20${gridRows[1].insl}`, count: 1, isStatTrak: false })] })[0]);
  check('the page\'s own row shape: steamInspectLink stands in for insl', [fromVue.listingId, fromVue.inspectLink], ['a:50000000136', store[1].inspectLink]);
  const vueStack = L.normalizeItem(tradeit.tap.parse({ items: [vueRow(gridRows[2], { count: 7 })] })[0]);
  check('  a stack row carries its own count', [vueStack.listingId, vueStack.stack], ['g:185465', 7]);
  check('  isStatTrak counts', L.normalizeItem(tradeit.tap.parse({ items: [{ assetId: '1', name: 'AK-47 | Redline (Field-Tested)', isStatTrak: true }] })[0]).stattrak, true);

  console.log('\n2a. price, currency, fade and blue');
  check('CSFloat: each listing\'s price in US cents', grid.map((i) => [i.price, i.currency]),
    [[486888, 'USD'], [159446, 'USD'], [44500, 'USD']]);
  check('  and no fade or blue on items that have none', grid.map((i) => [L.normalizeItem(i).fade, L.normalizeItem(i).blue]),
    [[null, null], [null, null], [null, null]]);
  const fb = csfloat.tap.parse(sample('csfloat-listings-fade-blue.json')).map(L.normalizeItem);
  check('the saved rows that carry fade or blue gem data: 7 of the grid\'s 40', fb.length, 7);
  const fades = fb.filter((i) => i.fade !== null);
  check('  three Fades with their percentage, price and name',
    fades.map((i) => [i.marketHashName, i.fade, i.price]),
    [['★ Talon Knife | Fade (Factory New)', 92.94654, 20500], ['Glock-18 | Fade (Factory New)', 93.97053, 102525],
      ['★ M9 Bayonet | Fade (Factory New)', 96.905396, 57500]]);
  const blues = fb.filter((i) => i.blue !== null);
  check('  four Case Hardened knives with their playside and backside blue',
    blues.map((i) => [i.paintSeed, i.blue.playside, i.blue.backside]),
    [[152, 73.87, 6.22], [blues[1].paintSeed, 70.73, 21.99], [blues[2].paintSeed, 39.12, 41.04], [blues[3].paintSeed, 48.13, 29.63]]);
  ok('  no item carries both', fb.every((i) => (i.fade === null) !== (i.blue === null)));
  const storeUrl = u('https://tradeit.gg/api/v2/inventory/data?gameId=730&offset=0&limit=120&context=store&fresh=true&isForStore=1');
  const tradeUrl = u('https://tradeit.gg/api/v2/inventory/data?gameId=730&context=trade&isForStore=0');
  check('tradeit.gg\'s store: storePrice, what the store shows ($0.26 for the Recoil Case, $6,534.51 for the Sapphire)',
    tradeit.tap.parse(sample('tradeit-inventory-grid.json'), storeUrl).map((i) => [i.listingId, i.price, i.currency]),
    [['g:337873', 26, 'USD'], ['a:50000000136', 653451, 'USD'], ['g:185465', 91856, 'USD']]);
  check('  its trade page: price, the trade value ($9,063.58 for the StatTrak Fire Serpent)',
    tradeit.tap.parse(sample('tradeit-inventory-trade-stattrak.json'), tradeUrl).map((i) => [i.price, i.currency]), [[906358, 'USD']]);
  check('  the same store rows read as the trade page show the trade value',
    tradeit.tap.parse(sample('tradeit-inventory-grid.json'), tradeUrl).map((i) => i.price), [46, 1247885, 177279]);
  check('  a row with no price has none, and no currency',
    [tradeit.tap.parse({ items: [{ assetId: '9', name: 'AK-47 | Redline (Field-Tested)' }] }, storeUrl)[0]].map((i) => [i.price, i.currency]),
    [[null, null]]);
  check('tradeit.gg sends no fade or blue', store.every((i) => i.fade === null && i.blue === null), true);
  check('normalizeItem keeps a price only as whole cents, a currency only with a price, and shares only 0..100',
    [L.normalizeItem({ listingId: 'x', price: 12.5, currency: 'USD' }), L.normalizeItem({ listingId: 'x', currency: 'usd' }),
      L.normalizeItem({ listingId: 'x', price: 5, currency: 'usd' }), L.normalizeItem({ listingId: 'x', fade: 101, blue: { playside: -1, backside: 30 } })]
      .map((i) => [i.price, i.currency, i.fade, i.blue]),
    [[null, null, null, null], [null, null, null, null], [5, 'USD', null, null], [null, null, null, { playside: null, backside: 30 }]]);
  const bid = { ...fb[0], price: fb[0].price + 500 };
  check('a new bid on the same listing is the same picture (renderIdentity), a new float is not',
    [L.renderIdentity(fb[0]) === L.renderIdentity(L.normalizeItem(bid)), L.renderIdentity(fb[0]) === L.renderIdentity(L.normalizeItem({ ...fb[0], float: 0.5 }))],
    [true, false]);

  console.log('\n2b. pictureFit');
  check('an adapter that names no pictureFit draws the render at full size', L.pictureFitOf({}), 1);
  check('  so does one with a bad value', [L.pictureFitOf({ pictureFit: 0.2 }), L.pictureFitOf({ pictureFit: 2 }), L.pictureFitOf({ pictureFit: 'x' })], [1, 1, 1]);
  check('tradeit.gg keeps full size', L.pictureFitOf(tradeit), 1);
  check('CSFloat draws it at 0.95, the size of its own icons', L.pictureFitOf(csfloat), 0.95);
  check('CSFloat states it on the adapter', csfloat.pictureFit, 0.95);

  console.log('\n3. pages');
  check('CSFloat: landing, search, a listing, a stall; not a profile or the API', ['/', '/search', '/search?sort_by=most_recent', '/item/9000000000000000101', '/stall/123', '/profile', '/api/v1/listings']
    .map((p) => csfloat.pages(u(`https://csfloat.com${p}`))), [true, true, true, true, true, false, false]);
  check('tradeit.gg: store and trade, with a language prefix too; not the home page', ['/csgo/store', '/csgo/trade', '/de/csgo/store', '/', '/csgo/store/item/x']
    .map((p) => tradeit.pages(u(`https://tradeit.gg${p}`))), [true, true, true, false, true]);

  console.log('\n4. through the background');
  const r1 = through(grid[1]);
  check('the Howl: rendered by its inspect link, nothing else about the item in the URL',
    [...u(r1.still).searchParams.keys()], ['inspect', 'view', 'bg', 'w', 'h', 'wait']);
  check('  the link it sends', u(r1.still).searchParams.get('inspect'), X.canonicalInspectLink(grid[1].inspectLink));
  const t1 = through(tradeit.tap.parse(sample('tradeit-inventory-group.json'))[1]);
  check('a tradeit.gg Redline: the charm and sticker wear come from insl', Object.fromEntries(u(t1.studio).searchParams),
    { s: 'ak47_cu_ak47_cobra_gen', wear: '0.361115', seed: '181', st: '1:5954:0.00,2:4973:0.00', charm: '17:11.1158:0.4334:3.6727@91543' });
  const t2 = through(tradeit.tap.parse(sample('tradeit-inventory-grid.json'))[2]);
  check('the M9 Doppler Phase 3 stack: by catalog id at a typical float, no seed',
    [t2.id, Object.fromEntries(u(t2.still).searchParams)],
    ['knife_m9_bayonet_am_doppler_phase3_gen', { id: 'knife_m9_bayonet_am_doppler_phase3_gen', wear: '0.035', view: 'front', bg: 'transparent', w: '320', h: '240', wait: '1' }]);
  check('  its studio link the same', u(t2.studio).search, '?s=knife_m9_bayonet_am_doppler_phase3_gen&wear=0.035');
  check('  and the note says it is typical', t2.note,
    'Typical pattern: this stack holds 12 items, so the picture and the 3D view show the finish at a typical float and its default pattern');
  const t0 = through(tradeit.tap.parse(sample('tradeit-inventory-grid.json'))[0]);
  check('the Recoil Case stack is left alone', [t0.id, t0.still, t0.studio], [null, null, null]);
  const t3 = through(tradeit.tap.parse(sample('tradeit-inventory-grid.json'))[1]);
  check('the one exact Butterfly in the store grid: the _b Sapphire, by its link',
    [t3.id, [...u(t3.still).searchParams.keys()][0]], ['knife_butterfly_am_sapphire_marbleized_b_gen', 'inspect']);
  const synth = through({ listingId: 'i:x', inspectLink: grid[0].inspectLink });
  check('a card known only by its inspect link maps from the decode alone', synth.id, 'knife_butterfly_am_ruby_marbleized_gen');
  check('P.typicalWear on each condition of the Redline (0.1..0.7)',
    ['Factory New', 'Minimal Wear', 'Field-Tested', 'Well-Worn', 'Battle-Scarred', 'Nothing'].map((w) => P.typicalWear(`AK-47 | Redline (${w})`, index.byIndex.get('7:282'))),
    [0.1, 0.125, 0.265, 0.415, 0.575, null]);

  const index2 = C.buildCatalogIndex([...ROWS, ...sample('markets-catalog-rows.json')]);
  const through2 = (raw) => {
    const item = X.mergeInspect(L.normalizeItem(raw));
    const row = C.lookupCatalog(index2, item);
    return { item, id: row?.id ?? null, q: row ? Object.fromEntries(u(P.buildStillUrl(item, row, { view: 'front', w: 320, h: 240 })).searchParams) : null };
  };

  console.log('\n5. DMarket');
  const dmarket = L.adapters.find((a) => a.name === 'dmarket');
  const dm = (s2, m = 'GET') => dmarket.tap.match(u(s2), m);
  check('match: the offers list, on the api host',
    [dm('https://api.dmarket.com/exchange/v1/market/items/v2?gameId=a8db&pageSize=100&side=market&currency=USD&platform=browser&pageToken='),
      dm('https://api.dmarket.com/exchange/v1/market/items/v2?treeFilters=itemSlug%5B%5D=ak-47-wild-lotus')], [true, true]);
  check('  not the filters, the stickers list, a POST or another host',
    [dm('https://api.dmarket.com/exchange/v1/games/placed-filters/cs-stickers?limit=48&offset=0'), dm('https://api.dmarket.com/exchange/v1/market/items/v2', 'POST'),
      dm('https://evil.example/exchange/v1/market/items/v2'), dm('https://dmarket.com/ingame-items/item-list/csgo-skins')], [false, false, false, false]);
  const dmUrl = u('https://api.dmarket.com/exchange/v1/market/items/v2?gameId=a8db&currency=USD&platform=browser');
  const offers = dmarket.tap.parse(sample('dmarket-market-items.json'), dmUrl);
  const dmItems = offers.map(L.normalizeItem);
  check('the list: 5 offers, by offer id', dmItems.map((i) => i.listingId.slice(0, 8)), ['00000001', '00000002', '00000003', '00000004', '00000005']);
  const silk = dmItems[0];
  check('  a Souvenir AWP | Silk Tiger: float, pattern, Souvenir, price in cents, no inspect link',
    [silk.float, silk.paintSeed, silk.souvenir, silk.stattrak, silk.price, silk.currency, silk.inspectLink, silk.defIndex, silk.paintIndex],
    [0.04150041937828064, 873, true, false, 110000, 'USD', '', null, null]);
  check('  its four named stickers are left out: the site sends no sticker id', [silk.stickers, silk.charm], [[], null]);
  check('  the Flip Knife Gamma Doppler: StatTrak, Phase 4 from "phase-4"', [dmItems[2].stattrak, dmItems[2].phase, dmItems[2].marketHashName],
    [true, 'Phase 4', '★ StatTrak™ Flip Knife | Gamma Doppler (Factory New)']);
  check('  the Fade carries its percentage', [dmItems[4].fade, dmItems[0].fade], [80.82, null]);
  check('  the price takes the request\'s currency', dmarket.tap.parse(sample('dmarket-market-items.json'), u('https://api.dmarket.com/exchange/v1/market/items/v2?currency=EUR')).map(L.normalizeItem)[0].currency, 'EUR');
  check('  nothing from junk, a non-CS2 row or a row with no offer id',
    [dmarket.tap.parse(null, dmUrl), dmarket.tap.parse({ offers: [{ offerId: 'x', title: 'Some Item' }, { title: 'T', cs2: {} }] }, dmUrl), dmarket.tap.parse({ offers: 5 }, dmUrl)], [[], [], []]);
  const d0 = through2(offers[0]);
  check('a Silk Tiger is rendered by its catalog id (found by name) at its float and pattern, with no link',
    [d0.id, d0.q], ['awp_am_tigers_blue_gen', { id: 'awp_am_tigers_blue_gen', wear: '0.0415', seed: '873', view: 'front', bg: 'transparent', w: '320', h: '240', wait: '1' }]);
  const d2 = through2(offers[2]);
  check('  the Gamma Doppler Phase 4 picks its own paint kit and counts as StatTrak at 0',
    [d2.id, d2.q.stattrak, d2.q.seed], ['knife_flip_am_gamma_doppler_phase4_gen', '0', '736']);
  check('  a Wild Lotus and a B the Monster resolve by name', [through2(offers[1]).id, through2(offers[3]).id], ['ak47_cu_ak_island_floral_gen', 'ak47_cu_overpass_monster_ak47_gen']);
  check('  a StatTrak Bayonet | Fade: by name, with the star and StatTrak taken off', through2(offers[4]).id, 'bayonet_aa_fade_gen');
  let handler = null;
  dmarket.tap.setup({ document: { addEventListener: (type, fn) => { if (type === 'inspekt-lens:ask-dmarket') handler = fn; } } });
  const ask = (query) => {
    const attrs = new Map([['data-inspekt-lens-query', query]]);
    const el = { getAttribute: (k) => attrs.get(k) ?? null, setAttribute: (k, v) => attrs.set(k, v) };
    handler({ target: el });
    return attrs.get('data-inspekt-lens-key') ?? null;
  };
  ok('the MAIN world listens for the dialog\'s question', typeof handler === 'function');
  check('  float and pattern as the dialog prints them name the offer',
    [ask('0.04150041937828064|873|Souvenir AWP | Silk Tiger (Factory New)'), ask('0.0621287|802|AK-47 | Wild Lotus (Factory New)'), ask('0.062128759920597076|802|AK-47 | Wild Lotus (Factory New)')]
      .map((k) => k && k.slice(0, 8)), ['00000001', null, '00000002']);
  check('  an unknown float, or a pattern that does not match, names nothing', [ask('0.5|873|x'), ask('0.04150041937828064|1|x'), ask('||')], [null, null, null]);
  const tapRun = async (text) => {
    const vm = require('vm');
    const posted = [];
    let aborted = false;
    const res = {
      ok: true,
      json: async () => JSON.parse(text),
      clone: () => ({ json: () => new Promise((resolve, reject) => setTimeout(() => {
        if (aborted) reject(new Error('AbortError: The user aborted a request.'));
        else { try { resolve(JSON.parse(text)); } catch (e) { reject(e); } }
      }, 5)) }),
    };
    const ctx = vm.createContext({
      URL, console: { debug() {} },
      fetch: async () => res,
      location: { origin: 'https://dmarket.com', href: 'https://dmarket.com/ingame-items/item-list/csgo-skins', hostname: 'dmarket.com' },
      document: { readyState: 'complete', addEventListener() {} },
      postMessage: (m) => posted.push(m),
      addEventListener() {},
    });
    vm.runInContext('var window = globalThis;', ctx);
    for (const f of ['content/adapter-api.js', 'sites/dmarket.js', 'content/main-tap.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'extension', f), 'utf8'), ctx);
    const page = await vm.runInContext('fetch("https://api.dmarket.com/exchange/v1/market/items/v2?currency=USD")', ctx);
    let pageRead = null;
    try { pageRead = await page.json(); } catch { }
    aborted = true;
    await new Promise((r) => setTimeout(r, 20));
    return { same: page === res, pageRead: pageRead !== null, items: posted.filter((m) => m.kind === 'items').reduce((n, m) => n + m.items.length, 0) };
  };
  const dmText = JSON.stringify(sample('dmarket-market-items.json'));
  check('the tap reads DMarket\'s offers before the page reads and aborts: every offer posted, the page given its own response',
    await tapRun(dmText), { same: true, pageRead: true, items: offers.length });
  check('  a body the tap cannot read still reaches the page, and posts nothing', await tapRun('not json'), { same: true, pageRead: false, items: 0 });

  console.log('\n6. Market.CSGO');
  const mcsgo = L.adapters.find((a) => a.name === 'marketcsgo');
  const mm = (s2, m = 'POST') => mcsgo.tap.match(u(s2), m);
  check('match: the one graphql url, POST', [mm('https://market.csgo.com/api/graphql?lang=en&a=b='), mm('https://market.csgo.com/api/graphql')], [true, true]);
  check('  not a GET, another path or another host',
    [mm('https://market.csgo.com/api/graphql', 'GET'), mm('https://market.csgo.com/api/centrifugo/refresh?id=x', 'GET'), mm('https://evil.example/api/graphql')], [false, false, false]);
  const mcGrid = mcsgo.tap.parse(sample('marketcsgo-items-grid.json')).map(L.normalizeItem);
  check('the grid: one row per market name, keyed by it (a Doppler phase keyed with its phase)', mcGrid.map((i) => i.listingId),
    ['n:USP-S | Printstream (Battle-Scarred)', 'n:AK-47 | Crane Flight (Battle-Scarred)', 'n:Glock-18 | Gamma Doppler (Field-Tested)|emerald', 'n:StatTrak™ AWP | Mortis (Field-Tested)']);
  check('  a name-level row has no float, pattern, stickers or link, and a price in cents',
    [mcGrid[0].float, mcGrid[0].paintSeed, mcGrid[0].stickers, mcGrid[0].inspectLink, mcGrid[0].price, mcGrid[0].currency], [null, null, [], '', 3137, 'USD']);
  check('  the phase "emerald" reads as Emerald, and StatTrak comes from the row', [mcGrid[2].phase, mcGrid[3].stattrak, mcGrid[0].stattrak], ['Emerald', true, false]);
  const m0 = through2(mcsgo.tap.parse(sample('marketcsgo-items-grid.json'))[0]);
  check('a grid row is rendered by catalog id at the middle of its condition\'s range (Battle-Scarred 0.45..1, held to the Printstream\'s 0..0.85), with no pattern',
    [m0.id, Object.keys(m0.q), m0.q.wear], ['usp_silencer_cu_usp_printstream_gen', ['id', 'wear', 'view', 'bg', 'w', 'h', 'wait'], '0.65']);
  check('  a Field-Tested Emerald Glock: the condition\'s 0.15..0.38 inside the finish\'s 0..0.5 is 0.265',
    through2(mcsgo.tap.parse(sample('marketcsgo-items-grid.json'))[2]).q.wear, '0.265');
  check('  a condition the finish is not made in is held to its nearest end: a Battle-Scarred Bayonet Fade (0..0.08) is 0.08',
    through2({ listingId: 'n:x', marketHashName: '\u2605 Bayonet | Fade (Battle-Scarred)' }).q.wear, '0.08');
  check('  an item with a float of its own keeps it, and the pill names the condition without inventing a figure',
    [through2({ listingId: 'n:x', marketHashName: 'USP-S | Printstream (Battle-Scarred)', float: 0.5 }).q.wear,
      P.itemFacts(through2(mcsgo.tap.parse(sample('marketcsgo-items-grid.json'))[0]).item, index2.byName.get('usp-s | printstream')[0]).facts.map((x) => x.text)],
    ['0.5', ['Battle-Scarred']]);
  const printstream = index2.byName.get('usp-s | printstream')[0];
  check('  the pill on a grid card says it is a typical float, as a tradeit.gg stack\'s does; an exact float says nothing',
    [P.linkNote(m0.item, printstream), P.linkNote({ ...m0.item, float: 0.5 }, printstream)],
    ['Typical float: this card stands for every listing of its name, so the picture and the 3D view show the finish at a typical float and its default pattern', null]);
  const view = mcsgo.tap.parse(sample('marketcsgo-view-item.json')).map(L.normalizeItem);
  check('an item page: one exact offer, keyed v:<name>, with float, pattern, paint index and price',
    view.map((i) => [i.listingId, i.paintIndex, i.paintSeed, i.float, i.price, i.currency, i.stickers.length]),
    [['v:USP-S | Printstream (Battle-Scarred)', 1142, 602, 0.73557186126708, 3137, 'USD', 0]]);
  const v0 = through2(mcsgo.tap.parse(sample('marketcsgo-view-item.json'))[0]);
  check('  rendered by catalog id at its float and pattern', [v0.id, v0.q.seed, v0.q.wear], ['usp_silencer_cu_usp_printstream_gen', '602', '0.735572']);
  const vd = mcsgo.tap.parse(sample('marketcsgo-view-item-doppler.json')).map(L.normalizeItem)[0];
  check('  a Doppler: the paint index 420 and "phase3" pick Phase 3', [vd.paintIndex, vd.phase, vd.price, through2(vd).id], [420, 'Phase 3', 125520, 'knife_karambit_am_doppler_phase3_gen']);
  check('nothing from the other answers (the user, chat, history, the cart) or junk',
    [mcsgo.tap.parse(null), mcsgo.tap.parse({ data: { me: null, settings: {} } }), mcsgo.tap.parse({ data: { history: [{ price: 1 }] } }), mcsgo.tap.parse({ data: { cart: [] } }), mcsgo.tap.parse({ data: { viewItem: { market_hash_name: 'x' } } })],
    [[], [], [], [], []]);

  console.log('\n7. pages and the loader');
  check('DMarket: the CS2 list and a skin\'s product-card page; not the home page or another game',
    ['/ingame-items/item-list/csgo-skins', '/csgo-skins/product-card/ak-47-wild-lotus/factory%20new', '/de/ingame-items/item-list/csgo-skins', '/', '/ingame-items/item-list/dota2-skins']
      .map((p) => dmarket.pages(u(`https://dmarket.com${p}`))), [true, true, true, false, false]);
  check('  Compare is offered on the same two pages', [dmarket.comparePages(u('https://dmarket.com/ingame-items/item-list/csgo-skins')), dmarket.comparePages(u('https://dmarket.com/'))], [true, false]);
  check('Market.CSGO: the grid, a category, an item page; not the API', ['/en/', '/en/Rifle', '/en/Pistol/USP-S%20%7C%20Printstream%20%28Battle-Scarred%29', '/api/graphql']
    .map((p) => mcsgo.pages(u(`https://market.csgo.com${p}`))), [true, true, true, false]);
  check('  no Compare: its grid has no one float or pattern', typeof mcsgo.comparePages, 'undefined');
  check('hosts', ['dmarket.com', 'www.dmarket.com', 'market.csgo.com', 'csgo.com', 'old.market.csgo.com'].map((h) => L.adapterFor({ hostname: h })?.name ?? null),
    ['dmarket', 'dmarket', 'marketcsgo', null, null]);
  check('  Steam: steamcommunity.com, not the store or another host', ['steamcommunity.com', 'store.steampowered.com', 'help.steampowered.com'].map((h) => L.adapterFor({ hostname: h })?.name ?? null),
    ['steam', null, null]);
  check('only DMarket and tradeit.gg need MAIN-world machinery of their own',
    L.adapters.map((a) => [a.name, typeof a.tap.setup]), [['csfloat', 'undefined'], ['tradeit', 'function'], ['dmarket', 'function'], ['marketcsgo', 'undefined'], ['steam', 'undefined']]);
  const loader = fs.readFileSync(path.join(REPO, 'extension', 'content', 'isolated.js'), 'utf8');
  const SITES = JSON.parse(/const SITES = (\{[^}]*\});/.exec(loader)[1].replace(/'/g, '"'));
  check('the loader names each adapter file by hostname', SITES, { 'csfloat.com': 'csfloat', 'tradeit.gg': 'tradeit', 'dmarket.com': 'dmarket', 'market.csgo.com': 'marketcsgo', 'steamcommunity.com': 'steam' });
  ok('  and every file it can name exists', Object.values(SITES).every((n) => fs.existsSync(path.join(REPO, 'extension', 'sites', `${n}.js`))));

  console.log('\n7. tradeit.gg\'s store cards');
  const page = harness.parseHtml(fs.readFileSync(path.join(__dirname, 'samples', 'tradeit-store-cells.html'), 'utf8'));
  const answers = ['g:3010', 'a:50000000900'];
  page.querySelectorAll('.item-cell').forEach((cell, i) => {
    cell.dispatchEvent = () => { cell.setAttribute(L.ANSWER_ATTR, answers[i]); return true; };
  });
  const found = tradeit.findCards(page);
  check('findCards: both cells, by the row the MAIN world named', found.map((f) => f.listingId), answers);
  const [stackCard, exactCard] = found;
  check('  the stacked cell (count badge x39) is marked stacked; the unstacked cell is not',
    [stackCard.stacked, exactCard.stacked, Boolean(stackCard.card.querySelector('.count--interactive')), Boolean(exactCard.card.querySelector('.count'))],
    [true, false, true, false]);
  check('  the 3D pill goes in .item-details, and the answer is taken off each cell',
    [found.every((f) => f.linkMount.classList.includes('item-details')), found.every((f) => f.card.getAttribute(L.ANSWER_ATTR) === null)], [true, true]);

  check('  findCards names the cell\'s own tags to keep clear of: none on the stack, the trade-lock on the exact cell',
    found.map((f) => f.avoid.map((t) => t.classList.filter((c) => c === 'trade-locked'))), [[], [['trade-locked']]]);
  const rect = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h });
  const cellBox = rect(0, 0, 200, 260);
  const pillSize = { width: 80, height: 18 };
  const lock = rect(8, 8, 70, 24);
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const topFor = (...tags) => L.pillTop(cellBox, pillSize, tags);
  const placed = (top) => rect(6, top, 80, 18);
  check('  with the lock tag at the corner the pill goes 4 px under it and shares no box with it',
    [topFor(lock), overlaps(placed(topFor(lock)), lock), overlaps(placed(6), lock)], [36, false, true]);
  check('  a seller tag under the lock tag moves it under both; a tag with no box (not drawn) or on the far side moves nothing',
    [topFor(lock, rect(8, 34, 52, 24)), topFor(rect(0, 0, 0, 0)), topFor(rect(150, 8, 40, 24)), topFor()], [62, 6, 6, 6]);
  ok('  the runtime asks pillTop for it on an overlay pill; DMarket names its favourite button, and the other markets name no tags',
    /L\.pillTop\(r\.linkMount\.getBoundingClientRect\(\)/.test(fs.readFileSync(path.join(REPO, 'extension', 'content', 'runtime.js'), 'utf8'))
    && /avoid: \[\.\.\.card\.querySelectorAll\('dm-exchange-market-asset-item-favorites'\)\]/.test(fs.readFileSync(path.join(REPO, 'extension', 'sites', 'dmarket.js'), 'utf8'))
    && ['sites/csfloat.js', 'sites/marketcsgo.js'].every((f) => !/\bavoid\b/.test(fs.readFileSync(path.join(REPO, 'extension', f), 'utf8'))));

  check('findCards names where the grade badge goes: .item-details, above the line over the price, clear of any other picture',
    found.map((f) => [f.gradeMount.classList.includes('item-details'), f.gradeAbove?.attrs.class.split(' ')[0], f.gradeAbove?.children.length, f.gradeAvoid.length]),
    [[true, 'w-100', 0, 0], [true, 'w-100', 0, 0]]);
  {
    const live = harness.parseHtml(fs.readFileSync(path.join(__dirname, 'samples', 'tradeit-store-live-cells.html'), 'utf8'));
    const ids = ['a:1', 'a:2', 'a:3'];
    live.querySelectorAll('.item-cell').forEach((cell, i) => { cell.dispatchEvent = () => { cell.setAttribute(L.ANSWER_ATTR, ids[i]); return true; }; });
    const got = tradeit.findCards(live);
    const first = (e) => e?.attrs.class.split(' ')[0];
    check('  on the live store\'s cells: three exact cards, the badge above the wear line ("FN · 0.0290"), never .item-name or the charm\'s row',
      got.map((f) => [f.listingId, f.stacked, first(f.gradeAbove), first(f.gradeMount.querySelector('.indicators').children[0])]),
      [['a:1', false, 'w-100', 'item-name'], ['a:2', false, 'w-100', 'item-name'], ['a:3', false, 'w-100', 'd-flex']]);
    check('  and clear of the stickers and the charm, with the trade-lock tag kept clear of by the pill',
      got.map((f) => [f.gradeAvoid.map((i) => first(i)).join(' '), f.avoid.length]),
      [['', 0], ['tooltip-sticker tooltip-sticker', 0], ['tooltip-sticker tooltip-sticker tooltip-sticker tooltip-sticker tooltip-sticker charm-img', 1]]);
  }
  {
    const box = rect(0, 0, 200, 260);
    const size = { width: 64, height: 28 };
    const firstLine = rect(12, 196, 176, 16);
    const at = (above, tags) => L.gradeSpot(box, size, above, tags);
    const drawn = ({ right, bottom }) => rect(box.right - right - size.width, box.bottom - bottom - size.height, size.width, size.height);
    const stickers = [rect(170, 120, 24, 24), rect(170, 150, 24, 24)];
    const charm = rect(12, 160, 28, 28);
    check('  the badge sits 3 px above the first line, 6 px in from the right, and shares no box with that line',
      [at(firstLine, []), overlaps(drawn(at(firstLine, [])), firstLine)], [{ right: 6, bottom: 67 }, false]);
    check('  a sticker column reaching down to it moves it left of the stickers; the charm at the left moves nothing',
      [at(firstLine, [...stickers, charm]), stickers.some((s) => overlaps(drawn(at(firstLine, stickers)), s)), at(firstLine, [charm])],
      [{ right: 33, bottom: 67 }, false, { right: 6, bottom: 67 }]);
    check('  with no line under the picture, or one not drawn, it sits 6 px up from the bottom',
      [at(null, []).bottom, at(rect(0, 0, 0, 0), []).bottom], [6, 6]);
  }
  {
    const SET = { renderGrid: false, viewIn3d: false, hqButton: false, compareButton: false };
    const doc = harness.makeDocument();
    for (const n of [...harness.parseHtml(fs.readFileSync(path.join(__dirname, 'samples', 'tradeit-store-cells.html'), 'utf8')).children]) doc.body.append(n);
    const cells = doc.querySelectorAll('.item-cell');
    cells.forEach((cell, i) => { cell.dispatchEvent = () => { cell.setAttribute(L.ANSWER_ATTR, answers[i]); return true; }; });
    const rt = await harness.startRuntime({ doc, settings: SET });
    const K = await import(fileUrl('extension', 'lib', 'compare.js'));
    const fade = { listingId: answers[1], marketHashName: 'M4A1-S | Fade (Factory New)', paintSeed: 786, float: 0.035 };
    rt.items([{ listingId: answers[0], marketHashName: '★ Skeleton Knife', stack: 39 }, fade]);
    await rt.flush();
    const asked = rt.take('resolve').flatMap((m) => m.items).map((i) => i.listingId).sort();
    const grade = K.gradeOf(fade, { wearRemapMin: 0, wearRemapMax: 0.08 });
    rt.say({ type: 'resolved', results: answers.map((id) => ({ listingId: id, catalogId: 'x', studioUrl: 'https://inspekt.gg/?s=x', note: null, title: 'x', facts: [], grade })) });
    await rt.flush();
    const badgeOf = (cell) => cell.querySelectorAll('inspekt-lens-grade');
    const texts = (n) => [n.textContent, ...n.children.flatMap(texts)].filter((t) => typeof t === 'string' && t);
    const [badge] = badgeOf(cells[1]);
    check('the runtime asks the background about both cells, with no key', asked, [...answers].sort());
    check('  the exact cell gets one badge in .item-details: the fade and how far into FN its float is',
      [badgeOf(cells[1]).length, badge?.parentElement.classList.includes('item-details'), badge && texts(badge.shadow).filter((t) => !t.includes('{'))], [1, true, ['Fade 99.8%', 'FN top 50%']]);
    check('  the stacked cell (x39) gets none', badgeOf(cells[0]).length, 0);
    check('  the badge takes no clicks and no room: positioned over the cell, out of its flow',
      ['position: absolute', 'pointer-events: none'].map((s) => badge?.getAttribute('style').includes(s)), [true, true]);
    await rt.mutated();
    check('  a scan leaves the same badge in place', [badgeOf(cells[1]).length, badgeOf(cells[1])[0] === badge], [1, true]);

    const box = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b });
    const details = cells[1].querySelector('.item-details');
    const line = cells[1].querySelector('.indicators').children[0];
    details.box = box(0, 0, 208, 206);
    line.box = box(12, 150, 196, 168);
    badge.box = box(0, 0, 95, 34);
    const sticker = doc.createElement('img');
    sticker.setAttribute('class', 'tooltip-sticker');
    sticker.complete = false;
    sticker.box = box(178, 120, 202, 120);
    details.append(sticker);
    await rt.mutated();
    const spot = () => [badge.style.right, badge.style.bottom];
    check('the badge sits 3 px above the line over the price, 6 px in; a sticker still loading moves nothing yet', spot(), ['6px', '59px']);
    sticker.box = box(178, 120, 202, 138);
    sticker.complete = true;
    sticker.fire('load');
    check('  the sticker arrives and reaches the badge: it moves left of the sticker, with no scan', spot(), ['33px', '59px']);
    cells[1].fire('pointerenter');
    line.box = box(12, 110, 196, 128);
    await rt.mutated();
    check('  the pointer on the card hides the badge, and a scan then does not move it', [badge.style.visibility, ...spot()], ['hidden', '33px', '59px']);
    line.box = box(12, 140, 196, 158);
    cells[1].fire('pointerleave');
    await rt.flush();
    check('  the pointer gone, it is placed again on the card as it settled, and shows', [badge.style.visibility, ...spot()], ['visible', '33px', '69px']);
    let open = true;
    cells[1].matches = (sel) => open && sel.includes(':focus-within');
    cells[1].fire('pointerenter');
    cells[1].fire('focusin');
    line.box = box(12, 110, 196, 128);
    cells[1].fire('pointerleave');
    await rt.flush();
    check('  the pointer gone with the focus still in the card: it stays hidden, unmoved', [badge.style.visibility, ...spot()], ['hidden', '33px', '69px']);
    open = false;
    line.box = box(12, 150, 196, 168);
    cells[1].fire('focusout');
    await rt.flush();
    check('  the focus gone too: placed on the closed card, and shown', [badge.style.visibility, ...spot()], ['visible', '33px', '59px']);

    const B = await import(fileUrl('extension', 'lib', 'blue-gem.js'));
    const kara = { marketHashName: '★ Karambit | Case Hardened (Field-Tested)', defIndex: 507, paintIndex: 1482, paintSeed: 152, float: 0.2 };
    const blueGrade = K.gradeOf(kara, { wearRemapMin: 0, wearRemapMax: 1 });
    rt.say({ type: 'resolved', results: answers.map((id) => ({ listingId: id, catalogId: 'x', studioUrl: 'https://inspekt.gg/?s=x', note: null, title: 'x', facts: [], grade: blueGrade })) });
    await rt.flush();
    const [blueBadge] = badgeOf(cells[1]);
    const all = (n) => [n, ...n.children.flatMap(all)];
    const pattern = blueBadge && all(blueBadge.shadow).find((n) => n.className === 'pattern');
    check('a Case Hardened knife\'s cell gets one badge: "Blue 74%" and the float grade, the backside in the title; the stack still none',
      [badgeOf(cells[1]).length, blueBadge && texts(blueBadge.shadow).filter((t) => !t.includes('{')), pattern?.getAttribute('title'), badgeOf(cells[0]).length],
      [1, ['Blue 74%', 'FT top 22%'],
        `Blue share of the blade on the playside, and ${Math.floor(B.bluePercent(kara).backside)}% on the backside. Worked out by Inspekt Lens.`, 0]);
  }

  console.log('\n8. tradeit.gg\'s item popup');
  const modalHtml = fs.readFileSync(path.join(__dirname, 'samples', 'tradeit-store-modal.html'), 'utf8');
  const POPUPS = { single: '#modal-single', stack: '#modal-stack' };
  const withPopup = (which) => {
    const doc = harness.makeDocument();
    const modal = harness.parseHtml(modalHtml).querySelector(POPUPS[which]);
    doc.body.append(modal);
    const img = modal.querySelector('.main-image img');
    img.rect = { width: 380, height: 380 };
    for (const t of modal.querySelectorAll('.similar-items-table img')) t.rect = { width: 40, height: 40 };
    return { doc, modal, img, head: modal.querySelectorAll('a.action-link').filter((a) => !a.closest('.similar-items-table')) };
  };
  for (const which of Object.keys(POPUPS)) {
    const { doc, img, head, modal } = withPopup(which);
    const got = tradeit.detailMount(doc);
    check(`${which}: ${modal.querySelectorAll('a.action-link').length} Inspect links carry action-link, one of them outside the table, and every one takes a pill`,
      [modal.querySelectorAll('a.action-link').length, head.length, got.length], [11, 1, 11]);
    check('  the large picture (.main-image img) rides on the header link only',
      [got.filter((d) => d.picture).length, got[0].picture === img, got[0].after === head[0]], [1, true, true]);
    check('  and it is the picture with the srcset, not a thumbnail of the table',
      [img.hasAttribute('srcset'), img.classList.includes('rounded'), Boolean(img.closest('.similar-items-table'))], [true, true, false]);
    ok('  a row\'s controls go on a line of their own, after the line that holds its Screenshot and Inspect links',
      got.slice(1).every((d) => d.after.children.some((c) => String(c.getAttribute('href') ?? '').includes('csgo_econ_action_preview')) && d.mount === d.after.parentElement));
  }
  check('  no popup open: nothing', tradeit.detailMount(harness.makeDocument()), null);
  {
    const { doc, head } = withPopup('single');
    head[0].remove();
    check('a popup whose header has no Inspect link offers no picture (the table\'s pills stay)',
      [tradeit.detailMount(doc).length, tradeit.detailMount(doc).some((d) => d.picture)], [10, false]);
  }

  const SETTINGS = { renderGrid: true, viewIn3d: false, view3dOpens: 'modal', view: 'hero', hqButton: false, compareButton: false };
  const dump = (el) => JSON.stringify(Object.entries(el.attrs).sort(([a], [b]) => a.localeCompare(b)));
  const open = async (which, dpr = 1) => {
    const page = withPopup(which);
    const rt = await harness.startRuntime({ doc: page.doc, settings: SETTINGS, dpr });
    await rt.flush();
    const asked = rt.take('resolve').flatMap((m) => m.items);
    const hex = L.inspectHex(page.head[0].getAttribute('href'));
    const mine = asked.find((i) => L.inspectHex(i.inspectLink) === hex);
    rt.say({ type: 'resolved', results: asked.map((i) => ({ listingId: i.listingId, catalogId: 'x', studioUrl: 'https://inspekt.gg/studio?s=x', note: null, title: 'x', facts: [] })) });
    await rt.flush();
    const stillUrl = (w, h) => P.buildStillUrl(X.mergeInspect(L.normalizeItem(mine)), { id: 'x' }, { view: 'hero', w, h });
    const still = (w, h) => `data:image/webp;base64,${Buffer.from(stillUrl(w, h)).toString('base64')}`;
    return { ...page, rt, id: mine.listingId, still, answer: (w, h) => rt.say({ type: 'image', listingIds: [`detail:${mine.listingId}`], view: 'hero', dataUrl: still(w, h) }) };
  };

  for (const which of Object.keys(POPUPS)) {
    const page = await open(which);
    const { rt, img, id } = page;
    const original = dump(img);
    const want = rt.take('want');
    check(`${which}: only the header's item is asked for as a picture, at its box (380 x 380 at ratio 1) and the setting's view`,
      want.filter((m) => m.detail).map((m) => [m.listingId === id, m.box, m.view]), [[true, { w: 380, h: 380, dpr: 1 }, 'hero']]);
    check('  the table\'s rows are not asked for', want.filter((m) => !m.detail).length, 0);
    check('  the background would draw it at 512 x 384, the smallest size that covers the box (not an HQ size)',
      P.pickStillSize(380, 380, 1), { w: 512, h: 384 });
    check('  the site\'s picture is untouched while the render is on its way', dump(img), original);
    const thumbs = page.modal.querySelectorAll('.similar-items-table img');
    const thumbsBefore = thumbs.map(dump);
    page.answer(512, 384);
    const shown = new URL(Buffer.from(img.getAttribute('src').split(',')[1], 'base64').toString());
    check('  the still replaces it: the item\'s own inspect link, hero view, 512 x 384',
      [img.getAttribute('src') === page.still(512, 384), shown.searchParams.get('view'), shown.searchParams.get('w'), shown.searchParams.get('h'), shown.searchParams.has('inspect')],
      [true, 'hero', '512', '384', true]);
    check('  the site\'s srcset is gone and the picture fits its box',
      [img.hasAttribute('srcset'), img.getAttribute('style').includes('object-fit: contain')], [false, true]);
    check('  the table\'s thumbnails keep their sources',
      thumbs.map(dump), thumbsBefore);
    await rt.flush();
    check('  a scan while it is open leaves it and asks for nothing more', [img.getAttribute('src') === page.still(512, 384), rt.take('want').length], [true, 0]);

    page.modal.remove();
    await rt.mutated();
    check('  closing the popup gives the site\'s picture back attribute for attribute (srcset, loading, class, src)', dump(img), original);
    check('  a render that already arrived has nothing to cancel', rt.take('release').length, 0);
    page.doc.body.append(page.modal);
    await rt.mutated();
    check('  opened again, the popup is asked for again (nothing is kept past its close)', rt.take('want').filter((m) => m.detail).length, 1);
    page.modal.remove();
    await rt.mutated();
    check('  closed before the render comes, the background is told to cancel it and the picture was never touched',
      [rt.take('release').map((m) => m.listingIds), dump(img)], [[[`detail:${id}`]], original]);
  }

  {
    const page = await open('single');
    const { rt, img, id } = page;
    const original = dump(img);
    rt.take('want');
    page.answer(512, 384);
    check('with the render setting on the popup shows the still', img.getAttribute('src'), page.still(512, 384));
    await rt.change({ renderGrid: false });
    check('the extension turned off (the render setting): the site\'s picture comes back exactly', dump(img), original);
    check('  nothing is asked for while it stays off', rt.take('want').length, 0);
    await rt.change({ renderGrid: true });
    const again = rt.take('want').filter((m) => m.detail);
    check('  turned back on, the open popup is asked for again', [again.length, again[0]?.listingId === id], [1, true]);
    page.answer(512, 384);
    check('  and shows the still again', img.getAttribute('src'), page.still(512, 384));
    img.rect = { width: 0, height: 0 };
    await rt.mutated();
    check('a popup kept in the page but hidden after it closes (no box) gives the picture back', dump(img), original);
  }

  {
    const page = await open('single', 2);
    const want = page.rt.take('want').filter((m) => m.detail);
    check('on a screen at ratio 2 the same box needs 760 px: the largest standard size, 768 x 576, still not HQ',
      [want[0].box.dpr, P.pickStillSize(want[0].box.w, want[0].box.h, want[0].box.dpr)], [2, { w: 768, h: 576 }]);
  }

  const bg = fs.readFileSync(path.join(REPO, 'extension', 'background.js'), 'utf8');
  const rtSrc = fs.readFileSync(path.join(REPO, 'extension', 'content', 'runtime.js'), 'utf8');
  ok('the background names a popup\'s picture "detail:<listing id>" and the runtime reads it back with DETAIL_ID',
    bg.includes('const detailId = (listingId) => `detail:${listingId}`;') && bg.includes('msg.detail === true ? detailId(item.listingId)')
    && rtSrc.includes('const DETAIL_ID = /^detail:(.+)$/;'));

  {
    const rt = await harness.startRuntime({ doc: harness.makeDocument(), settings: { renderGrid: false, viewIn3d: false, hqButton: false, compareButton: false } });
    await rt.flush();
    const atStart = rt.take('hello').length;
    await rt.change({ renderKey: 'cs2sk_' + '0'.repeat(48) });
    const onKey = rt.take('hello').length;
    await rt.change({ view: 'front' });
    check('the runtime says hello once at start, again when the key changes, and not for another setting',
      [atStart, onKey, rt.take('hello').length], [1, 1, 0]);
  }
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
