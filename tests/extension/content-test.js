#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');
const { FakeDocument, FakeWindow } = require('./fake-dom');

const REPO = path.resolve(__dirname, '..', '..');
const extModule = (file) => import(pathToFileURL(path.join(REPO, 'extension', file)).href);

class FakeEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.parentElement = null;
    this.children = [];
  }
  hasAttribute(n) { return this.attrs.has(n); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  append(...kids) { for (const k of kids) { k.parentElement = this; this.children.push(k); } }
  dump() { return [...this.attrs.entries()].sort(([a], [b]) => a.localeCompare(b)); }
}

const DATA = 'data:image/webp;base64,UklGRg==';

async function main() {
  await extModule('content/adapter-api.js');
  await extModule('content/swap.js');
  await extModule('content/theme.js');
  await extModule('content/modal.js');
  await extModule('sites/csfloat.js');
  await extModule('sites/tradeit.js');
  const L = globalThis.__inspektLens;

  console.log('\n1. normalizeItem');
  check('no listingId: null', [L.normalizeItem({ defIndex: 7 }), L.normalizeItem(null), L.normalizeItem('x')], [null, null, null]);
  const full = L.normalizeItem({
    listingId: 12345678901234,
    defIndex: '7',
    paintIndex: 282,
    paintSeed: 661.9,
    float: 0.2431,
    stattrak: true,
    souvenir: 'yes',
    stickers: [
      { slot: 0, id: 5, wear: 0.1, offsetX: '0.25', rotation: 'spin' },
      { slot: 0, id: 6, wear: 0 },
      { slot: 7, id: 6, wear: 0 },
      { slot: 1, id: 0, wear: 0 },
      { slot: 2, id: 9, wear: 2 },
      { slot: 3, id: 10 }, { slot: 4, id: 11, wear: 0.5 }, { slot: 1, id: 12, wear: 0.3 },
    ],
    charm: { id: 60, pattern: 250000, x: -10.4688, y: 'a', z: 2 },
    phase: 'p2',
    marketHashName: '  StatTrak™ AK-47 | Redline (Field-Tested) ',
    iconUrl: 'javascript:alert(1)',
    nameTag: 'ok tag',
  });
  check('a full item', full, {
    listingId: '12345678901234',
    defIndex: 7,
    paintIndex: 282,
    paintSeed: 661,
    float: 0.2431,
    stattrak: true,
    souvenir: false,
    stickers: [
      { slot: 0, id: 5, wear: 0.1, offsetX: 0.25 },
      { slot: 0, id: 6, wear: 0 },
      { slot: 7, id: 6, wear: 0 },
      { slot: 2, id: 9, wear: 0 },
      { slot: 3, id: 10, wear: 0 },
      { slot: 4, id: 11, wear: 0.5 },
      { slot: 1, id: 12, wear: 0.3 },
    ],
    charm: { id: 60, pattern: 100000, x: -10.4688, z: 2 },
    phase: 'Phase 2',
    marketHashName: 'StatTrak™ AK-47 | Redline (Field-Tested)',
    iconUrl: '',
    nameTag: 'ok tag',
    inspectLink: '',
    inspectAlt: '',
    killCount: null,
    stack: null,
    price: null,
    currency: null,
    fade: null,
    blue: null,
  });
  check('out of bounds becomes null', L.normalizeItem({ listingId: 'a', float: 1.2, paintSeed: 1001, defIndex: 0, paintIndex: -1, charm: { id: 0 }, price: -1, fade: 100.5 }),
    { listingId: 'a', defIndex: null, paintIndex: null, paintSeed: null, float: null, stattrak: false, souvenir: false, stickers: [], charm: null, phase: null, marketHashName: '', iconUrl: '', nameTag: null, inspectLink: '', inspectAlt: '', killCount: null, stack: null, price: null, currency: null, fade: null, blue: null });
  check('paint index 0 (no finish) is kept as 0', L.normalizeItem({ listingId: 'a', paintIndex: 0 }).paintIndex, 0);
  check('phases', ['Phase 1', 'phase4', 'P3', 'ruby', 'SAPPHIRE', 'black_pearl', 'Black Pearl', 'Emerald', 'Phase 5', 'gold'].map(L.normalizePhase),
    ['Phase 1', 'Phase 4', 'Phase 3', 'Ruby', 'Sapphire', 'Black Pearl', 'Black Pearl', 'Emerald', null, null]);
  check('a name tag with a control character, or past 20, is null',
    [L.normalizeItem({ listingId: 'a', nameTag: 'a\nb' }).nameTag, L.normalizeItem({ listingId: 'a', nameTag: 'x'.repeat(21) }).nameTag], [null, null]);
  check('an unmasked inspect link is kept as its asset key, without the owner; hex links and junk are not',
    ['steam://rungame/730/76561202255233023/+csgo_econ_action_preview%20S76561198000000000A298D511', 'steam://run/730//+csgo_econ_action_preview%20M5A7D9', 'A298D511',
      'steam://rungame/730/76561202255233023/+csgo_econ_action_preview%200010A9D19DD064', 'S1A2', '', null].map((v) => L.inspectAltKey(v)),
    ['A298D511', 'A7D9', 'A298D511', '', '', '', '']);
  check('  and normalizeItem carries it as inspectAlt', L.normalizeItem({ listingId: 'a', inspectAlt: 'steam://rungame/730/1/+csgo_econ_action_preview%20S7A5D6' }).inspectAlt, 'A5D6');
  check('an https icon is kept', L.normalizeItem({ listingId: 'a', iconUrl: 'https://cdn.example/x.png' }).iconUrl, 'https://cdn.example/x.png');

  console.log('\n2. the channel');
  const win = { location: { origin: 'https://csfloat.com' } };
  const msg = (data, over = {}) => ({ source: win, origin: 'https://csfloat.com', data, ...over });
  const good = { channel: L.CHANNEL, kind: 'items', items: [{ listingId: 'a', defIndex: 7, paintIndex: 282 }, { nope: 1 }] };
  check('ours: items normalized, junk dropped', L.readChannelMessage(msg(good), win)?.map((i) => i.listingId), ['a']);
  check('another window', L.readChannelMessage(msg(good, { source: {} }), win), null);
  check('another origin', L.readChannelMessage(msg(good, { origin: 'https://evil.example' }), win), null);
  check('another channel', L.readChannelMessage(msg({ ...good, channel: 'other' }), win), null);
  check('a hello is not items', L.readChannelMessage(msg({ channel: L.CHANNEL, kind: 'hello' }), win), null);
  check('items not a list', L.readChannelMessage(msg({ channel: L.CHANNEL, kind: 'items', items: 'x' }), win), null);
  const many = { channel: L.CHANNEL, kind: 'items', items: Array.from({ length: 900 }, (_, i) => ({ listingId: `l${i}` })) };
  check('at most 500 items per message', L.readChannelMessage(msg(many), win).length, 500);

  console.log('\n3. adapters');
  const base = { name: 'x', hosts: ['x.test'], pages() {}, findCards() {}, detailMount() {}, tap: { match() {}, parse() {} } };
  for (const [what, bad] of [['no name', { ...base, name: '' }], ['no hosts', { ...base, hosts: [] }], ['no findCards', { ...base, findCards: null }],
    ['no detailMount', { ...base, detailMount: undefined }], ['no tap.parse', { ...base, tap: { match() {} } }]]) {
    let threw = false;
    try { L.defineAdapter(bad); } catch { threw = true; }
    ok(`an adapter with ${what} is refused`, threw);
  }
  check('hosts', ['csfloat.com', 'www.csfloat.com', 'tradeit.gg', 'www.tradeit.gg', 'inspekt.gg'].map((h) => L.adapterFor({ hostname: h })?.name ?? null),
    ['csfloat', 'csfloat', 'tradeit', 'tradeit', null]);

  console.log('\n4. the picture swap');
  const S = L.swap;
  {
    const img = new FakeEl('img', { src: 'https://site/x.png', srcset: 'https://site/x.png 1x, https://site/x2.png 2x', sizes: '200px', style: 'width: 100%', alt: 'AK', loading: 'lazy' });
    const before = img.dump();
    const st = S.apply(img, DATA, null);
    check('an <img>: src is ours, srcset and sizes gone', [img.getAttribute('src'), img.hasAttribute('srcset'), img.hasAttribute('sizes')], [DATA, false, false]);
    check('  object-fit: contain added after the site\'s own style', img.getAttribute('style'), 'width: 100%; object-fit: contain;');
    ok('  intact', S.intact(st));
    S.restore(st);
    check('  restored attribute for attribute', img.dump(), before);
  }
  {
    const img = new FakeEl('img', { src: 'https://site/y.png' });
    const before = img.dump();
    const st = S.apply(img, DATA, null);
    check('an <img> with no style gets one', img.getAttribute('style'), 'object-fit: contain;');
    S.restore(st);
    check('  and loses it again: absent, not empty', img.dump(), before);
  }
  {
    const picture = new FakeEl('picture');
    const source = new FakeEl('source', { srcset: 'https://site/z.avif', type: 'image/avif' });
    const img = new FakeEl('img', { src: 'https://site/z.png' });
    picture.append(source, img);
    const before = [source.dump(), img.dump()];
    const st = S.apply(img, DATA, null);
    check('a <picture>: the <source> srcset is lifted so ours shows', source.hasAttribute('srcset'), false);
    S.restore(st);
    check('  and put back', [source.dump(), img.dump()], before);
  }
  {
    const div = new FakeEl('div', { class: 'thumb', style: 'background-image: url(https://site/b.png); height: 120px' });
    const before = div.dump();
    const st = S.apply(div, DATA, null);
    ok('a background picture: ours is the background', div.getAttribute('style').includes(`background-image: url("${DATA}")`));
    S.restore(st);
    check('  restored exactly', div.dump(), before);
  }
  {
    const img = new FakeEl('img', { src: 'https://site/fit.png', style: 'width: 100%' });
    const before = img.dump();
    const st = S.apply(img, DATA, null, { fit: 0.95 });
    check('pictureFit 0.95: the render is drawn at 95% about its centre (inset -2.632% on every side)',
      img.getAttribute('style'), 'width: 100%; object-fit: contain; object-view-box: inset(-2.632%);');
    S.restore(st);
    check('  and the restore takes it away again', img.dump(), before);
    const one = new FakeEl('img', { src: 'https://site/one.png' });
    S.apply(one, DATA, null, { fit: 1 });
    const none = new FakeEl('img', { src: 'https://site/none.png' });
    S.apply(none, DATA, null, {});
    check('a fit of 1, or none, adds no object-view-box', [one.getAttribute('style'), none.getAttribute('style')],
      ['object-fit: contain;', 'object-fit: contain;']);
  }
  {
    const img = new FakeEl('img', { src: 'https://site/old.png' });
    let st = S.apply(img, DATA, null);
    img.setAttribute('src', 'https://site/new.png');
    check('the site wrote its src back: not intact', S.intact(st), false);
    ok('  adopted', S.adopt(st));
    st = S.apply(img, DATA, st);
    check('  ours again', img.getAttribute('src'), DATA);
    S.restore(st);
    check('  and a restore gives the site\'s newest src', img.dump(), [['src', 'https://site/new.png']]);
    const st2 = S.apply(img, DATA, null);
    let kept = true;
    for (let i = 0; i <= S.MAX_FIGHTS; i++) {
      img.setAttribute('src', `https://site/v${i}.png`);
      kept = S.adopt(st2);
      S.apply(img, DATA, st2);
    }
    check(`a site that writes it back ${S.MAX_FIGHTS + 1} times is given up on`, kept, false);
  }

  themeChecks(L);
  windowChecks(L);
  await connectChecks();
  await freeWindowChecks(L);
  await freePillChecks();
  await steamFrameChecks(L);
}

const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

function themeChecks(L) {
  console.log('\n6. the theme');
  const T = L.theme;
  check('the accent and the page base', [T.TOKENS.accent, T.TOKENS['bg-0']], ['#ff6b2c', '#0a0b0e']);
  ok('  the shadow root starts from all: initial and declares them on the host',
    /^:host \{\s*all: initial;/.test(T.TOKENS_CSS) && T.TOKENS_CSS.includes('--il-accent: #ff6b2c;'));
  ok('the compare view keeps a hidden control hidden over its own display rule',
    read('extension', 'content', 'compare-view.js').includes('[hidden] { display: none !important; }'));
  ok('the compare view uses no colour of the old look', !/#7aa7ff|#9db9ff|#0f1115/i.test(read('extension', 'content', 'compare-view.js') + read('extension', 'content', 'compare.js')));

  const doc = new FakeDocument();
  const mark = T.mark(doc, 'mark');
  const markPaths = mark.children.map((p) => p.getAttribute('d'));
  const popupPaths = [...read('extension', 'popup.html').matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
  check('the mark in the page is the popup\'s own, path for path',
    [mark.getAttribute('viewBox'), markPaths.length > 0, popupPaths.slice(0, markPaths.length)], ['0 0 32 32', true, markPaths]);
  check('  hidden from assistive technology', [mark.getAttribute('aria-hidden'), mark.getAttribute('focusable')], ['true', 'false']);
}

const EMBED = 'https://inspekt.gg/embed?s=ak47_cu_ak47_cobra_gen&wear=0.243123&seed=661&view=hero&ui=minimal&theme=dark&light=inspect&origin=https%3A%2F%2Fcsfloat.com&key=cs2pk_EXAMPLE';
const STUDIO = 'https://inspekt.gg/?s=ak47_cu_ak47_cobra_gen&wear=0.243123&seed=661';

function page(options) {
  const doc = new FakeDocument(options);
  const win = new FakeWindow(doc);
  doc.documentElement._clientWidth = 1425;
  doc.body.setAttribute('style', 'margin: 0');
  const opener = doc.createElement('a');
  const other = doc.createElement('button');
  doc.body.append(opener, other);
  const pageSaw = [];
  doc.addEventListener('click', (e) => pageSaw.push(['click', e.target]));
  doc.addEventListener('keydown', (e) => pageSaw.push(['keydown', e.key]));
  return { doc, win, opener, other, pageSaw };
}

function openWindow(L, p, extra = {}) {
  let closedTimes = 0;
  const m = L.modal.open({
    doc: p.doc, win: p.win, title: 'AK-47 | Redline',
    facts: [{ text: 'Field-Tested', kind: 'tag' }, { text: '0.243123', kind: 'num' }, { text: 'Pattern 661', kind: 'tag' }],
    studioUrl: STUDIO, site: 'https://csfloat.com', returnFocus: p.opener,
    onClose: () => { closedTimes++; },
    ...extra,
  });
  const root = m.host.shadow;
  const parts = {
    root,
    dialog: root.findTag('dialog')[0],
    backdrop: root.find('backdrop'),
    panel: root.find('panel'),
    close: root.find('close'),
    open: root.find('open'),
    veil: root.find('veil'),
    error: root.find('error'),
    sentinels: root.findAll('sentinel'),
    frame: () => root.findTag('iframe')[0] ?? null,
    closedTimes: () => closedTimes,
  };
  return { m, ...parts };
}

function windowChecks(L) {
  console.log('\n7. the window');
  {
    const p = page();
    const htmlBefore = p.doc.documentElement.getAttribute('style');
    const bodyBefore = p.doc.body.getAttribute('style');
    const w = openWindow(L, p);
    check('hung off <html>, not <body>', [w.m.host.parentNode === p.doc.documentElement, p.doc.body.children.includes(w.m.host)], [true, false]);
    check('  a closed shadow root', w.root.mode, 'closed');
    ok('  fixed over everything, with all: initial on the host',
      /all: initial; position: fixed; inset: 0; z-index: 2147483647/.test(w.m.host.getAttribute('style')));
    ok('  its style starts with the theme', w.root.findTag('style')[0].textContent.startsWith(L.theme.TOKENS_CSS));
    check('a <dialog> opened modal, in the top layer, named by its title',
      [w.dialog.className, w.dialog.open, p.doc.topLayer.length, w.m.state().modal, w.dialog.getAttribute('aria-labelledby'), w.root.find('title').textContent],
      ['window', true, 1, true, 'il-title', 'AK-47 | Redline']);
    check('  where showModal puts focus: the close button', w.close.hasAttribute('autofocus'), true);
    check('  the facts, figures in the monospace face',
      w.root.findAll('fact').map((f) => [f.textContent, f.className]),
      [['Field-Tested', 'fact'], ['0.243123', 'fact num'], ['Pattern 661', 'fact']]);
    check('  "Open in inspekt.gg" is the studio link, in a new tab',
      [w.open.getAttribute('href'), w.open.getAttribute('target'), w.open.getAttribute('rel'), w.open.textContent],
      [STUDIO, '_blank', 'noopener noreferrer', 'Open in inspekt.gg']);
    check('focus is on the close button', [p.doc._focused === w.close, p.doc.activeElement === w.m.host], [true, true]);
    check('the loading veil shows until the frame says it is ready', [w.veil.hidden, w.veil.className], [false, 'veil']);

    check('the page stops scrolling, the scrollbar\'s 15 px given back as padding',
      [p.doc.documentElement.getAttribute('style'), p.doc.body.getAttribute('style')],
      ['overflow-x: hidden !important; overflow-y: hidden !important;',
        'margin: 0; overflow-x: hidden !important; overflow-y: hidden !important; padding-right: 15px !important;']);

    check('setSrc with another site\'s URL: no frame, an error', [w.m.setSrc('https://evil.example/embed?s=x'), w.frame(), w.m.state().error?.code], [false, null, 'bad_url']);
    w.m.close();
    check('closing gives <html> and <body> their style attributes back exactly',
      [p.doc.documentElement.getAttribute('style'), p.doc.body.getAttribute('style')], [htmlBefore, bodyBefore]);
    check('  and takes the dialog out of the top layer', [w.dialog.open, p.doc.topLayer.length], [false, 0]);
  }
  {
    const p = page({ dialogs: false });
    const w = openWindow(L, p);
    check('a browser without showModal: the dialog opens in place, fixed over the page',
      [w.dialog.hasAttribute('open'), w.m.state().modal, p.doc._focused === w.close], [true, false, true]);
    w.m.close();
  }
  {
    const p = page();
    const w = openWindow(L, p);
    const cancel = p.doc.dispatch(w.dialog, 'cancel', {}, false);
    check("the browser's own close request (cancel) closes it, once", [cancel.defaultPrevented, w.m.state().open, w.closedTimes()], [true, false, 1]);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    w.dialog.close();
    check('a dialog taken out of the top layer by anything else closes the window', [w.m.state().open, w.m.host.isConnected], [false, false]);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    ok('setSrc takes an inspekt.gg/embed URL', w.m.setSrc(EMBED));
    const f = w.frame();
    check('  the frame carries it, and names the page\'s origin whatever the page\'s own policy',
      [f.getAttribute('src'), f.getAttribute('referrerpolicy'), f.getAttribute('allow'), f.getAttribute('title')],
      [EMBED, 'strict-origin', 'autoplay; fullscreen', 'AK-47 | Redline in 3D']);
    check('  a second setSrc is ignored', [w.m.setSrc(EMBED), w.root.findTag('iframe').length], [false, 1]);
    p.doc.body.style.setProperty('color', 'red');
    w.m.close();
    check('a style the site changed meanwhile survives the close, and ours goes',
      p.doc.body.getAttribute('style'), 'margin: 0; color: red;');
  }

  console.log('\n8. closing, and focus');
  {
    const p = page();
    const w = openWindow(L, p);
    const ev = p.doc.dispatch(w.close, 'keydown', { key: 'Escape' });
    check('Escape closes it', [w.m.state().open, w.m.host.isConnected, w.closedTimes()], [false, false, 1]);
    check('  and the page\'s own Escape handler never saw it', [ev.defaultPrevented, p.pageSaw], [true, []]);
    check('  focus returns to the link that opened it', p.doc._focused === p.opener, true);
    check('  every listener it added is gone', [p.win.listeners.length, p.doc.listeners.filter((l) => l.capture).length], [0, 0]);
    w.m.close();
    check('  a second close does nothing', w.closedTimes(), 1);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    p.doc.dispatch(p.doc.body, 'keydown', { key: 'Escape' });
    check('Escape with focus left on the page\'s <body> closes it too', w.m.state().open, false);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    p.doc.dispatch(w.close, 'keydown', { key: 'Enter' });
    p.doc.dispatch(w.close, 'keydown', { key: 'a' });
    check('other keys leave it open, and stop at the window', [w.m.state().open, p.pageSaw], [true, []]);
    w.m.setSrc(EMBED);
    const frameWin = w.frame().contentWindow;
    p.win.message({ channel: L.modal.KEYS_CHANNEL, type: 'escape' }, { origin: 'https://csfloat.com', source: frameWin });
    check('  an escape message from another origin is ignored', w.m.state().open, true);
    p.win.message({ channel: L.modal.KEYS_CHANNEL, type: 'escape' }, { origin: 'https://inspekt.gg', source: {} });
    check('  and one from another window', w.m.state().open, true);
    p.win.message({ channel: L.modal.KEYS_CHANNEL, type: 'escape' }, { origin: 'https://inspekt.gg', source: frameWin });
    check('Escape inside the frame (content/embed-frame.js\'s message) closes it', w.m.state().open, false);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    p.doc.dispatch(w.panel, 'pointerdown');
    p.doc.dispatch(w.root.find('title'), 'click');
    check('a click inside the panel leaves it open, and the page never sees it', [w.m.state().open, p.pageSaw], [true, []]);
    p.doc.dispatch(w.panel, 'pointerdown');
    p.doc.dispatch(w.backdrop, 'click');
    check('  a press in the panel let go on the backdrop leaves it open', w.m.state().open, true);
    w.backdrop.click();
    check('a click on the backdrop closes it', w.m.state().open, false);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    w.close.click();
    check('the close button closes it', [w.m.state().open, w.closedTimes()], [false, 1]);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    w.m.setSrc(EMBED);
    const [start, end] = w.sentinels;
    check('two sentinels, focusable, around the panel',
      [w.sentinels.length, start.getAttribute('tabindex'), end.getAttribute('tabindex'), w.backdrop.children.indexOf(w.panel)], [2, '0', '0', 1]);
    end.focus();
    check('Tab past the last control (out of the frame) wraps to the first, the studio link', p.doc._focused === w.open, true);
    start.focus();
    check('Shift+Tab before the first wraps to the last, the frame', p.doc._focused === w.frame(), true);
    p.other.focus();
    check('focus that lands on the page outside comes back to the window', p.doc._focused === w.open, true);
    w.m.close();
    p.other.focus();
    check('  and after closing, the page has its focus to itself', p.doc._focused === p.other, true);
  }

  console.log('\n9. the frame\'s messages');
  {
    const p = page();
    const w = openWindow(L, p);
    w.m.setSrc(EMBED);
    const frameWin = w.frame().contentWindow;
    p.win.message({ channel: 'cs2embed', type: 'ready' }, { origin: 'https://evil.example', source: frameWin });
    check('ready from another origin: still loading', w.m.state().loaded, false);
    p.win.message({ channel: 'cs2embed', type: 'ready' }, { origin: 'https://inspekt.gg', source: frameWin });
    check('ready from the frame lifts the veil', [w.m.state().loaded, w.veil.className], [true, 'veil gone']);
    p.win.message({ channel: 'cs2embed', type: 'error', code: 'origin_not_allowed', message: 'https://csfloat.com is not a registered origin for this key.' },
      { origin: 'https://inspekt.gg', source: frameWin });
    check('error: the reason in the window\'s own words, naming the site, and the code',
      [w.m.state().error?.code, w.error.hidden, w.error.find('code').textContent, w.error.findTag('p')[0].textContent],
      ['origin_not_allowed', false, 'origin_not_allowed',
        'The 3D viewer does not open on https://csfloat.com. Open the item on inspekt.gg instead.']);
    check('  the frame is dropped, and the error offers the studio link and Close',
      [w.frame(), w.error.find('open').getAttribute('href'), w.error.find('ghost').textContent], [null, STUDIO, 'Close']);
    w.sentinels[0].focus();
    check('  Shift+Tab wraps to its Close button', p.doc._focused === w.error.find('ghost'), true);
    w.error.find('ghost').click();
    check('  which closes the window', w.m.state().open, false);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    w.m.setError({ code: 'no_key' });
    check('no key: the window says where to paste one', w.error.findTag('p')[0].textContent,
      'The 3D window needs your secret key (cs2sk_). Copy it from your dashboard at inspekt.gg (the Extension key tab on Lens, Keys & origins on other plans) into the Inspekt Lens popup.');
    check('a plan without the viewer (not_in_plan) points at the studio', L.modal.errorText({ code: 'not_in_plan' }),
      "This key's plan does not include the 3D viewer. Open the item on inspekt.gg instead.");
    check('plan_required says the plan or trial is gone and where to subscribe', L.modal.errorText({ status: 402, code: 'plan_required' }),
      'This key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan.');
    check('a code with no sentence of ours shows the server\'s',L.modal.errorText({ code: 'something_new', message: 'Said by the server.' }), 'Said by the server.');
    check('  and with neither, a plain one', L.modal.errorText({}), 'The 3D view could not be shown.');
    w.m.close();
  }
}

const CONNECT = read('extension', 'content', 'connect.js');
const ORIGIN = 'https://inspekt.gg';
const CHANNEL = 'inspekt-lens/connect';
const KEY = 'cs2sk_' + '0123456789abcdef'.repeat(3);

function connectRig({ origin = ORIGIN, top = true, activationApi = true, answer = null } = {}) {
  const rig = { listeners: [], posted: [], sent: [], now: 1e9, active: true, holds: null };
  const win = {
    location: { origin },
    addEventListener: (type, f) => { if (type === 'message') rig.listeners.push(f); },
    postMessage: (data, target) => rig.posted.push({ data: JSON.parse(JSON.stringify(data)), target }),
  };
  win.top = top ? win : {};
  let n = 0;
  vm.runInNewContext(CONNECT, {
    window: win,
    location: win.location,
    navigator: activationApi ? { userActivation: { get isActive() { return rig.active; } } } : {},
    crypto: { randomUUID: () => `nonce-${++n}` },
    Date: { now: () => rig.now },
    chrome: {
      runtime: {
        getManifest: () => ({ version: '1.0.4' }),
        sendMessage: async (m) => {
          rig.sent.push(JSON.parse(JSON.stringify(m)));
          return m.type === 'connect-state' ? { holds: rig.holds } : (answer ?? { ok: true, holds: m.key.slice(0, 14) });
        },
      },
    },
  });
  rig.page = async (data, { source = win, from = 'page', channel = CHANNEL, eventOrigin = ORIGIN } = {}) => {
    for (const f of rig.listeners) f({ data: { channel, from, ...data }, source, origin: eventOrigin });
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  rig.of = (type) => rig.posted.filter((p) => p.data.type === type).map((p) => p.data);
  rig.connects = () => rig.sent.filter((m) => m.type === 'connect');
  rig.lastNonce = () => rig.of('ready').at(-1)?.nonce;
  return rig;
}

async function connectChecks() {
  console.log('\n10. the dashboard\'s connect script (1.0.4)');
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  {
    const off = connectRig({ origin: 'https://evil.example' });
    const sub = connectRig({ top: false });
    await flush();
    check('on another origin, or in a subframe, it adds no listener and posts and sends nothing',
      [off.listeners.length, off.posted.length, off.sent.length, sub.listeners.length, sub.posted.length, sub.sent.length], [0, 0, 0, 0, 0, 0]);
  }
  {
    const r = connectRig();
    await flush();
    check('on load it asks the background what it holds and posts present once, to https://inspekt.gg',
      [r.sent, r.posted], [[{ type: 'connect-state' }], [{ data: { channel: CHANNEL, from: 'lens', type: 'present', version: '1.0.4', holds: null }, target: ORIGIN }]]);
    r.holds = KEY.slice(0, 14);
    await r.page({ type: 'ping' });
    check('  a ping is answered with present and the first 14 characters of the stored key', r.of('present').at(-1), { channel: CHANNEL, from: 'lens', type: 'present', version: '1.0.4', holds: 'cs2sk_01234567' });
    await r.page({ type: 'begin' }, { source: {} });
    await r.page({ type: 'begin' }, { eventOrigin: 'https://evil.example' });
    await r.page({ type: 'begin' }, { channel: 'other' });
    await r.page({ type: 'begin' }, { from: 'lens' });
    await r.page({ type: 'ping' }, { source: {} });
    check('a begin or ping from another window, another origin, another channel or not from the page is dropped',
      [r.of('ready').length, r.of('present').length], [0, 2]);
    r.active = false;
    await r.page({ type: 'begin' });
    check('a begin without the user\'s activation gets no ready', r.of('ready').length, 0);
    r.active = true;
    await r.page({ type: 'begin' });
    check('a begin inside a click gets ready with a nonce', r.of('ready'), [{ channel: CHANNEL, from: 'lens', type: 'ready', nonce: 'nonce-1' }]);
    await r.page({ type: 'key', key: KEY });
    await r.page({ type: 'key', nonce: 'nonce-0', key: KEY });
    await r.page({ type: 'key', nonce: 'nonce-1', key: KEY }, { eventOrigin: 'https://evil.example' });
    check('a key with no nonce, the wrong nonce, or from another origin sends nothing to the background', r.connects().length, 0);
    check('  and the first two are answered done, not ok', r.of('done'), [{ channel: CHANNEL, from: 'lens', type: 'done', ok: false, reason: 'nonce' }, { channel: CHANNEL, from: 'lens', type: 'done', ok: false, reason: 'nonce' }]);
    await r.page({ type: 'key', nonce: 'nonce-1', key: 'cs2sk_' + '0'.repeat(47) + 'g' });
    await r.page({ type: 'key', nonce: 'nonce-1', key: KEY });
    check('a key not in the server\'s shape sends nothing, and its nonce is spent', [r.connects().length, r.of('done').slice(-2).map((d) => d.reason)], [0, ['bad_key', 'nonce']]);
    await r.page({ type: 'begin' });
    await r.page({ type: 'key', nonce: r.lastNonce(), key: KEY });
    check('the right nonce and a key of the right shape send connect exactly once', r.connects(), [{ type: 'connect', key: KEY }]);
    check('  and the page is told done, ok, with what Lens holds now', r.of('done').at(-1), { channel: CHANNEL, from: 'lens', type: 'done', ok: true, holds: 'cs2sk_01234567' });
    await r.page({ type: 'key', nonce: r.lastNonce(), key: KEY });
    check('the same nonce again sends nothing', r.connects().length, 1);
    await r.page({ type: 'begin' });
    r.now += 60 * 1000 + 1;
    await r.page({ type: 'key', nonce: r.lastNonce(), key: KEY });
    check('a nonce older than 60 seconds sends nothing', r.connects().length, 1);
    check('every post went to https://inspekt.gg', r.posted.every((p) => p.target === ORIGIN), true);
    check('  and no post carries a key', /cs2sk_[0-9a-f]{9,}/.test(JSON.stringify(r.posted)), false);
  }
  {
    const r = connectRig({ answer: { ok: false, reason: 'bad_key' } });
    await r.page({ type: 'begin' });
    await r.page({ type: 'key', nonce: r.lastNonce(), key: KEY });
    check('a background that refuses the key: done, not ok, with its reason', r.of('done'), [{ channel: CHANNEL, from: 'lens', type: 'done', ok: false, reason: 'bad_key' }]);
  }
  {
    const r = connectRig({ activationApi: false });
    await r.page({ type: 'begin' });
    check('a browser without navigator.userActivation: a begin gets ready', r.of('ready').length, 1);
  }
}

const FREE_EMBED = 'https://inspekt.gg/embed?s=ak47_cu_ak47_cobra_gen&wear=0.243123&seed=661&view=hero&ui=minimal&theme=dark&light=inspect&origin=https%3A%2F%2Fcsfloat.com&key=cs2xf_EXAMPLEEXAMPLE';
const later = () => new Promise((r) => setImmediate(r));

async function freeWindowChecks(L) {
  console.log('\n11. the window and a free pass');
  const hook = () => {
    const asked = [];
    let reply = null;
    return { asked, retry: (how) => { asked.push(how); return new Promise((r) => { reply = r; }); }, answer: async (a) => { reply(a); await later(); } };
  };
  const says = (p, w, code, message = '') => p.win.message({ channel: 'cs2embed', type: 'error', code, message }, { origin: 'https://inspekt.gg', source: w.frame().contentWindow });
  const tab = (w) => w.error.findTag('p')[0].textContent;
  {
    const p = page();
    const w = openWindow(L, p);
    w.m.setSrc(EMBED);
    check('a frame set with no second argument carries a key\'s own token: not free', w.m.state().free, false);
    w.m.close();
    const q = page();
    const x = openWindow(L, q);
    x.m.setSrc(FREE_EMBED, true);
    check('setSrc(url, true) marks the frame as a free pass, and the frame carries that URL',
      [x.m.state().free, x.frame().getAttribute('src'), x.frame().getAttribute('referrerpolicy')], [true, FREE_EMBED, 'strict-origin']);
    x.m.close();
  }
  for (const code of ['key_unknown', 'plan_required', 'not_in_plan', 'quota_exceeded']) {
    const p = page();
    const h = hook();
    const w = openWindow(L, p, { retry: h.retry });
    w.m.setSrc(EMBED);
    p.win.message({ channel: 'cs2embed', type: 'loaded' }, { origin: 'https://inspekt.gg', source: w.frame().contentWindow });
    says(p, w, code);
    check(`${code} from a key's frame: a free pass is asked for, the frame goes and the veil comes back`,
      [h.asked, w.frame(), w.veil.className, w.error.hidden, w.m.state().error], [[{ mode: 'free' }], null, 'veil', true, null]);
    await h.answer({ url: FREE_EMBED, free: true });
    check('  the pass\'s URL makes the window\'s next frame, free, and nothing is shown as an error',
      [w.frame()?.getAttribute('src'), w.m.state().free, w.error.hidden, w.root.findTag('iframe').length], [FREE_EMBED, true, true, 1]);
    says(p, w, 'ip_daily_limit');
    check('  a refusal from the free frame shows the key\'s reason, and asks for nothing more', [h.asked.length, w.m.state().error?.code], [1, code]);
    w.m.close();
  }
  {
    const p = page();
    const h = hook();
    const w = openWindow(L, p, { retry: h.retry });
    w.m.setSrc(EMBED);
    says(p, w, 'quota_exceeded');
    await h.answer({ error: { code: 'free_unavailable', status: 403 } });
    check('the pass refused after a key\'s refusal: the window shows the key\'s reason, as before the free tier',
      [w.m.state().error?.code, tab(w)], ['quota_exceeded', 'This key has used its views for this billing period. They come back when the period resets.']);
    check('  and offers the studio link', [w.error.hidden, w.error.find('open').getAttribute('href')], [false, STUDIO]);
    w.m.close();
  }
  {
    const p = page();
    const h = hook();
    const w = openWindow(L, p, { retry: h.retry });
    w.m.setSrc(EMBED);
    says(p, w, 'token_expired');
    check('token_expired from a key\'s frame: one fresh token of the same kind is asked for', h.asked, [{ mode: 'window', fresh: true }]);
    await h.answer({ url: EMBED, free: false });
    says(p, w, 'token_invalid');
    check('  the second refusal of a token is shown, with its sentence and its code',
      [h.asked.length, w.m.state().error?.code, tab(w)], [1, 'token_invalid', 'The token for this view was not accepted. Close this window and open it again for a fresh one.']);
    w.m.close();
    const q = page();
    const g = hook();
    const x = openWindow(L, q, { retry: g.retry });
    x.m.setSrc(FREE_EMBED, true);
    says(q, x, 'token_invalid');
    check('  from a free frame the fresh one is a free pass', g.asked, [{ mode: 'free', fresh: true }]);
    await g.answer({ url: FREE_EMBED, free: true });
    check('  and it is shown free', [x.m.state().free, x.frame()?.getAttribute('src')], [true, FREE_EMBED]);
    x.m.close();
  }
  {
    const p = page();
    const h = hook();
    const w = openWindow(L, p, { retry: h.retry });
    w.m.setSrc(EMBED);
    says(p, w, 'token_expired');
    await h.answer({ error: { code: 'network' } });
    check('a fresh token that cannot be minted says why it could not', [w.m.state().error?.code, tab(w)], ['network', 'inspekt.gg could not be reached.']);
    w.m.close();
  }
  for (const code of ['origin_not_allowed', 'key_disabled', 'tenant_suspended', 'rate_limited', 'extension_only', 'something_new']) {
    const p = page();
    const h = hook();
    const w = openWindow(L, p, { retry: h.retry });
    w.m.setSrc(EMBED);
    says(p, w, code);
    check(`${code} is shown at once and asks for nothing`, [h.asked.length, w.m.state().error?.code, w.frame()], [0, code, null]);
    w.m.close();
  }
  {
    const p = page();
    const h = hook();
    const w = openWindow(L, p, { retry: h.retry });
    w.m.setSrc(EMBED);
    says(p, w, 'key_unknown');
    w.m.close();
    await h.answer({ url: FREE_EMBED, free: true });
    check('closed while the pass is on its way: the late answer opens nothing and shows nothing',
      [w.m.state().open, w.m.state().src, w.m.state().error], [false, null, null]);
  }
  {
    const p = page();
    const w = openWindow(L, p);
    w.m.setSrc(EMBED);
    says(p, w, 'key_unknown');
    check('a window opened with no retry hook (the compare view\'s) shows the key\'s refusal at once',
      [w.m.state().error?.code, w.frame()], ['key_unknown', null]);
    w.m.close();
  }
  {
    const p = page();
    const w = openWindow(L, p);
    w.m.setError({ code: 'free_unavailable' });
    check('free_unavailable: one sentence, and the studio link', [tab(w), w.error.find('open').getAttribute('href')],
      ['The free 3D view is switched off for now. Open the item on inspekt.gg instead.', STUDIO]);
    w.m.close();
    const q = page();
    const x = openWindow(L, q);
    x.m.setError({ code: 'rate_limited', status: 429, retryAfter: 7 });
    check('a rate-limited mint with Retry-After says the wait', tab(x), 'Too many 3D views were asked for. Try again in 7 s.');
    check('  and without it keeps the sentence it had', L.modal.errorText({ code: 'rate_limited' }), 'Too many tokens were asked for in the last minute. Try again in a minute.');
    x.m.close();
  }
  const modalSrc = read('extension', 'content', 'modal.js');
  const bgSrc = read('extension', 'background.js');
  const bgList = /const KEY_REFUSED = new Set\(\[([^\]]*)\]\)/.exec(bgSrc)?.[1].match(/'([a-z_]+)'/g)?.map((x) => x.slice(1, -1));
  check('the background\'s list of refused keys is the window\'s', bgList, L.modal.KEY_REFUSED);
  check('  and is the four the server says: key_unknown, plan_required, not_in_plan, quota_exceeded',
    [...L.modal.KEY_REFUSED].sort(), ['key_unknown', 'not_in_plan', 'plan_required', 'quota_exceeded']);
  check('the frame\'s src is set in one place in modal.js (a future hook to an extension page is one edit)',
    [modalSrc.match(/setAttribute\('src'/g).length, /f\.setAttribute\('src', url\);/.test(modalSrc)], [1, true]);
  ok('the window sends no command to its frame: no postMessage and no contentWindow write in modal.js',
    !/postMessage|\.contentWindow\s*\?*\.\s*post/.test(modalSrc.replace(/^\s*\/\/.*$/gm, '')));
}

async function freePillChecks() {
  console.log('\n12. the 3D button with no key: the window on a free pass, a tab on ctrl-click');
  const harness = require('./runtime-harness');
  const opened = [];
  const recorder = {
    open(opts) {
      const m = { opts, srcs: [], errors: [], closed: false, setSrc(u, f) { this.srcs.push([u, f]); return true; }, setError(e) { this.errors.push(e); }, close() { this.closed = true; } };
      opened.push(m);
      return m;
    },
  };
  const doc = harness.makeDocument();
  doc.body.append(harness.parseHtml(read('tests', 'extension', 'samples', 'tradeit-store-modal.html')).querySelector('#modal-single'));
  const rt = await harness.startRuntime({
    doc, modal: recorder,
    settings: { renderGrid: false, viewIn3d: true, view3dOpens: 'modal', view: 'hero', hqButton: false, compareButton: false },
  });
  await rt.flush();
  check('the runtime says hello once, and no secret key is anywhere it sends', [rt.take('hello').length, /cs2sk_/.test(JSON.stringify(rt.sent))], [1, false]);
  const asked = rt.take('resolve').flatMap((m) => m.items);
  rt.say({ type: 'resolved', results: asked.map((i) => ({ listingId: i.listingId, catalogId: 'x', studioUrl: 'https://inspekt.gg/?s=x', note: null, title: 'AK-47 | Redline', facts: [] })) });
  await rt.flush();
  const pills = () => doc.querySelectorAll('inspekt-lens-3d');
  const link = (pill) => pill.shadow.children.find((c) => c.tagName === 'a');
  const arrow = (pill) => link(pill).querySelector('.ext').getAttribute('class');
  ok('the page has 3D buttons, each a link to the studio in a new tab', pills().length > 0
    && pills().every((x) => link(x).href === 'https://inspekt.gg/?s=x' && link(x).target === '_blank'));
  check('before the background has answered, a button opens a tab and shows the arrow', [arrow(pills()[0]), link(pills()[0]).fire('click', { button: 0 }).defaultPrevented, opened.length], ['ext', false, 0]);
  rt.say({ type: 'embed-ready', ready: true });
  await rt.flush();
  check('once it has answered (with no key, as with one) the arrow goes: a click will not open a tab', pills().map(arrow), pills().map(() => 'ext off'));
  const click = (init) => { const ev = link(pills()[0]).fire('click', { button: 0, ...init }); return ev.defaultPrevented; };
  for (const [name, init] of [['ctrl', { ctrlKey: true }], ['meta', { metaKey: true }], ['shift', { shiftKey: true }], ['alt', { altKey: true }], ['middle', { button: 1 }]]) {
    check(`a ${name}-click is the link's own (the studio in a new tab): not prevented, no window, nothing asked of the background`,
      [click(init), opened.length, rt.take('embed').length], [false, 0, 0]);
  }
  check('a plain click opens the window and the page\'s own handlers are not stopped by it being a tab: prevented', click({}), true);
  check('  with the item, the popup\'s view and mode "window", and no key of any kind in the request',
    rt.sent.filter((m) => m.type === 'embed').map((m) => [m.mode, m.view, m.fresh ?? null, typeof m.item?.listingId, /cs2[a-z]{2}_/.test(JSON.stringify(m))]), [['window', 'hero', null, 'string', false]]);
  const first = rt.take('embed')[0];
  rt.say({ type: 'embed', req: first.req, url: FREE_EMBED, free: true });
  await rt.flush();
  check('  the background\'s answer reaches the window with its free flag', [opened.length, opened[0].srcs, opened[0].errors], [1, [[FREE_EMBED, true]], []]);
  const retry = opened[0].opts.retry({ mode: 'free' });
  const second = rt.take('embed')[0];
  check('the window\'s retry asks the background with the same item and view, and the mode and fresh it names',
    [second.mode, second.fresh ?? null, second.view, second.item.listingId === first.item.listingId], ['free', null, 'hero', true]);
  rt.say({ type: 'embed', req: second.req, url: FREE_EMBED, free: true });
  check('  the answer comes back to the window as { url, free }', await retry, { url: FREE_EMBED, free: true });
  const refused = opened[0].opts.retry({ mode: 'window', fresh: true });
  const third = rt.take('embed')[0];
  check('  a fresh token is asked for with fresh true', [third.mode, third.fresh], ['window', true]);
  rt.say({ type: 'embed', req: third.req, error: { code: 'free_unavailable', status: 403 } });
  check('  a refusal comes back whole, for the window to say', await refused, { error: { code: 'free_unavailable', status: 403 } });
  await rt.change({ view3dOpens: 'tab' });
  check('"Opens: new tab" wins: the arrow is back and a plain click is the link\'s own',
    [pills().map(arrow).every((a) => a === 'ext'), click({}), opened.length], [true, false, 1]);
  await rt.change({ view3dOpens: 'modal' });
  check('  and back to "On the page", the window again', [pills().map(arrow).every((a) => a === 'ext off'), click({}), opened.length], [true, true, 2]);
}

const FRAME_HOST = 'chrome-extension://test/content/frame-host.html';
const EXT_ORIGIN = 'chrome-extension://test';

async function steamFrameChecks(L) {
  console.log('\n13. a window with a frameHost');
  const rig = (extra = {}) => {
    const p = page();
    const timers = [];
    p.win.setTimeout = (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length; };
    p.win.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].live = false; };
    const w = openWindow(L, p, { frameHost: FRAME_HOST, ...extra });
    const fire = () => { for (const t of timers.filter((x) => x.live)) { t.live = false; t.fn(); } };
    const from = (data, origin) => p.win.message(data, { origin, source: w.frame().contentWindow });
    return { p, w, timers, live: () => timers.filter((t) => t.live).map((t) => t.ms), fire, from };
  };
  const viaHost = `${FRAME_HOST}#${encodeURIComponent(EMBED)}`;
  {
    const r = rig();
    r.w.m.setSrc(EMBED);
    check('the direct frame comes first, with an 8 s timer', [r.w.frame().getAttribute('src'), r.live()], [EMBED, [8000]]);
    r.from({ channel: 'cs2embed', type: 'progress', value: 0.1 }, 'https://inspekt.gg');
    check('  a progress message from it stops the timer, and the frame stays', [r.live(), r.w.frame().getAttribute('src')], [[], EMBED]);
    r.fire();
    check('  nothing moves it after that', [r.w.frame().getAttribute('src'), r.w.root.findTag('iframe').length], [EMBED, 1]);
    r.w.m.close();
  }
  {
    const r = rig();
    r.w.m.setSrc(EMBED);
    r.from({ channel: 'inspekt-lens/embed-keys', type: 'alive' }, EXT_ORIGIN);
    check('before the move, an alive from the extension\'s origin does not stop the timer', r.live(), [8000]);
    r.from({ channel: 'inspekt-lens/embed-keys', type: 'alive' }, 'https://inspekt.gg');
    check('embed-frame.js\'s alive from the frame stops the timer before the viewer has said anything', [r.live(), r.w.frame().getAttribute('src')], [[], EMBED]);
    r.w.m.close();
  }
  {
    const r = rig();
    r.w.m.setSrc(EMBED, true);
    r.from({ channel: 'cs2embed', type: 'loaded' }, EXT_ORIGIN);
    check('before the move, a message from the extension\'s origin does not count', r.w.m.state().loaded, false);
    r.fire();
    check('8 s of silence: one frame, in the extension page with the embed URL in its hash, behind the veil, still free',
      [r.w.root.findTag('iframe').length, r.w.frame().getAttribute('src'), r.w.veil.className, r.w.m.state().free], [1, viaHost, 'veil', true]);
    check('  with the window\'s own attributes', [r.w.frame().getAttribute('referrerpolicy'), r.w.frame().getAttribute('allow')], ['strict-origin', 'autoplay; fullscreen']);
    check('  and a 15 s timer on the moved frame', r.live(), [15000]);
    r.from({ channel: 'cs2embed', type: 'loaded' }, EXT_ORIGIN);
    check('  its relayed loaded lifts the veil and stops that timer', [r.w.m.state().loaded, r.w.veil.className, r.live()], [true, 'veil gone', []]);
    r.from({ channel: 'cs2embed', type: 'loaded' }, 'https://evil.example');
    r.from({ channel: 'inspekt-lens/embed-keys', type: 'escape' }, 'chrome-extension://other');
    check('  another origin\'s Escape does not close it', r.w.m.state().open, true);
    r.from({ channel: 'inspekt-lens/embed-keys', type: 'escape' }, EXT_ORIGIN);
    check('  its relayed Escape closes the window', [r.w.m.state().open, r.w.closedTimes()], [false, 1]);
  }
  {
    const r = rig();
    r.w.m.setSrc(EMBED);
    r.p.doc.dispatch(r.p.doc, 'securitypolicyviolation', { effectiveDirective: 'img-src', blockedURI: 'https://inspekt.gg/x.png' });
    r.p.doc.dispatch(r.p.doc, 'securitypolicyviolation', { effectiveDirective: 'frame-src', blockedURI: 'https://evil.example/' });
    check('a violation of another directive, or of frame-src for another origin, moves nothing', [r.w.frame().getAttribute('src'), r.live()], [EMBED, [8000]]);
    r.p.doc.dispatch(r.p.doc, 'securitypolicyviolation', { effectiveDirective: 'frame-src', blockedURI: EMBED });
    check('the page\'s frame-src violation for inspekt.gg moves it at once, onto the moved frame\'s own timer', [r.w.frame().getAttribute('src'), r.live()], [viaHost, [15000]]);
    r.p.doc.dispatch(r.p.doc, 'securitypolicyviolation', { effectiveDirective: 'frame-src', blockedURI: EMBED });
    check('  a second report of that violation leaves the moved frame and its timer', [r.w.frame().getAttribute('src'), r.live()], [viaHost, [15000]]);
    r.from({ channel: 'inspekt-lens/embed-keys', type: 'alive' }, EXT_ORIGIN);
    check('  a relayed alive stops it', r.live(), []);
    r.w.m.close();
    const before = r.p.doc.listeners.filter((l) => l.type === 'securitypolicyviolation').length;
    check('  closing takes the violation listener off the document', before, 0);
  }
  {
    const h = { asked: [], reply: null };
    const r = rig({ retry: (how) => { h.asked.push(how); return new Promise((res) => { h.reply = res; }); } });
    r.w.m.setSrc(EMBED);
    r.fire();
    r.from({ channel: 'cs2embed', type: 'error', code: 'key_unknown', message: '' }, EXT_ORIGIN);
    check('a relayed refusal from the moved frame asks for a free pass, as from a direct one', h.asked, [{ mode: 'free' }]);
    h.reply({ url: FREE_EMBED, free: true });
    await later();
    check('  and the pass\'s frame goes straight to the extension page, on the moved frame\'s timer',
      [r.w.frame()?.getAttribute('src'), r.w.m.state().free, r.live()], [`${FRAME_HOST}#${encodeURIComponent(FREE_EMBED)}`, true, [15000]]);
    r.w.m.close();
  }
  {
    const r = rig();
    r.w.m.setSrc(EMBED);
    r.fire();
    r.fire();
    check('15 s of silence from the moved frame: the window says the viewer could not open here, and waits no more',
      [r.w.m.state().error?.code, r.w.error.findTag('p')[0].textContent, r.live()],
      ['frame_blocked', 'The 3D viewer could not open on https://csfloat.com. Open the item on inspekt.gg instead.', []]);
    r.w.m.close();
  }
  {
    const p = page();
    let timersSet = 0;
    p.win.setTimeout = () => { timersSet++; return 1; };
    p.win.clearTimeout = () => {};
    const w = openWindow(L, p);
    w.m.setSrc(EMBED);
    p.win.message({ channel: 'cs2embed', type: 'loaded' }, { origin: EXT_ORIGIN, source: w.frame().contentWindow });
    p.doc.dispatch(p.doc, 'securitypolicyviolation', { effectiveDirective: 'frame-src', blockedURI: EMBED });
    check('a window without a frameHost (the four markets): no timer, no move, nothing from an extension origin',
      [timersSet, w.frame().getAttribute('src'), w.m.state().loaded], [0, EMBED, false]);
    w.m.close();
  }
  for (const [free, url, want] of [
    [true, FREE_EMBED, "Today's free 3D views are used. They start again at 00:00 UTC, or subscribe to Lens at inspekt.gg/dashboard#plan."],
    [false, EMBED, 'This key has shown as many views to this address today as it allows.'],
  ]) {
    const p = page();
    const w = openWindow(L, p);
    w.m.setSrc(url, free);
    p.win.message({ channel: 'cs2embed', type: 'error', code: 'ip_daily_limit', message: '' }, { origin: 'https://inspekt.gg', source: w.frame().contentWindow });
    check(`ip_daily_limit from a ${free ? 'free' : 'key\'s'} frame: ${free ? 'today\'s free views are used, and Lens is named' : 'the key\'s sentence, as before'}`,
      [w.m.state().error?.code, w.error.findTag('p')[0].textContent], ['ip_daily_limit', want]);
    w.m.close();
  }
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
