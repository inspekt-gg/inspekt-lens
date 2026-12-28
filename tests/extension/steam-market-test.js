#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');
const harness = require('./runtime-harness');
const { FakeDocument, FakeWindow } = require('./fake-dom');

const REPO = path.resolve(__dirname, '..', '..');
const fileUrl = (...p) => pathToFileURL(path.join(REPO, ...p)).href;
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const SAMPLE = JSON.parse(read('tests', 'extension', 'samples', 'steam-market-listings.json'));
const CARDS = read('tests', 'extension', 'samples', 'steam-market-cards.html');
const ORIGIN = 'https://steamcommunity.com';
const PAGE = `${ORIGIN}/market/listings/730/G1807209A023004`;
const LISTINGS_ANSWER = `${ORIGIN}/market/actions?q=QueryListingsForItem&qp=%5B%5D`;
const [FIRST_ID, SECOND_ID, THIRD_ID, TAGGED_ID, BARE_ID] = SAMPLE.first.map((l) => l.listingid);
const NEXT_ID = SAMPLE.next[0].listingid;
const ACCOUNT = {
  steamid: '76561190000000001', accountName: 'account-name-marker', sessionid: 'session-marker', wallet: 'wallet-marker',
  notification: 'notification-marker', sellerSteamId: '76561190000000002', sellerName: 'seller-name-marker', assetOwner: '76561190000000003',
};

const u = (s) => new URL(s);
const root = (html) => harness.parseHtml(html);
const settle = () => new Promise((r) => setTimeout(r, 10));

const withSeller = (listing) => ({
  ...listing,
  seller: { steamid: ACCOUNT.sellerSteamId, persona: ACCOUNT.sellerName },
  asset: { ...listing.asset, owner: ACCOUNT.assetOwner, owner_descriptions: [{ value: ACCOUNT.sellerName }] },
});

function renderContext(listings) {
  return {
    steamid: ACCOUNT.steamid,
    sessionid: ACCOUNT.sessionid,
    user: { account_name: ACCOUNT.accountName, steamid: ACCOUNT.steamid },
    queryData: JSON.stringify({
      queries: [
        { queryKey: ['wallet'], state: { data: { balance: ACCOUNT.wallet, listings: [{ note: ACCOUNT.wallet }] } } },
        { queryKey: ['notifications'], state: { data: { pages: [{ listings: [{ text: ACCOUNT.notification }] }] } } },
        { queryKey: ['market_item_search', { appid: 730 }], state: { data: { pages: [{ listings, viewer: ACCOUNT.steamid }] } } },
      ],
    }),
  };
}

function openPage({ SSR, answers = {} }) {
  const posted = [];
  const ctx = vm.createContext({
    URL, console: { debug() {} }, SSR,
    fetch: async (url) => ({ ok: true, clone() { return this; }, text: async () => answers[url], json: async () => JSON.parse(answers[url]) }),
    location: { origin: ORIGIN, href: PAGE, hostname: 'steamcommunity.com' },
    document: { readyState: 'complete', addEventListener() {} },
    postMessage: (m) => posted.push(m),
    addEventListener() {},
  });
  vm.runInContext('var window = globalThis;', ctx);
  for (const f of ['content/adapter-api.js', 'sites/steam-market.js', 'content/main-tap.js']) vm.runInContext(read('extension', f), ctx);
  return {
    fetch: (url) => vm.runInContext(`fetch(${JSON.stringify(url)})`, ctx),
    items: () => posted.filter((m) => m.kind === 'items').flatMap((m) => m.items),
    text: () => JSON.stringify(posted),
  };
}

function docWith(...ids) {
  const page = root(CARDS);
  const doc = harness.makeDocument();
  for (const id of ids) doc.body.append(page.querySelector(`#${id}`));
  return doc;
}

async function runtimeOn(doc, settings, items, catalogIdOf) {
  const rt = await harness.startRuntime({
    doc, site: 'sites/steam-market.js', href: PAGE,
    settings: { renderGrid: false, viewIn3d: true, view3dOpens: 'modal', view: 'hero', hqButton: false, compareButton: false, ...settings },
  });
  rt.items(items);
  await rt.flush();
  const asked = rt.take('resolve').flatMap((m) => m.items);
  rt.say({ type: 'resolved', results: asked.map((i) => {
    const catalogId = catalogIdOf(i);
    return { listingId: i.listingId, catalogId, studioUrl: catalogId ? 'https://inspekt.gg/?s=x' : null, note: null, title: 'AK-47 | Redline', facts: [], grade: null };
  }) });
  await rt.mutated();
  return { rt, asked };
}

async function main() {
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  await import(fileUrl('extension', 'content', 'swap.js'));
  await import(fileUrl('extension', 'sites', 'steam-market.js'));
  const X = await import(fileUrl('extension', 'lib', 'inspect.js'));
  const L = globalThis.__inspektLens;
  const market = L.adapters.find((a) => a.name === 'steam-market');
  const parse = (part) => L.collectItems(market.tap.parse([part]));

  console.log('\n1. the pages and the answers it reads');
  const paths = ['/market/listings/730/G1807209A023004', '/market/listings/730/AK-47%20%7C%20Redline%20%28Field-Tested%29', '/market/listings/440/Example', '/market/', '/market/search', '/id/someone/inventory/'];
  check('pages: a CS2 listing page, not another game, the market\'s front page, its search or an inventory',
    paths.map((p) => market.pages(u(ORIGIN + p))), [true, true, false, false, false, false]);
  check('  Compare on the same pages', paths.map((p) => market.comparePages(u(ORIGIN + p))), [true, true, false, false, false, false]);
  const mm = (s, method = 'GET') => market.tap.match(u(s), method);
  check('match: a listing page and the listings query, GET', [mm(PAGE), mm(LISTINGS_ANSWER)], [true, true]);
  check('  not another query, a POST, another market path or another host',
    [mm(`${ORIGIN}/market/actions?q=QueryWalletInfo&qp=[]`), mm(LISTINGS_ANSWER, 'POST'), mm(`${ORIGIN}/market/mylistings`), mm(LISTINGS_ANSWER.replace('steamcommunity.com', 'evil.example'))],
    [false, false, false, false]);
  check('the 3D window falls back to the extension\'s own page, as on Steam inventories', market.frameFallback, 'extension-page');
  const loaded = async (pathname) => {
    const files = [];
    const source = read('extension', 'content', 'isolated.js').replace('await import(', 'await load(');
    vm.runInNewContext(source, { console, location: { hostname: 'steamcommunity.com', pathname }, chrome: { runtime: { getURL: (f) => f } }, load: async (f) => { files.push(f); } });
    await settle();
    return files.filter((f) => f.startsWith('sites/'));
  };
  check('the loader takes this adapter on a market page and the inventory one elsewhere on Steam',
    [await loaded('/market/listings/730/G1807209A023004'), await loaded('/id/someone/inventory/')], [['sites/steam-market.js'], ['sites/steam.js']]);

  console.log('\n2. an item, and the certificate laid over it');
  const items = parse(renderContext(SAMPLE.first));
  check('every listing with a certificate, by its listing id; not the one without', items.map((i) => i.listingId), [FIRST_ID, SECOND_ID, THIRD_ID, TAGGED_ID]);
  const merged = items.map((i) => X.mergeInspect(i));
  check('  definition 7, paint 282, the pattern and the float the card shows',
    merged.map((i) => [i.defIndex, i.paintIndex, i.paintSeed, Math.round(i.float * 1e6) / 1e6]),
    [[7, 282, 333, 0.64711], [7, 282, 661, 0.153218], [7, 282, 662, 0.153218], [7, 282, 999, 0.101]]);
  check('  the stickers by slot and id, StatTrak and the name tag',
    [merged[0].stickers.map((s) => [s.slot, s.id]), merged.map((i) => i.stattrak), merged.map((i) => i.nameTag)],
    [[[0, 4965], [2, 5072]], [false, false, true, false], [null, null, null, 'Example Tag']]);
  const priced = (label, cents, currency = 1, fee = 0) => {
    const [i] = parse({ data: { listings: [{ ...SAMPLE.first[0], strSubtotal: label, unPricePerUnit: cents, unFeePerUnit: fee, eCurrency: currency }] } });
    return [i.price, i.currency];
  };
  const withFee = ([label, cents, fee]) => priced(label, cents, 1, fee)[0];
  check('the price where its figure is the card\'s label, with its currency', [priced('$27.11', 2711), priced('39,99€', 3999, 3), priced('¥ 4,020', 402000, 8)],
    [[2711, 'USD'], [3999, 'EUR'], [402000, 'JPY']]);
  check('  and no price where the two disagree', priced('$27.11', 2399)[0], null);
  check('signed in, the label holds the price and the fee: four live listings',
    [['$21.47', 1868, 279], ['$21.48', 1869, 279], ['$21.51', 1871, 280], ['$22.38', 1947, 291]].map(withFee), [2147, 2148, 2151, 2238]);
  check('  a fee of 0, and none at all, where the price alone is the label', [['$27.11', 2711, 0], ['$27.11', 2711, null]].map(withFee), [2711, 2711]);
  check('  no price where the sum is not the label, or the fee is missing or not a whole number',
    [['$21.47', 1868, 280], ['$21.47', 1868, null], ['$21.47', 1868, '279'], ['$21.47', 1868, 278.5], ['$21.47', 1868, NaN]].map(withFee), [null, null, null, null, null]);
  check('a direct address: the listing the page opened with', parse({ initialSelectedListing: SAMPLE.first[1] }).map((i) => i.listingId), [SECOND_ID]);
  check('nothing from another game, or from junk',
    [parse({ data: { listings: [{ ...SAMPLE.first[0], asset: { ...SAMPLE.first[0].asset, appid: 440 } }] } }), parse(null), parse({ queryData: '{' }), market.tap.parse(null)], [[], [], [], []]);

  console.log('\n3. through the tap, on a signed-in page');
  {
    const page = openPage({
      SSR: {
        renderContext: renderContext(SAMPLE.first.map(withSeller)),
        loaderData: ['true', JSON.stringify({ initialSelectedListing: withSeller(SAMPLE.first[0]), myOrders: [{ steamid: ACCOUNT.steamid }] })],
      },
      answers: {
        [LISTINGS_ANSWER]: JSON.stringify({ data: { listings: SAMPLE.next.map(withSeller), viewer: ACCOUNT.steamid } }),
        [PAGE]: ['{"clientAssets":[]}', '{}', '{}', JSON.stringify(renderContext(SAMPLE.next.map(withSeller))), 'true', JSON.stringify({ initialSelectedListing: withSeller(SAMPLE.first[1]) })].join('\n'),
      },
    });
    check('the listings in the page itself are posted', [...new Set(page.items().map((i) => i.listingId))], [FIRST_ID, SECOND_ID, THIRD_ID, TAGGED_ID]);
    let n = page.items().length;
    await page.fetch(LISTINGS_ANSWER);
    await settle();
    check('  the next page of listings, as it is scrolled in', page.items().slice(n).map((i) => i.listingId), [NEXT_ID]);
    n = page.items().length;
    await page.fetch(PAGE);
    await settle();
    check('  and a page Steam loads inside the app, one JSON document per line', page.items().slice(n).map((i) => i.listingId), [NEXT_ID, SECOND_ID]);
    check('nothing of the account, the wallet, the notifications or a seller is posted', Object.entries(ACCOUNT).filter(([, v]) => page.text().includes(v)).map(([k]) => k), []);
    const own = JSON.stringify(market.tap.parse([renderContext(SAMPLE.first.map(withSeller))]));
    check('  nor returned by the adapter, before the shared filter', Object.entries(ACCOUNT).filter(([, v]) => own.includes(v)).map(([k]) => k), []);
    ok('  though the page and its answers held all of it', Object.values(ACCOUNT).every((v) => JSON.stringify([renderContext(SAMPLE.first.map(withSeller)), SAMPLE.first.map(withSeller)]).includes(v)));
  }

  console.log('\n4. the cards');
  const grid = market.findCards(root(CARDS).querySelector('#grid'));
  check('findCards: each card by the listing id in its own link', grid.map((c) => c.listingId), [FIRST_ID, SECOND_ID, THIRD_ID, TAGGED_ID, BARE_ID]);
  check('  the card is the box inside the link (Steam\'s link has none), and the picture its background', [grid[0].card.getAttribute('class'), grid[0].picture.getAttribute('style').startsWith('--bg-image')], ['card', true]);
  check('  a grid card takes the pill over its picture', grid.map((c) => [c.linkMount, c.linkPlacement]), grid.map(() => [undefined, undefined]));
  const [row] = market.findCards(root(CARDS).querySelector('#list'));
  check('a list row: the pill follows the name, and Compare\'s frame covers the row',
    [row.listingId, row.linkMount.getAttribute('class'), row.linkPlacement, row.pickMount.getAttribute('class')], [SECOND_ID, 'name', 'inline', 'row-outer']);
  {
    const doc = docWith('grid');
    const { asked } = await runtimeOn(doc, {}, items, (i) => (i.listingId === THIRD_ID ? null : 'ak47_x'));
    check('the runtime asks about the listings on the page that have a certificate', asked.map((i) => i.listingId), [FIRST_ID, SECOND_ID, THIRD_ID, TAGGED_ID]);
    check('  one pill in each, none for an item outside the catalog and none without a certificate',
      doc.querySelectorAll('.card').map((c) => c.querySelectorAll('.picture inspekt-lens-3d').length), [1, 1, 0, 1, 0]);
  }
  {
    const doc = docWith('list');
    await runtimeOn(doc, {}, items, () => 'ak47_x');
    check('  in the list view the pill is in the name', [doc.querySelectorAll('.name inspekt-lens-3d').length, doc.querySelectorAll('inspekt-lens-3d').length], [1, 1]);
  }

  console.log('\n5. an item\'s own view');
  {
    const page = root(CARDS);
    const got = market.detailMount(page);
    check('detailMount: the open slide\'s inspect link, not the slide beside it', [got.mount.getAttribute('class'), got.inspectLink === L.inspectHex(SAMPLE.first[1].asset.asset_properties[2].string_value)], ['links', true]);
    ok('  with that slide\'s picture', got.picture === page.querySelector('#slide-open img'));
    page.querySelector('#slide-open img').setAttribute('src', 'https://example.com/other.png');
    check('  not a picture that is no item picture', market.detailMount(page).picture, undefined);
    page.querySelector('#item').remove();
    check('  and nothing with no item open', market.detailMount(page), null);
  }
  {
    const doc = docWith('grid', 'item');
    const { rt } = await runtimeOn(doc, {}, items, () => 'ak47_x');
    const links = doc.querySelector('.links');
    check('the controls follow the inspect link in the open slide, and the inert one has none',
      [links.children.map((c) => c.tagName), doc.querySelectorAll('#slide-before inspekt-lens-controls').length], [['a', 'inspekt-lens-controls', 'button'], 0]);
    links.children[0].setAttribute('href', `steam://run/730//+csgo_econ_action_preview%20${SAMPLE.first[0].asset.asset_properties[2].string_value}`);
    await rt.mutated();
    check('  and stay one set when the slider moves to another item', links.children.map((c) => c.tagName), ['a', 'inspekt-lens-controls', 'button']);
  }

  console.log('\n6. renders');
  {
    const doc = docWith('grid', 'item');
    const [first] = doc.querySelectorAll('.card');
    const picture = first.querySelector('[style*="--bg-image"]');
    const own = picture.getAttribute('style');
    const large = doc.querySelector('#slide-open img');
    picture.rect = { width: 256, height: 128 };
    large.rect = { width: 512, height: 384 };
    const { rt } = await runtimeOn(doc, { renderGrid: true }, items, () => 'ak47_x');
    rt.seen(first, true);
    const wants = rt.take('want');
    check('Render grid pictures on: the card on screen and the open item\'s picture are asked for, no other card',
      wants.map((w) => [w.listingId, w.box.w, w.box.h, w.detail === true]).sort(), [[FIRST_ID, 256, 128, false], [SECOND_ID, 512, 384, true]]);
    const SMALL = 'data:image/webp;base64,AAAA';
    const LARGE = 'data:image/webp;base64,BBBB';
    rt.say({ type: 'image', listingIds: [FIRST_ID], dataUrl: SMALL, view: 'hero' });
    rt.say({ type: 'image', listingIds: [`detail:${SECOND_ID}`], dataUrl: LARGE, view: 'hero' });
    await rt.flush();
    ok('  the card shows its render over Steam\'s background, which stays in the style', picture.getAttribute('style').startsWith(own) && picture.getAttribute('style').includes(SMALL));
    check('  and the item\'s view shows its own', large.getAttribute('src'), LARGE);
    await rt.mutated();
    check('  both survive the next scan, with nothing asked for twice', [picture.getAttribute('style').includes(SMALL), large.getAttribute('src'), rt.take('want').length], [true, LARGE, 0]);
    await rt.change({ renderGrid: false });
    check('  and Steam\'s pictures come back when it is switched off', [picture.getAttribute('style'), large.getAttribute('src')], [own, 'https://community.steamstatic.com/economy/image/OPEN']);
  }

  console.log('\n6b. the free pictures of the day are used, or there is no key');
  {
    const doc = docWith('grid', 'item');
    const [first, second] = doc.querySelectorAll('.card');
    for (const card of [first, second]) card.querySelector('[style*="--bg-image"]').rect = { width: 256, height: 128 };
    doc.querySelector('#slide-open img').rect = { width: 512, height: 384 };
    const pictures = () => JSON.stringify([...doc.querySelectorAll('[style*="--bg-image"]').map((el) => el.getAttribute('style')), doc.querySelector('#slide-open img').getAttribute('src')]);
    const own = pictures();
    const { rt } = await runtimeOn(doc, { renderGrid: true }, items, () => 'ak47_x');
    const state = (card) => card.querySelector('inspekt-lens-3d').shadow.querySelector('a').getAttribute('data-state');
    const asked = () => rt.take('want').map((w) => (w.detail ? `detail:${w.listingId}` : w.listingId)).sort();
    rt.seen(first, true);
    const [cardId, detailId] = asked();
    check('the card and the open item are asked for, and the button waits', [cardId, detailId, state(first)], [FIRST_ID, `detail:${SECOND_ID}`, 'pending']);
    const until = Date.now() + 2 * 3600 * 1000;
    const fail = async (reason, ids = [cardId, detailId]) => { rt.say({ type: 'failed', listingIds: ids, reason }); await rt.flush(); };
    await fail({ status: 429, code: 'ip_daily_limit', until });
    check('ip_daily_limit: the button says nothing of it and Steam\'s pictures are as they were', [state(first), pictures() === own], [null, true]);
    await rt.mutated();
    check('  the next scan asks for nothing', asked(), []);
    check('  one timer waits for 00:00 UTC', rt.longTimers().map((ms) => Math.round(ms / 60_000)), [120]);
    await rt.runLongTimers();
    check('  and then both are asked for again', asked(), [cardId, detailId]);
    await fail({ status: 0, code: 'no_key' });
    check('no_key: the button says nothing of it either, and nothing is asked for', [state(first), asked()], [null, []]);
    rt.say({ type: 'embed-ready', ready: true });
    await rt.flush();
    check('  until the background says the key or the switch changed', asked(), [cardId, detailId]);
    await fail({ status: 400, code: 'bad_request' });
    rt.say({ type: 'embed-ready', ready: true });
    await rt.flush();
    check('any other failure is shown, and is not asked for again by that', [state(first), asked()], ['failed', []]);
    rt.take('hello');
    await rt.change({ freePictures: true });
    check('the free pictures turned on in the popup: the tab says hello, which the background answers', rt.take('hello').length, 1);
  }

  console.log('\n7. Compare on a list row');
  {
    for (const f of ['theme.js', 'modal.js', 'compare.js']) await import(fileUrl('extension', 'content', f));
    const doc = new FakeDocument();
    const win = new FakeWindow(doc);
    doc.defaultView = win;
    win.getComputedStyle = () => ({ position: 'static', paddingRight: '0px' });
    const [outer, line, picture] = ['div', 'div', 'div'].map((tag) => doc.createElement(tag));
    outer.append(line);
    line.append(picture);
    doc.body.append(outer);
    const resolved = { catalogId: 'ak47_x', studioUrl: 'https://inspekt.gg/?s=x', title: 'AK-47 | Redline', facts: [], grade: null };
    L.compare.attach({
      doc, win, cards: () => [{ listingId: SECOND_ID, card: outer, picture, mount: outer, item: items[1], resolved }],
      send: () => true, listPage: () => true, settings: () => ({ compareButton: true }), site: ORIGIN, embed: async () => ({}),
    });
    doc.dispatch(doc.documentElement.children.find((n) => n.tagName === 'INSPEKT-LENS-COMPARE').shadow.find('fab'), 'click');
    const has = (el) => el.children.some((n) => n.tagName === 'INSPEKT-LENS-COMPARE-PICK');
    check('the pick frame goes where the adapter says, and the row itself is left alone', [has(outer), has(line), line.getAttribute('style')], [true, false, null]);
  }
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
