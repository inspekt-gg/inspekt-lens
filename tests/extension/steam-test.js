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
const INVENTORY = JSON.parse(read('tests', 'extension', 'samples', 'steam-inventory.json'));
const PANEL = read('tests', 'extension', 'samples', 'steam-iteminfo.html');
const NOVA_CERT = '5848B2B0B5F9E259407B78E152705A68546096C992B25B18C25D3A5D505948CC133A5D505C48B11A3A5D505A48E0123A5D505B48CC1230322850FA594E5058480B65DB5C30181DE1D9616715EEF7D31800FA5DCD06F642';
const EMBED = 'https://inspekt.gg/embed?s=nova_x&wear=0.0514&seed=666&view=hero&ui=minimal&theme=dark&light=inspect&origin=https%3A%2F%2Fsteamcommunity.com&key=cs2xf_EXAMPLEEXAMPLE';
const u = (s) => new URL(s);

async function main() {
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  await import(fileUrl('extension', 'content', 'swap.js'));
  await import(fileUrl('extension', 'sites', 'steam.js'));
  const X = await import(fileUrl('extension', 'lib', 'inspect.js'));
  const P = await import(fileUrl('extension', 'lib', 'params.js'));
  const L = globalThis.__inspektLens;
  const steam = L.adapters.find((a) => a.name === 'steam');

  console.log('\n1. the tap and the pages');
  const mm = (s, method = 'GET') => steam.tap.match(u(s), method);
  check('match: the CS2 inventory\'s first page and the next, GET',
    [mm('https://steamcommunity.com/inventory/1/730/2?l=english&count=75&preserve_bbcode=1&raw_asset_properties=1'), mm('https://steamcommunity.com/inventory/1/730/2?l=english&count=2000&start_assetid=9')], [true, true]);
  check('  not another game, a POST, another host or another path',
    [mm('https://steamcommunity.com/inventory/1/440/2'), mm('https://steamcommunity.com/inventory/1/730/2', 'POST'), mm('https://evil.example/inventory/1/730/2'), mm('https://steamcommunity.com/inventory/1/730/2/x')], [false, false, false, false]);
  check('pages: /id/<name>/inventory and /profiles/<id>/inventory, with or without the slash',
    ['/id/someone/inventory/', '/id/someone/inventory', '/profiles/1/inventory/'].map((p) => steam.pages(u(`https://steamcommunity.com${p}`))), [true, true, true]);
  check('  not a profile, its inventory history, the market or a profile\'s list of trade offers',
    ['/id/someone', '/id/someone/inventoryhistory/', '/market/', '/id/someone/tradeoffers/'].map((p) => steam.pages(u(`https://steamcommunity.com${p}`))), [false, false, false, false]);
  check('  no Compare', typeof steam.comparePages, 'undefined');
  check('  and frameFallback names the extension page', steam.frameFallback, 'extension-page');

  console.log('\n2. parse, and the certificate laid over it');
  const items = L.collectItems(steam.tap.parse(INVENTORY));
  check('every asset with a certificate (7 of 9), by its tile\'s id; not the sticker or the coin, which have none',
    items.map((i) => i.listingId), [1, 2, 3, 4, 5, 6, 7].map((n) => `730_2_${n}`));
  check('  each keeps its certificate as its inspect link', items.every((i) => L.inspectHex(i.inspectLink) === L.inspectHex(INVENTORY.asset_properties.find((a) => `730_2_${a.assetid}` === i.listingId).asset_properties.find((p) => p.propertyid === 6).string_value)), true);
  const merged = Object.fromEntries(items.map((i) => [i.listingId, X.mergeInspect(i)]));
  const nova = merged['730_2_6'];
  check('the Souvenir Nova: definition 35, paint 1337, seed 666, the float, Souvenir',
    [nova.defIndex, nova.paintIndex, nova.paintSeed, Math.round(nova.float * 1e6) / 1e6, nova.souvenir, nova.stattrak], [35, 1337, 666, 0.0514, true, false]);
  check('  its four stickers by slot and id, and its charm (definition 83) with its offset',
    [nova.stickers.map((s) => [s.slot, s.id]), nova.charm?.id, ['x', 'y', 'z'].every((k) => Number.isFinite(nova.charm?.[k]))], [[[1, 9620], [4, 8553], [2, 9528], [3, 9492]], 83, true]);
  check('  its market name and picture', [nova.marketHashName, nova.iconUrl.startsWith('https://community.akamai.steamstatic.com/economy/image/i0CoZ81Ui0m')], ['Souvenir Nova | Rain Station (Factory New)', true]);
  const deagle = merged['730_2_5'];
  check('the Desert Eagle: the name tag from property 5 (the certificate has none), the wear from property 2, its sticker in slot 4',
    [deagle.nameTag, Math.round(deagle.float * 1e6) / 1e6, deagle.paintSeed, deagle.stickers.map((s) => [s.slot, s.id])], ['Test Tag', 0.2154, 555, [[4, 8967]]]);
  const hq = (item) => new URL(P.buildHqUrls(item, { id: 'row_x' }).front).searchParams;
  check('  its HQ still is asked for by parameters, since /api/still?inspect= would read neither from the certificate',
    [hq(deagle).has('inspect'), hq(deagle).get('wear'), hq(deagle).get('name')], [false, '0.2154', 'Test Tag']);
  check('  the Nova, whose certificate has its wear, is still asked for by the link', [hq(nova).has('inspect'), hq(nova).has('wear')], [true, false]);
  check('the StatTrak Glock-18: StatTrak, with the certificate\'s kill count', [merged['730_2_2'].stattrak, merged['730_2_2'].killCount], [true, 0]);
  check('the Karambit and the gloves: definition and paint index', [[merged['730_2_3'].defIndex, merged['730_2_3'].paintIndex], [merged['730_2_4'].defIndex, merged['730_2_4'].paintIndex]], [[507, 1480], [5030, 1405]]);
  check('the charm Big Kev: definition 1355, its pattern 12345', [merged['730_2_7'].defIndex, merged['730_2_7'].charm], [1355, { id: 8, pattern: 12345 }]);
  check('an answer with nothing in it reads as no items', [steam.tap.parse({}), steam.tap.parse(null), steam.tap.parse({ assets: [{ appid: 730, assetid: '1' }] })], [[], [], []]);

  console.log('\n3. detailMount on the saved panel');
  const page = (html) => harness.parseHtml(html);
  const root = page(PANEL);
  const link = root.querySelector('#iteminfo1 a[href*="csgo_econ_action_preview"]');
  const got = steam.detailMount(root);
  check('the shown panel: its inspect link\'s row, after the link, the tile\'s asset id and the certificate',
    [got?.mount === link.parentElement, got?.after === link, got?.listingId, got?.inspectLink], [true, true, '730_2_6', NOVA_CERT]);
  const two = steam.detailMount(page(`<div class="item activeInfo" id="730_2_1"></div>${PANEL}`));
  check('  two tiles marked selected: the panel\'s link alone says which item', [two?.listingId, two?.inspectLink], [undefined, NOVA_CERT]);
  const hidden = PANEL.replace('position: static; z-index: 1; display: block;', 'position: absolute; z-index: 2; display: none;');
  check('both panels hidden: nothing', steam.detailMount(page(hidden)), null);
  const panel = (tile, inner) => `<div class="item activeInfo" id="${tile}"></div><div id="iteminfo0" data-featuretarget="iteminfo" style="position: static; z-index: 1; display: block;"><div>${inner}</div></div>`;
  check('another game\'s item (no inspect link): nothing',
    steam.detailMount(page(panel('440_2_9', '<a href="https://steamcommunity.com/market/listings/440/Mann%20Co.%20Supply%20Crate%20Key">View in Community Market</a>'))), null);
  check('a CS2 item with no certificate (a coin: no inspect link): nothing', steam.detailMount(page(panel('730_2_9', '<span>Singapore 2026 Coin</span>'))), null);

  console.log('\n4. the runtime on a Steam inventory');
  const run = async (catalogId) => {
    const doc = harness.makeDocument();
    for (const el of [...page(PANEL).children]) doc.body.append(el);
    const opened = [];
    const modal = { open(opts) { const m = { opts, srcs: [], setSrc(x, f) { this.srcs.push([x, f]); return true; }, setError() {}, close() {} }; opened.push(m); return m; } };
    const rt = await harness.startRuntime({
      doc, modal, site: 'sites/steam.js', href: 'https://steamcommunity.com/id/someone/inventory/',
      settings: { renderGrid: false, viewIn3d: true, view3dOpens: 'modal', view: 'hero', hqButton: false, compareButton: false },
    });
    rt.items(steam.tap.parse(INVENTORY));
    await rt.flush();
    const asked = rt.take('resolve').flatMap((m) => m.items);
    rt.say({ type: 'resolved', results: asked.map((i) => ({ listingId: i.listingId, catalogId: i.listingId === '730_2_6' ? catalogId : null, studioUrl: catalogId ? 'https://inspekt.gg/?s=x' : null, note: null, title: 'Souvenir Nova | Rain Station', facts: [] })) });
    await rt.mutated();
    const row = doc.querySelector('#iteminfo1 a[href*="csgo_econ_action_preview"]').parentElement;
    return { doc, rt, opened, asked, row };
  };
  {
    const { doc, rt, opened, asked, row } = await run('x');
    check('the runtime asks about the tapped items, the shown one among them', asked.some((i) => i.listingId === '730_2_6' && i.nameTag === null && i.souvenir === true), true);
    check('  a catalog item: the controls go right after the inspect link, in its row', row.children.map((c) => c.tagName), ['a', 'inspekt-lens-controls']);
    rt.say({ type: 'embed-ready', ready: true });
    await rt.flush();
    const pill = doc.querySelector('inspekt-lens-3d');
    const a = pill.shadow.children.find((c) => c.tagName === 'a');
    check('  a click opens the window, with content/frame-host.html as its frameHost',
      [a.fire('click', { button: 0 }).defaultPrevented, opened.length, opened[0]?.opts.frameHost], [true, 1, 'chrome-extension://test/content/frame-host.html']);
  }
  {
    const { row } = await run(null);
    check('an item outside the catalog: no controls', row.children.map((c) => c.tagName), ['a']);
  }
  const embed = P.buildEmbedUrl({ float: 0.04, paintSeed: 666, stickers: [] }, { id: 'nova_x' }, { origin: 'https://steamcommunity.com', key: 'cs2xf_EXAMPLE' });
  check('the embed URL names https://steamcommunity.com as its origin', new URL(embed).searchParams.get('origin'), 'https://steamcommunity.com');

  console.log('\n5. content/frame-host.js');
  const hostSrc = read('extension', 'content', 'frame-host.js');
  const hostRig = (hash) => {
    const doc = new FakeDocument();
    const win = new FakeWindow(doc);
    const posts = [];
    win.parent = { postMessage: (d, o) => posts.push([d, o]) };
    vm.runInContext(hostSrc, vm.createContext({ window: win, document: doc, location: { hash }, URL }));
    const frame = doc.body.children.find((c) => c.tagName === 'IFRAME') ?? null;
    const key = (k) => { for (const l of win.listeners.filter((x) => x.type === 'keydown')) l.fn({ key: k }); };
    return { win, frame, posts, key };
  };
  const at = (x) => `#${encodeURIComponent(x)}`;
  for (const [name, hash] of [
    ['another site', at('https://evil.example/embed?s=x')],
    ['inspekt.gg\'s studio', at('https://inspekt.gg/?s=x')],
    ['a host that starts with inspekt.gg', at('https://inspekt.gg.evil.example/embed?s=x')],
    ['http', at('http://inspekt.gg/embed?s=x')],
    ['a javascript: URL', at('javascript:alert(1)//https://inspekt.gg/embed?')],
    ['a hash that does not decode', '#%E0%A4%A'],
    ['no hash', ''],
  ]) {
    const r = hostRig(hash);
    check(`${name}: no frame, and no listener`, [r.frame, r.win.listeners.length], [null, 0]);
  }
  {
    const r = hostRig(at(EMBED));
    const want = new URL(EMBED);
    want.searchParams.delete('origin');
    check('an inspekt.gg/embed URL: one frame, its URL without origin, with the window\'s allow and referrerpolicy',
      [r.frame?.getAttribute('src'), r.frame?.getAttribute('allow'), r.frame?.getAttribute('referrerpolicy')], [want.href, 'autoplay; fullscreen', 'strict-origin']);
    ok('  every other parameter as it came, the key last', /&key=cs2xf_EXAMPLEEXAMPLE$/.test(r.frame.getAttribute('src')) && !/origin=/.test(r.frame.getAttribute('src')));
    const from = (data, origin = 'https://inspekt.gg', source = r.frame.contentWindow) => r.win.message(data, { origin, source });
    from({ channel: 'cs2embed', type: 'progress', value: 0.1 });
    from({ channel: 'cs2embed', type: 'error', code: 'key_unknown', message: '' });
    from({ channel: 'inspekt-lens/embed-keys', type: 'escape' });
    check('the embed\'s messages and its Escape go on unchanged, to https://steamcommunity.com', r.posts, [
      [{ channel: 'cs2embed', type: 'progress', value: 0.1 }, 'https://steamcommunity.com'],
      [{ channel: 'cs2embed', type: 'error', code: 'key_unknown', message: '' }, 'https://steamcommunity.com'],
      [{ channel: 'inspekt-lens/embed-keys', type: 'escape' }, 'https://steamcommunity.com'],
    ]);
    r.posts.length = 0;
    from({ channel: 'cs2embed', type: 'loaded' }, 'https://evil.example');
    from({ channel: 'cs2embed', type: 'loaded' }, 'https://inspekt.gg', {});
    from({ channel: 'something-else', type: 'loaded' });
    from('cs2embed');
    check('  nothing from another origin, another window, another channel or a string', r.posts, []);
    r.key('Enter');
    r.key('Escape');
    check('  an Escape pressed in the page itself goes up as the same message', r.posts, [[{ channel: 'inspekt-lens/embed-keys', type: 'escape' }, 'https://steamcommunity.com']]);
  }
  const hostHtml = read('extension', 'content', 'frame-host.html');
  check('frame-host.html loads frame-host.js and has no inline script', [/<script src="frame-host\.js"><\/script>/.test(hostHtml), [...hostHtml.matchAll(/<script(?![^>]*\ssrc=)/g)].length], [true, 0]);

  console.log('\n6. content/embed-frame.js');
  const frameSrc = read('extension', 'content', 'embed-frame.js');
  const frameRig = (parent, runtime = true) => {
    const listeners = [];
    const posts = [];
    const win = { top: {}, parent: { postMessage: (d, o) => posts.push([d, o]) }, addEventListener: (t, fn) => listeners.push([t, fn]) };
    const chrome = runtime ? { runtime: { getURL: (p) => `chrome-extension://test/${p}` } } : undefined;
    vm.runInContext(frameSrc, vm.createContext({ window: win, location: parent === null ? {} : { ancestorOrigins: [parent] }, document: { referrer: '' }, URL, chrome }));
    for (const [t, fn] of listeners) if (t === 'keydown') fn({ key: 'Escape' });
    return posts;
  };
  const escape = { channel: 'inspekt-lens/embed-keys', type: 'escape' };
  const alive = { channel: 'inspekt-lens/embed-keys', type: 'alive' };
  check('alive, then Escape, go to a Steam parent, and to this extension\'s frame-host page, each at its own origin',
    [frameRig('https://steamcommunity.com'), frameRig('chrome-extension://test')],
    [[[alive, 'https://steamcommunity.com'], [escape, 'https://steamcommunity.com']], [[alive, 'chrome-extension://test'], [escape, 'chrome-extension://test']]]);
  check('  not to another extension\'s page, another site, or an extension page where there is no runtime to name ours',
    [frameRig('chrome-extension://other'), frameRig('https://evil.example'), frameRig('chrome-extension://test', false)], [[], [], []]);
  check('  and still to the four markets', frameRig('https://csfloat.com'), [[alive, 'https://csfloat.com'], [escape, 'https://csfloat.com']]);
  check('  with no parent named (Firefox inside frame-host.html) they are addressed to this extension\'s own origin, and with no runtime nothing is posted',
    [frameRig(null), frameRig(null, false)], [[[alive, 'chrome-extension://test'], [escape, 'chrome-extension://test']], []]);

  console.log('\n7. renders on a Steam inventory');
  const ICON = 'https://community.akamai.steamstatic.com/economy/image/abc/96fx96f?allow_animated=1';
  const tileHtml = (id, cls = 'item app730 context2', inner = `<img src="${ICON}">`) =>
    `<div class="itemHolder"><div class="${cls}" id="${id}" style="border-color: rgb(94, 152, 217);">${inner}<a href="#${id}" class="inventory_item_link"></a></div></div>`;
  const grid = page([
    tileHtml('730_2_1'),
    tileHtml('730_2_2', 'item app730 context2', `<span class="other-extension">0.07</span><img src="${ICON}">`),
    tileHtml('440_2_3', 'item app440 context2'),
    tileHtml('730_6_4', 'item app730 context6'),
    tileHtml('730_2_5', 'item app730 context2', ''),
    tileHtml('730_2_7', 'item app730 context2', `<img class="other-extension" src="chrome-extension://other/badge.png"><img src="${ICON}">`),
    tileHtml('730_2_8', 'item app730 context2', '<img>'),
    '<div class="itemHolder disabled"></div>',
  ].join(''));
  const cards = steam.findCards(grid);
  check('findCards: each CS2 tile with a picture, by its id, its own <img> child, and no pill',
    cards.map((c) => [c.listingId, c.card.getAttribute('id'), c.picture.tagName, c.picture.parentElement === c.card, c.linkPlacement]),
    [['730_2_1', '730_2_1', 'img', true, 'none'], ['730_2_2', '730_2_2', 'img', true, 'none'], ['730_2_7', '730_2_7', 'img', true, 'none']]);
  ok('  not another game\'s tile, another context\'s, a tile with no picture yet (none, or an <img> Steam has not filled) or an empty holder', cards.length === 3);
  ok('  and Steam\'s picture where another extension put an <img> of its own before it', cards[2].picture.getAttribute('src') === ICON);
  const big = root.querySelector('#iteminfo1 img');
  check('detailMount names the shown panel\'s large picture, its first <img>', [got?.picture === big, /\/330x192\?allow_animated=1$/.test(big.getAttribute('src'))], [true, true]);
  {
    const sw = page(PANEL);
    const pic = sw.querySelector('#iteminfo1 img');
    pic.setAttribute('src', 'data:image/webp;base64,AAAA');
    check('  not a first <img> that is neither Steam\'s item picture nor ours', [steam.detailMount(sw)?.picture, steam.detailMount(sw)?.listingId], [undefined, '730_2_6']);
    pic.setAttribute(L.swap.MARK, '');
    ok('  and still once it carries our render (content/swap.js MARK)', steam.detailMount(sw)?.picture === pic);
  }
  {
    const doc = harness.makeDocument();
    for (const el of [...page(PANEL).children]) doc.body.append(el);
    const tile = doc.querySelector('div.item.app730');
    const tileImg = tile.children.find((c) => c.tagName === 'img');
    const panelImg = doc.querySelector('#iteminfo1 img');
    const before = [tileImg.getAttribute('src'), panelImg.getAttribute('src')];
    tileImg.rect = { width: 96, height: 96 };
    panelImg.rect = { width: 330, height: 192 };
    const rt = await harness.startRuntime({
      doc, site: 'sites/steam.js', href: 'https://steamcommunity.com/id/someone/inventory/',
      settings: { renderGrid: true, viewIn3d: true, view3dOpens: 'modal', view: 'hero', hqButton: false, compareButton: false },
    });
    rt.items(steam.tap.parse(INVENTORY));
    await rt.flush();
    const asked = rt.take('resolve').flatMap((m) => m.items);
    rt.say({ type: 'resolved', results: asked.map((i) => ({ listingId: i.listingId, catalogId: i.listingId === '730_2_6' ? 'nova_x' : null, studioUrl: 'https://inspekt.gg/?s=x', note: null, title: 'Souvenir Nova | Rain Station', facts: [] })) });
    await rt.mutated();
    const first = rt.take('want');
    check('Render grid pictures on: the panel\'s picture is asked for at its box, as the view\'s own',
      first.filter((w) => w.detail).map((w) => [w.listingId, w.box.w, w.box.h, w.view]), [['730_2_6', 330, 192, 'hero']]);
    check('  the tile is not asked for before it is on screen', first.filter((w) => !w.detail).length, 0);
    rt.seen(tile, true);
    check('  on screen it is, at the tile picture\'s 96 by 96', rt.take('want').map((w) => [w.listingId, w.box.w, w.box.h, w.detail === true]), [['730_2_6', 96, 96, false]]);
    const SMALL = 'data:image/webp;base64,AAAA';
    const LARGE = 'data:image/webp;base64,BBBB';
    rt.say({ type: 'image', listingIds: ['730_2_6'], dataUrl: SMALL, view: 'hero' });
    rt.say({ type: 'image', listingIds: ['detail:730_2_6'], dataUrl: LARGE, view: 'hero' });
    await rt.flush();
    check('the tile and the panel each show their render', [tileImg.getAttribute('src'), panelImg.getAttribute('src')], [SMALL, LARGE]);
    check('  each inside the box the Steam picture had (pictureHold), so nothing on the page moves',
      [tileImg.getAttribute('style'), panelImg.getAttribute('style')], ['object-fit: contain; width: 96px; height: 96px;', 'object-fit: contain; width: 330px; height: 192px;']);
    await rt.mutated();
    check('  and keep it over the next scan, with nothing asked for twice', [tileImg.getAttribute('src'), panelImg.getAttribute('src'), rt.take('want').length], [SMALL, LARGE, 0]);
    const row = doc.querySelector('#iteminfo1 a[href*="csgo_econ_action_preview"]').parentElement;
    check('  the tile takes no pill; the panel keeps its controls', [tile.querySelector('inspekt-lens-3d'), row.children.map((c) => c.tagName)], [null, ['a', 'inspekt-lens-controls']]);
    await rt.change({ renderGrid: false });
    check('Render grid pictures off: Steam\'s pictures are back, with nothing of ours left on them',
      [tileImg.getAttribute('src'), panelImg.getAttribute('src'), tileImg.hasAttribute('style'), panelImg.hasAttribute('style'), tileImg.hasAttribute(L.swap.MARK), panelImg.hasAttribute(L.swap.MARK)],
      [...before, false, false, false, false]);
    panelImg.complete = false;
    panelImg.rect = { width: 0, height: 0 };
    tileImg.complete = false;
    await rt.change({ renderGrid: true });
    await rt.mutated();
    rt.take('want');
    rt.say({ type: 'image', listingIds: ['730_2_6'], dataUrl: SMALL, view: 'hero' });
    await rt.flush();
    check('a Steam picture still loading: the panel\'s is not asked for and the tile\'s keeps Steam\'s, its box not known yet',
      [rt.take('want').filter((w) => w.detail).length, tileImg.getAttribute('src'), tileImg.hasAttribute(L.swap.MARK)], [0, before[0], false]);
    panelImg.rect = { width: 256, height: 192 };
    panelImg.complete = true;
    tileImg.complete = true;
    panelImg.fire('load');
    tileImg.fire('load');
    await rt.flush();
    const loaded = [rt.take('want').filter((w) => w.detail).map((w) => [w.listingId, w.box.w, w.box.h]), tileImg.getAttribute('src'), tileImg.getAttribute('style')];
    await rt.change({ renderGrid: false });
    tileImg.rect = { width: 0, height: 0 };
    rt.seen(tile, false);
    await rt.change({ renderGrid: true });
    await rt.mutated();
    rt.say({ type: 'image', listingIds: ['730_2_6'], dataUrl: SMALL, view: 'hero' });
    await rt.flush();
    const hidden = [tileImg.getAttribute('src'), tileImg.hasAttribute('style')];
    tileImg.rect = { width: 96, height: 96 };
    rt.seen(tile, true);
    await rt.flush();
    check('a tile Steam hides (another inventory page) takes no render, having no box to hold; back on screen it shows it at 96 by 96',
      [hidden, tileImg.getAttribute('src'), tileImg.getAttribute('style')], [[before[0], false], SMALL, 'object-fit: contain; width: 96px; height: 96px;']);
    check('  each loads, with no change to the page: the panel\'s is asked for at its box and the tile shows its render in the box it had',
      loaded, [[['730_2_6', 256, 192]], SMALL, 'object-fit: contain; width: 96px; height: 96px;']);
  }
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
