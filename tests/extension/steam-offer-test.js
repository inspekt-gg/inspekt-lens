#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');
const harness = require('./runtime-harness');

const REPO = path.resolve(__dirname, '..', '..');
const fileUrl = (...p) => pathToFileURL(path.join(REPO, ...p)).href;
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');
const INVENTORY = JSON.parse(read('tests', 'extension', 'samples', 'steam-inventory.json'));
const OFFER = read('tests', 'extension', 'samples', 'steam-tradeoffer.html');
const ITEM_PANEL = read('tests', 'extension', 'samples', 'steam-iteminfo.html');
const ORIGIN = 'https://steamcommunity.com';
const PRIVATE = {
  account: '76561190000000001', partner: '76561190000000002', partnerId: '1000000001',
  offer: '6000000001', token: 'token-marker', session: 'session-marker',
};
const RECEIVED = `${ORIGIN}/tradeoffer/${PRIVATE.offer}/`;
const NEW_OFFER = `${ORIGIN}/tradeoffer/new/?partner=${PRIVATE.partnerId}&token=${PRIVATE.token}`;
const YOURS = `${ORIGIN}/profiles/${PRIVATE.account}/inventory/json/730/2/?trading=1`;
const theirs = (offer, app = 730, context = 2) =>
  `${ORIGIN}/tradeoffer/${offer}/partnerinventory/?sessionid=${PRIVATE.session}&partner=${PRIVATE.partner}&appid=${app}&contextid=${context}`;
const IN_CATALOG = new Set([1, 2, 3, 4, 5, 6, 7].map((n) => `730_2_${n}`));
const STEAM_CONTROLS = ['trade_confirmbtn', 'btn_accept_trade_offer', 'btn_decline_trade_offer', 'btn_send_trade_offer', 'you_notready', 'you_ready'];
const PILL = 'inspekt-lens-3d';
const u = (s) => new URL(s);
const settle = () => new Promise((r) => setTimeout(r, 10));

function offerAnswer(assetids) {
  const wanted = new Set(assetids.map(String));
  const assets = INVENTORY.assets.filter((a) => wanted.has(a.assetid));
  return {
    success: true,
    more: false,
    more_start: false,
    rgInventory: Object.fromEntries(assets.map((a, pos) => [a.assetid, { id: a.assetid, classid: a.classid, instanceid: a.instanceid, amount: a.amount, pos: pos + 1 }])),
    rgCurrency: [],
    rgDescriptions: Object.fromEntries(INVENTORY.descriptions.map((d) => [`${d.classid}_${d.instanceid}`, { ...d, appid: String(d.appid) }])),
    rgAssetProperties: Object.fromEntries(INVENTORY.asset_properties.filter((a) => wanted.has(a.assetid)).map((a) => [a.assetid, a.asset_properties])),
    rgAssetAccessories: [],
  };
}

const PROTOTYPE_JS_OVERRIDES = `
  Array.from = (list) => (list && 'length' in Object(list) ? Array.prototype.slice.call(list) : []);
  Array.prototype.toArray = function () { return this.slice(); };
  Array.prototype.entries = Array.prototype.toArray;
  Array.prototype.toJSON = function () { return '[' + this.join(', ') + ']'; };
  Array.prototype.find = function (test, context) { for (var i = 0; i < this.length; i++) if (test.call(context, this[i], i)) return this[i]; };
`;

function openTap(href, answers) {
  const posted = [];
  const requests = [];
  class PageRequest {
    open(method, url) { this.url = url; requests.push(`${method} ${url}`); }
    addEventListener(type, fn) { this.onload = fn; }
    send() {
      this.status = 200;
      this.responseType = '';
      this.responseText = answers[this.url];
      this.onload?.call(this);
    }
  }
  const ctx = vm.createContext({ URL, console: { debug() {} }, XMLHttpRequest: PageRequest, location: u(href), document: { readyState: 'complete', addEventListener() {} }, postMessage: (m) => posted.push(m), addEventListener() {} });
  vm.runInContext('var window = globalThis;', ctx);
  for (const f of ['content/adapter-api.js', 'sites/steam.js', 'content/main-tap.js']) vm.runInContext(read('extension', f), ctx);
  vm.runInContext(PROTOTYPE_JS_OVERRIDES, ctx);
  return {
    requests,
    load(url) { vm.runInContext(`{ const r = new XMLHttpRequest(); r.open('GET', ${JSON.stringify(url)}); r.send(); }`, ctx); },
    items: () => posted.filter((m) => m.kind === 'items').flatMap((m) => m.items),
    text: () => JSON.stringify(posted),
  };
}

const isOurs = (el) => el.tagName.startsWith('inspekt-lens-');

function steamPart(el) {
  const style = el._style ? Object.entries(el._style).filter(([, v]) => typeof v !== 'function') : [];
  return [el.tagName, Object.entries(el.attrs).sort(), style, el.children.filter((c) => !isOurs(c)).map(steamPart)];
}

function steamElements(root) {
  return root.children.filter((c) => !isOurs(c)).flatMap((c) => [c, ...steamElements(c)]);
}

async function openOffer(steam, { href = RECEIVED, settings = {}, assetids = [1, 2, 3, 4, 5, 6, 8], prepare = () => {}, extra = '' } = {}) {
  const doc = harness.makeDocument();
  for (const el of [...harness.parseHtml(OFFER + extra).children]) doc.body.append(el);
  for (const el of doc.querySelectorAll('.itemHolder')) el.position = 'relative';
  prepare(doc);
  const before = JSON.stringify(steamPart(doc.body));
  const opened = [];
  const modal = { open(opts) { const m = { opts, srcs: [], setSrc(x) { this.srcs.push(x); return true; }, setError() {}, close() {} }; opened.push(m); return m; } };
  const rt = await harness.startRuntime({
    doc, modal, site: 'sites/steam.js', href,
    settings: { renderGrid: false, viewIn3d: true, view3dOpens: 'modal', view: 'hero', hqButton: true, compareButton: true, ...settings },
  });
  const log = [];
  const resolve = async () => {
    log.push(...rt.sent);
    const asked = rt.take('resolve').flatMap((m) => m.items);
    if (asked.length) {
      rt.say({ type: 'resolved', results: asked.map((i) => {
        const catalogId = IN_CATALOG.has(i.listingId) ? `row_${i.listingId.split('_')[2]}` : null;
        return { listingId: i.listingId, catalogId, studioUrl: catalogId ? `https://inspekt.gg/?s=${catalogId}` : null, note: null, title: catalogId, facts: [] };
      }) });
      await rt.flush();
    }
    return asked;
  };
  const scan = async () => { await rt.mutated(); await resolve(); };
  rt.items(steam.tap.parse(offerAnswer(assetids)));
  await rt.flush();
  const asked = await resolve();
  const tile = (n) => doc.querySelector(`#item730_2_${n}`);
  return {
    doc, rt, opened, asked, before, scan, log, tile,
    now: () => JSON.stringify(steamPart(doc.body)),
    withPill: () => doc.querySelectorAll(PILL).map((p) => p.parentElement.getAttribute('id')).sort(),
    link: (n) => tile(n).querySelector(PILL).shadow.children.find((c) => c.tagName === 'a'),
  };
}

function tapChecks(steam) {
  console.log('\n1. the pages and the two answers it reads');
  const pages = (p) => steam.pages(u(`${ORIGIN}${p}`));
  check('pages: a received offer, a new offer and a counter offer', [RECEIVED, `${ORIGIN}/tradeoffer/${PRIVATE.offer}`, NEW_OFFER].map((h) => steam.pages(u(h))), [true, true, true]);
  check('  not the list of offers, the privacy page, or an address that acts on an offer',
    ['/id/someone/tradeoffers/', '/profiles/1/tradeoffers/sent/', '/id/someone/tradeoffers/privacy', '/tradeoffer/1/accept', '/tradeoffer/1/decline', '/tradeoffer/1/cancel', '/tradeoffer/new/send', '/tradeoffer/new/confirm', '/tradeoffer/'].map(pages), Array(9).fill(false));
  check('  no Compare on any of them', typeof steam.comparePages, 'undefined');
  const reads = (url, method = 'GET') => steam.tap.match(u(url), method);
  check('reads your CS2 inventory, by profile, by custom address and by /my/',
    [YOURS, `${ORIGIN}/id/someone/inventory/json/730/2/?trading=1`, `${ORIGIN}/my/inventory/json/730/2`].map((x) => reads(x)), [true, true, true]);
  check('  and theirs, on a received and on a new offer', [theirs(PRIVATE.offer), theirs('new')].map((x) => reads(x)), [true, true]);
  check('  not another game\'s, another context\'s or another site\'s',
    [`${ORIGIN}/my/inventory/json/440/2/`, `${ORIGIN}/my/inventory/json/730/6/`, theirs('new', 440), theirs('new', 730, 6), theirs('new').replace('steamcommunity.com', 'evil.example')].map((x) => reads(x)), Array(5).fill(false));
  check('  not an address that accepts, declines, cancels, sends or confirms',
    ['accept', 'decline', 'cancel', 'send', 'confirm'].flatMap((act) => ['GET', 'POST'].map((method) => reads(`${ORIGIN}/tradeoffer/${PRIVATE.offer}/${act}`, method))), Array(10).fill(false));
  check('  and no POST at all', [YOURS, theirs('new')].map((x) => reads(x, 'POST')), [false, false]);
}

function parseChecks(steam, L, X) {
  console.log('\n2. what the answers give');
  const got = L.collectItems(steam.tap.parse(offerAnswer([1, 2, 3, 4, 5, 6, 7, 8, 9])));
  const same = L.collectItems(steam.tap.parse(INVENTORY));
  check('the same seven items, to the last field, as the inventory page\'s answer gives', got, same);
  const deagle = X.mergeInspect(got.find((i) => i.listingId === '730_2_5'));
  check('  the name tag, float, pattern seed and sticker of one of them', [deagle.nameTag, Math.round(deagle.float * 1e6) / 1e6, deagle.paintSeed, deagle.stickers.map((s) => [s.slot, s.id])], ['Test Tag', 0.2154, 555, [[4, 8967]]]);
  check('an item with no certificate is left out (a sticker, a coin)', got.some((i) => ['730_2_8', '730_2_9'].includes(i.listingId)), false);
  const broken = offerAnswer([1, 2]);
  delete broken.rgAssetProperties['1'];
  broken.rgDescriptions = undefined;
  check('an answer with a part missing gives the items that are whole', steam.tap.parse(broken).map((i) => i.listingId), ['730_2_2']);
  check('an empty inventory, a refusal and a page that is not JSON data give none',
    [{ success: true, rgInventory: [], rgDescriptions: [] }, { success: false, Error: 'x' }, { rgInventory: { 1: null } }, null, []].map((x) => steam.tap.parse(x)), [[], [], [], [], []]);
}

async function pageWorldChecks() {
  console.log('\n3. in the page\'s own world, beside Prototype.js');
  for (const [name, href] of [['a received offer', RECEIVED], ['a new offer', NEW_OFFER]]) {
    const partnerUrl = theirs(name === 'a new offer' ? 'new' : PRIVATE.offer);
    const send = `${ORIGIN}/tradeoffer/new/send`;
    const page = openTap(href, { [YOURS]: JSON.stringify(offerAnswer([1, 2])), [partnerUrl]: JSON.stringify(offerAnswer([3, 4])), [send]: JSON.stringify(offerAnswer([5])) });
    page.load(YOURS);
    page.load(partnerUrl);
    page.load(send);
    await settle();
    check(`${name}: both sides' items are read from the page's own requests`, page.items().map((i) => i.listingId), ['730_2_1', '730_2_2', '730_2_3', '730_2_4']);
    check('  with no request of ours beside them', page.requests, [`GET ${YOURS}`, `GET ${partnerUrl}`, `GET ${send}`]);
    check('  and no account, partner, offer, token or session in what is passed on', Object.values(PRIVATE).filter((x) => page.text().includes(x)), []);
  }
}

async function buttonChecks(steam) {
  console.log('\n4. the button on each item');
  for (const [name, href] of [['a received offer', RECEIVED], ['a new offer', NEW_OFFER]]) {
    const o = await openOffer(steam, { href });
    check(`${name}: a button on each CS2 item in view, on both sides of the offer and in the inventory`, o.withPill(), [1, 2, 3, 4, 5].map((n) => `item730_2_${n}`));
    check('  none on another game\'s item, one with no certificate, one Steam knows nothing of, or an empty slot',
      ['#item440_2_21', '#item730_2_8', '#anonymous_element_1', '#your_slot_1', '#their_slot_3'].map((s) => o.doc.querySelector(s).querySelector(PILL)), Array(5).fill(null));
    check('  Steam\'s own elements are as they were', o.now() === o.before, true);
    check('  no listener on any of them', steamElements(o.doc.body).filter((el) => Object.values(el.on ?? {}).some((l) => l.length)).map((el) => el.getAttribute('id')), []);
    check('  the accept, confirm, decline, send and ready controls hold nothing of ours', STEAM_CONTROLS.map((id) => o.doc.querySelector(`#${id}`).children.some(isOurs)), Array(6).fill(false));
    check('  no HQ and no Compare', [o.doc.querySelector('inspekt-lens-controls'), o.log.some((m) => m.type.startsWith('compare') || m.type === 'hq')], [null, false]);
  }

  const o = await openOffer(steam);
  const host = o.tile(3).querySelector(PILL);
  check('the button is the tile\'s last child, so Steam still finds its item first in the holder and in the slot',
    [o.tile(3).children.at(-1) === host, o.doc.querySelector('#their_slot_0 .slot_inner').children[0] === o.tile(3), o.tile(1).parentElement.children[0] === o.tile(1)], [true, true, true]);
  ok('  in the top corner on the side away from Steam\'s own hover menu', /position: absolute; top: 1px; inset-inline-end: 1px;/.test(host.getAttribute('style')));
  check('  short: the mark and 3D', o.link(3).className, 'compact short');
  check('  named for a screen reader', o.link(3).getAttribute('aria-label'), 'View this item in 3D on inspekt.gg, in a new tab');
  check('  not draggable itself, so it cannot be dropped on the page as a link', o.link(3).draggable, false);
  check('a press on it does not reach the tile, whose drag and double click it would start', ['mousedown', 'pointerdown', 'touchstart', 'click', 'dblclick'].map((t) => (host.on[t] ?? []).length), [1, 1, 1, 1, 1]);
  check('  a release does, so a drag of Steam\'s always ends', ['mouseup', 'pointerup', 'touchend'].map((t) => (host.on[t] ?? []).length), [0, 0, 0]);

  const css = read('extension', 'content', 'tile-corner.css');
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].replace(/\s+/g, ' ').trim(), m[2]]);
  check('tile-corner.css names our button alone, inside a tile', blocks.flatMap(([s]) => s.split(',')).every((s) => /^\.item(:hover)? > inspekt-lens-3d(:focus-within)?$/.test(s.trim())), true);
  check('  hidden with opacity, so Tab still reaches it, and shown under the pointer, on focus and where there is no hover',
    blocks.map(([s, body]) => [s, /opacity: ([01]) !important/.exec(body)?.[1], /pointer-events: (\w+) !important/.exec(body)?.[1]]),
    [['.item > inspekt-lens-3d', '0', 'none'], ['.item:hover > inspekt-lens-3d, .item > inspekt-lens-3d:focus-within', '1', 'auto'], ['.item > inspekt-lens-3d', '1', 'auto']]);
  ok('  the last of them under @media (hover: none)', /@media \(hover: none\) \{\s*\.item > inspekt-lens-3d/.test(css));
  check('  and never with display or visibility', /display|visibility/.test(css), false);
}

async function changeChecks(steam) {
  console.log('\n5. the page changes');
  const o = await openOffer(steam, { href: NEW_OFFER });
  const same = (what) => check(`  ${what}`, o.now() === o.before, true);
  const original = o.tile(1).querySelector(PILL);
  const home = o.tile(1).parentElement;
  const slot = o.doc.querySelector('#your_slot_1 .slot_inner');
  slot.append(o.tile(1));
  await o.scan();
  check('an item added to the offer takes its button along, one and the same', [slot.children[0].getAttribute('id'), o.tile(1).querySelector(PILL) === original, home.children.some(isOurs), slot.children.some(isOurs), o.withPill().length], ['item730_2_1', true, false, false, 5]);
  home.children.unshift(slot.children.pop());
  home.children[0].parentElement = home;
  await o.scan();
  check('an item taken out of the offer keeps it too', [o.tile(1).parentElement === home, o.tile(1).querySelector(PILL) === original, slot.children.length], [true, true, 0]);
  same('and Steam\'s elements are where Steam put them');

  o.tile(6).append(new harness.El('img', { src: 'https://community.fastly.steamstatic.com/economy/image/invented-icon-6/96fx96f' }, null));
  await o.scan();
  check('a tile of the next inventory page gets its button once Steam gives it its picture', o.withPill().includes('item730_2_6'), true);

  const unknown = o.doc.querySelector('#anonymous_element_1');
  const holder = unknown.parentElement;
  unknown.remove();
  await o.scan();
  holder.append(...harness.parseHtml('<div id="item730_2_7" class="item app730 context2"><a href="#730_2_7" class="inventory_item_link"></a><img src="https://community.fastly.steamstatic.com/economy/image/invented-icon-7/96fx96f"></div>').children);
  await o.scan();
  check('an item whose inventory has not come has no button', o.tile(7).querySelector(PILL), null);
  o.rt.items(steam.tap.parse(offerAnswer([7])));
  await o.rt.flush();
  await o.scan();
  check('  and has one when the inventory comes', o.withPill().includes('item730_2_7'), true);

  o.tile(3).remove();
  await o.scan();
  check('an item Steam takes off the page leaves nothing behind', [o.doc.querySelectorAll(PILL).length, o.withPill().includes('item730_2_3')], [6, false]);

  await o.rt.change({ viewIn3d: false });
  check('the 3D button switched off in the popup: every one is gone', o.doc.querySelectorAll(PILL).length, 0);
  await o.rt.change({ viewIn3d: true });
  check('  and back when it is switched on', o.doc.querySelectorAll(PILL).length, 6);

  const gone = await openOffer(steam, { assetids: [] });
  check('an offer that is no longer valid, whose inventories Steam does not serve: no button, no change', [gone.withPill(), gone.now() === gone.before], [[], true]);
  const flat = await openOffer(steam, { prepare: (doc) => { for (const el of doc.querySelectorAll('.itemHolder')) el.position = 'static'; } });
  check('a page whose tiles and holders are not positioned: no button, and no style of ours written to make them so', [flat.withPill(), flat.now() === flat.before], [[], true]);
  const loose = await openOffer(steam, { prepare: (doc) => { for (const el of doc.querySelectorAll('.itemHolder')) el.setAttribute('class', 'renamed'); } });
  check('a page whose holders have another name: no button, no change', [loose.withPill(), loose.now() === loose.before], [[], true]);
  const panel = await openOffer(steam, { extra: ITEM_PANEL });
  check('a selected item\'s panel, as the inventory page has, takes no controls here', panel.doc.querySelector('inspekt-lens-controls'), null);
}

async function renderChecks(steam) {
  console.log('\n6. Steam\'s picture stays');
  const o = await openOffer(steam, { settings: { renderGrid: true }, prepare: (doc) => { for (const img of doc.querySelectorAll('img')) img.rect = { width: 96, height: 96 }; } });
  for (const n of [1, 2, 3, 4, 5]) o.rt.seen(o.tile(n), true);
  await o.scan();
  o.rt.say({ type: 'image', listingIds: ['730_2_3'], dataUrl: 'data:image/webp;base64,AAAA', view: 'hero' });
  await o.rt.flush();
  check('with a key and Render grid pictures on, no render is asked for', o.log.concat(o.rt.sent).filter((m) => m.type === 'want'), []);
  check('  and every Steam picture is as it was, even when a render arrives', o.now() === o.before, true);
  check('  while the buttons are there', o.withPill().length, 5);
}

async function windowChecks(steam, P) {
  console.log('\n7. what leaves the page');
  for (const [name, href] of [['a received offer', RECEIVED], ['a new offer', NEW_OFFER]]) {
    const o = await openOffer(steam, { href });
    check(`${name}: opening the page asks our background which items it knows, and no more`, [...new Set(o.log.map((m) => m.type))], ['hello', 'resolve']);
    o.rt.say({ type: 'embed-ready', ready: true });
    await o.rt.flush();
    const click = o.link(5).fire('click', { button: 0 });
    await o.rt.flush();
    const asked = o.rt.take('embed');
    check('  a click opens the window for that item', [click.defaultPrevented, o.opened.length, asked.map((m) => m.item.listingId), o.opened[0].opts.site], [true, 1, ['730_2_5'], ORIGIN]);
    check('  a Ctrl click is the link\'s own, to the studio', [o.link(5).fire('click', { button: 0, ctrlKey: true }).defaultPrevented, o.opened.length, o.link(5).href, o.link(5).rel], [false, 1, 'https://inspekt.gg/?s=row_5', 'noopener noreferrer']);
    const item = asked[0].item;
    const { doc, win, ...opts } = o.opened[0].opts;
    const urls = [P.buildEmbedUrl(item, { id: 'row_5' }, { origin: ORIGIN, key: 'cs2xf_EXAMPLE' }), P.buildStudioUrl(item, { id: 'row_5' })];
    const leaving = JSON.stringify([o.log, asked, urls, Object.values(opts).filter((v) => typeof v === 'string')]);
    check('  no account, partner, offer, token or session in any message, in the window or in our addresses', Object.values(PRIVATE).filter((x) => leaving.includes(x)), []);
    check('  the addresses carry the item\'s look and nothing that names the item or the page',
      urls.map((x) => [...u(x).searchParams.keys()].filter((k) => !['s', 'wear', 'seed', 'st', 'charm', 'stattrak', 'name', 'view', 'ui', 'theme', 'light', 'origin', 'key'].includes(k))), [[], []]);
    check('  the page\'s site is the one part of its address in them', u(urls[0]).searchParams.get('origin'), ORIGIN);
    check('  Steam\'s elements are as they were', o.now() === o.before, true);
  }
}

async function main() {
  await import(fileUrl('extension', 'content', 'adapter-api.js'));
  await import(fileUrl('extension', 'content', 'swap.js'));
  await import(fileUrl('extension', 'sites', 'steam.js'));
  const X = await import(fileUrl('extension', 'lib', 'inspect.js'));
  const P = await import(fileUrl('extension', 'lib', 'params.js'));
  const L = globalThis.__inspektLens;
  const steam = L.adapters.find((a) => a.name === 'steam');
  tapChecks(steam);
  parseChecks(steam, L, X);
  await pageWorldChecks();
  await buttonChecks(steam);
  await changeChecks(steam);
  await renderChecks(steam);
  await windowChecks(steam, P);
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
