#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { check, ok, report, score } = require('../lib/check');

const REPO = path.resolve(__dirname, '..', '..');
const EXT = path.join(REPO, 'extension');
const extModule = (file) => import(pathToFileURL(path.join(EXT, file)).href);
const flush = () => new Promise((r) => setImmediate(r));

const DATA = 'data:image/webp;base64,UklGRg==';

async function main() {
  const P = await extModule('lib/params.js');
  const S = await extModule('lib/settings.js');
  const Q = await extModule('lib/queue.js');
  await extModule('content/adapter-api.js');
  await extModule('content/theme.js');
  await extModule('content/modal.js');
  await extModule('content/hq.js');
  const L = globalThis.__inspektLens;

  console.log('\n1. the two URLs');
  check('1200 x 630, front and back', [P.HQ_SIZE, P.HQ_VIEWS], [[1200, 630], ['front', 'back']]);
  const row = { id: 'ak47_cu_ak47_cobra_gen', weapon: 'weapon_ak47', wearRemapMin: 0, wearRemapMax: 1 };
  const exact = { listingId: 'L1', float: 0.1662, paintSeed: 55, inspectLink: null, stickers: [], charm: null };
  const urls = P.buildHqUrls(exact, row);
  check('one URL a side', Object.keys(urls), ['front', 'back']);
  const q = (u) => Object.fromEntries(new URL(u).searchParams);
  check('the front: the item, transparent, 1200 x 630, waiting for the render',
    q(urls.front), { id: row.id, wear: '0.1662', seed: '55', view: 'front', bg: 'transparent', w: '1200', h: '630', wait: '1' });
  check('the back differs by its view alone', { ...q(urls.back), view: 'front' }, q(urls.front));
  ok('  ...and is /api/still on inspekt.gg', urls.back.startsWith('https://inspekt.gg/api/still?'));
  const stack = { listingId: 'S1', stack: 4, marketHashName: 'AK-47 | Redline (Field-Tested)' };
  check('a stack is the catalog id at a typical float, as on the grid',
    [q(P.buildHqUrls(stack, row).front).id, 'wear' in q(P.buildHqUrls(stack, row).front)], [row.id, true]);
  check('a size off the list is still the grid\'s smallest', q(P.buildStillUrl(exact, row, { w: 999, h: 999 })).w, '320');
  check('the grid\'s sizes are as they were', P.STILL_SIZES, [[320, 240], [512, 384], [768, 576]]);

  console.log('\n2. the setting');
  check('on by default', [S.SETTINGS_DEFAULTS.hqButton, S.readSettings({}).hqButton], [true, true]);
  check('a stored false is off', S.readSettings({ hqButton: false }).hqButton, false);
  check('anything else is the default', S.readSettings({ hqButton: 'no' }).hqButton, true);
  ok('it is one of the keys the background and the popup read', S.SETTINGS_KEYS.includes('hqButton'));

  console.log('\n3. the queue');
  function rig({ enabled = true, cap = 300, concurrency = 3, cached = [], clock = { t: Date.parse('2026-10-03T12:00:00Z') } } = {}) {
    const calls = [];
    const delivered = [];
    const failed = [];
    const q2 = new Q.RenderQueue({
      request: (url, signal) => new Promise((resolve) => {
        const c = { url, aborted: false, respond: async (res) => { resolve(res); await flush(); } };
        signal.addEventListener('abort', () => { c.aborted = true; });
        calls.push(c);
      }),
      cacheGet: async (url) => (cached.includes(url) ? { type: 'image/webp', bytes: new Uint8Array([1]).buffer } : null),
      now: () => clock.t,
      deliver: (url, payload, subIds) => delivered.push({ url, subIds }),
      fail: (url, reason, subIds) => failed.push({ url, reason, subIds }),
      setTimer: () => 0,
      clearTimer: () => {},
    }, { cancelGraceMs: 0, concurrency, sessionCap: cap });
    q2.setKeyState('ok');
    q2.setEnabled(enabled);
    return { q: q2, calls, delivered, failed };
  }
  const OK = { status: 200, headers: { 'content-type': 'image/webp' }, payload: { type: 'image/webp', bytes: new Uint8Array([1]).buffer } };
  const REFUSED = (status, code) => ({ status, headers: { 'content-type': 'application/json' }, json: { code } });
  {
    const { q: qq, calls, delivered } = rig({ enabled: false });
    ok('with the grid off, a grid want is refused', qq.want('1|L1', 'https://inspekt.gg/api/still?g=1') === false);
    ok('  ...and an HQ want is taken', qq.want('1|hq:front:L1', urls.front, true, { always: true }));
    await flush();
    check('  ...and sent', calls.map((c) => c.url), [urls.front]);
    await calls[0].respond(OK);
    check('  ...and delivered to the view', delivered.map((d) => d.subIds), [['1|hq:front:L1']]);
    check('  ...as one request of the session', qq.session, 1);
    check('the popup still reads the grid as off', qq.snapshot().state, 'off');
  }
  {
    const { q: qq, calls } = rig();
    qq.want('1|G1', 'https://inspekt.gg/api/still?g=1');
    qq.want('1|hq:back:L1', urls.back, true, { always: true });
    await flush();
    qq.setEnabled(false);
    check('turning the grid off cancels its job and keeps the HQ one',
      [calls[0].aborted, calls[1].aborted, qq.jobs.size], [true, false, 1]);
    qq.release('1|hq:back:L1');
    check('closing the view cancels the side in flight', [calls[1].aborted, qq.jobs.size], [true, 0]);
  }
  {
    const { q: qq, calls, failed } = rig({ concurrency: 1 });
    qq.want('1|G1', 'https://inspekt.gg/api/still?g=1');
    qq.want('1|hq:front:L2', urls.front, true, { always: true });
    qq.want('1|hq:back:L2', urls.back, true, { always: true });
    await flush();
    await calls[0].respond(REFUSED(402, 'plan_required'));
    check('a 402 stops the queue and the HQ sides waiting on it fail with it',
      [qq.snapshot().state, failed.map((f) => [f.subIds[0], f.reason.status, f.reason.code]).sort()],
      ['stopped', [['1|hq:back:L2', 402, 'plan_required'], ['1|hq:front:L2', 402, 'plan_required']].sort()]);
    check('  ...while the grid\'s job waits for a retry, as before', qq.jobs.size, 1);
    check('blocked() names the stop', qq.blocked(), { status: 402, code: 'plan_required' });
    qq.resume();
    check('  ...and clears with it', qq.blocked(), null);
  }
  {
    const { q: qq, calls, failed } = rig({ enabled: false });
    qq.want('1|hq:front:L4', urls.front, true, { always: true });
    await flush();
    await calls[0].respond(REFUSED(403, 'tenant_suspended'));
    check('an HQ side refused itself fails with its own status and code',
      failed.map((f) => [f.subIds[0], f.reason.status, f.reason.code]), [['1|hq:front:L4', 403, 'tenant_suspended']]);
  }
  {
    const { q: qq, calls, failed } = rig({ cap: 1 });
    qq.want('1|hq:front:L3', urls.front, true, { always: true });
    qq.want('1|hq:back:L3', urls.back, true, { always: true });
    await flush();
    check('at the session cap one side goes and the other fails with session_cap',
      [calls.length, failed.map((f) => f.reason.code)], [1, ['session_cap']]);
    check('blocked() says so before the next press', qq.blocked(), { status: 0, code: 'session_cap' });
  }
  {
    const { q: qq, calls, failed } = rig({ enabled: false });
    qq.want('1|hq:front:L5', urls.front, true, { always: true });
    qq.want('1|hq:back:L5', urls.back, true, { always: true });
    await flush();
    const MONTH = { status: 429, headers: { 'content-type': 'application/json', 'retry-after': String(26 * 86400) }, json: { code: 'quota_exceeded' } };
    for (const c of [...calls]) await c.respond(MONTH);
    check('at the quota both sides fail at once with quota_exceeded, rather than wait for the period to reset',
      failed.map((f) => [f.subIds[0], f.reason.status, f.reason.code]).sort(),
      [['1|hq:back:L5', 429, 'quota_exceeded'], ['1|hq:front:L5', 429, 'quota_exceeded']]);
    check('  ...with nothing left in the queue', qq.jobs.size, 0);
    check('blocked() names the quota while the pause lasts', qq.blocked(), { status: 429, code: 'quota_exceeded' });
    qq.want('1|hq:front:L6', P.buildHqUrls({ ...exact, listingId: 'L6', paintSeed: 56 }, row).front, true, { always: true });
    await flush();
    check('  ...and the next press fails at once, with no request', [calls.length, failed.at(-1)?.reason.code], [2, 'quota_exceeded']);
    check('the popup shows the pause with the grid toggle off, so Retry now is offered', qq.snapshot().state, 'paused');
    qq.resume();
    check('Retry now clears it, and the popup reads the grid as off again', [qq.blocked(), qq.snapshot().state], [null, 'off']);
  }
  {
    const { q: qq, calls, failed } = rig({ enabled: false });
    qq.want('1|hq:front:L7', urls.front, true, { always: true });
    await flush();
    await calls[0].respond({ status: 429, headers: { 'content-type': 'application/json', 'retry-after': '4' }, json: { code: 'rate_limited' } });
    check('a 429 for the burst limit leaves the side waiting, with nothing failed', [failed.length, qq.jobs.size, qq.blocked()], [0, 1, null]);
  }
  {
    const { q: qq, calls } = rig({ enabled: false });
    qq.want('1|hq:front:L8', urls.front, true, { always: true });
    await flush();
    await calls[0].respond(REFUSED(402, 'plan_required'));
    check('with the grid off a stop is shown in the popup, where Retry now clears it', qq.snapshot().state, 'stopped');
    qq.resume();
    check('  ...and then the grid reads as off', qq.snapshot().state, 'off');
  }
  {
    const { q: qq, calls, delivered, failed } = rig({ cap: 1, cached: [urls.front] });
    qq.session = 1;
    qq.want('1|hq:front:L9', urls.front, true, { always: true });
    qq.want('1|hq:back:L9', urls.back, true, { always: true });
    await flush();
    await flush();
    check('at the session cap a side already kept is shown, and the other fails with session_cap',
      [calls.length, delivered.map((d) => d.subIds[0]), failed.map((f) => [f.subIds[0], f.reason.code])],
      [0, ['1|hq:front:L9'], [['1|hq:back:L9', 'session_cap']]]);
  }
  {
    const { q: qq, calls, delivered, failed } = rig({ cached: [urls.front] });
    qq.stopped = { status: 402, code: 'plan_required' };
    qq.want('1|hq:front:L10', urls.front, true, { always: true });
    qq.want('1|hq:back:L10', urls.back, true, { always: true });
    await flush();
    await flush();
    check('  ...and so it is when the queue is stopped',
      [calls.length, delivered.map((d) => d.subIds[0]), failed.map((f) => [f.subIds[0], f.reason.code])],
      [0, ['1|hq:front:L10'], [['1|hq:back:L10', 'plan_required']]]);
  }

  console.log('\n4. the button and the window');
  const { FakeDocument, FakeWindow } = require('./fake-dom');
  function page(options) {
    const doc = new FakeDocument(options);
    const win = new FakeWindow(doc);
    doc.documentElement._clientWidth = 1425;
    doc.body.setAttribute('style', 'margin: 0');
    const other = doc.createElement('button');
    doc.body.append(other);
    const pageSaw = [];
    doc.addEventListener('click', (e) => pageSaw.push(['click', e.target]));
    doc.addEventListener('keydown', (e) => pageSaw.push(['keydown', e.key]));
    return { doc, win, other, pageSaw };
  }
  {
    const p = page();
    let pressedWith = null;
    const host = L.hq.button(p.doc, (b) => { pressedWith = b; });
    p.doc.body.append(host);
    const b = host.shadow.findTag('button')[0];
    check('the button is a closed shadow root with HQ in it', [host.shadow.mode, b?.textContent], ['closed', 'HQ']);
    ok('  ...in the theme: the tokens and the 3D button\'s near-black glass',
      /--il-accent: #ff6b2c/.test(host.shadow.findTag('style')[0].textContent) && /--il-surface-glass-strong/.test(host.shadow.findTag('style')[0].textContent));
    ok('  ...and says what it costs', /two renders/i.test(b.getAttribute('title')));
    b.click();
    check('pressing it calls back with itself, and the page hears no click', [pressedWith === b, p.pageSaw], [true, []]);
  }
  const STUDIO = 'https://inspekt.gg/?s=ak47';
  function openHq(p, extra = {}) {
    let closes = 0;
    const opener = p.doc.createElement('button');
    p.doc.body.append(opener);
    const view = L.hq.open({
      doc: p.doc, win: p.win, title: 'AK-47 | Redline (Field-Tested)', studioUrl: STUDIO,
      facts: [{ text: 'Field-Tested', kind: 'tag' }, { text: '0.243123', kind: 'num' }],
      returnFocus: opener, onClose: () => { closes++; }, ...extra,
    });
    const root = view.host.shadow;
    return {
      view, root, opener,
      dialog: root.findTag('dialog')[0],
      backdrop: root.find('backdrop'),
      panel: root.find('panel'),
      close: root.find('close'),
      tabs: root.findAll('tab'),
      status: root.find('status'),
      studio: root.find('ghost'),
      sentinels: root.findAll('sentinel'),
      imgs: root.findTag('img'),
      closes: () => closes,
    };
  }
  {
    const p = page();
    const w = openHq(p);
    check('it hangs off <html>, in a closed shadow root', [w.view.host.parentNode === p.doc.documentElement, w.root.mode], [true, 'closed']);
    check('a <dialog> opened with showModal, in the top layer over a site\'s own dialog',
      [w.dialog.className, w.dialog.open, p.doc.topLayer.length, w.view.state().modal], ['window', true, 1, true]);
    check('  named for the item by its title', [w.dialog.getAttribute('aria-labelledby'), w.root.find('title').textContent],
      ['il-hq-title', 'AK-47 | Redline (Field-Tested)']);
    check('  with the 3D window\'s facts under it', w.root.findAll('fact').map((f) => f.textContent), ['Field-Tested', '0.243123']);
    check('two tabs, Front first and chosen', [w.tabs.map((t) => t.textContent), w.tabs[0].getAttribute('aria-selected')], [['Front', 'Back'], 'true']);
    check('it says it is rendering the front', [w.status.hidden, w.status.findTag('p')[0].textContent], [false, 'Rendering the front…']);
    check('the studio link opens a new tab', [w.studio?.getAttribute('href'), w.studio?.getAttribute('target')], [STUDIO, '_blank']);
    ok('focus starts on the close button', p.doc._focused === w.close);
    check('the page does not scroll under it, and the scrollbar\'s width is kept',
      [p.doc.documentElement.style.getPropertyValue('overflow-y'), p.doc.body.style.getPropertyValue('overflow-y'), p.doc.body.style.getPropertyValue('padding-right')],
      ['hidden', 'hidden', '15px']);

    const [frontImg, backImg] = w.imgs;
    w.view.set('front', { src: DATA });
    check('the front arrives and is shown', [frontImg.getAttribute('src'), frontImg.hidden, w.status.hidden], [DATA, false, true]);
    w.view.set('back', { reason: { status: 402, code: 'plan_required' } });
    check('the back fails, and its tab is marked', /\bbad\b/.test(w.tabs[1].className), true);
    w.tabs[1].click();
    check('choosing Back shows the reason in words', [backImg.hidden, frontImg.hidden, w.status.hidden, /no plan/i.test(w.status.textContent)], [true, true, false, true]);
    p.doc.dispatch(w.close, 'keydown', { key: 'ArrowRight' });
    check('the arrow keys switch sides', w.view.state().shown, 'front');
    p.doc.dispatch(w.close, 'keydown', { key: 'a' });
    w.panel.click();
    check('a key or a click in the window stops at its host, so the site hears none of it', p.pageSaw, []);
    w.view.set('back', { src: 'https://evil.example/x.webp' });
    check('a picture that is not a data: URL is a failure', w.view.state().views.back.status, 'failed');
    w.view.set('back', { src: 'https://inspekt.gg/api/still?id=x&key=cs2pk_x' });
    check('  and so is a still\'s own URL', [w.view.state().views.back.status, backImg.getAttribute('src')], ['failed', null]);

    const ev = p.doc.dispatch(w.close, 'keydown', { key: 'Escape' });
    check('Escape closes it: off the page and out of the top layer, the callback once',
      [w.view.host.isConnected, p.doc.topLayer.length, w.closes(), w.view.state().closed], [false, 0, 1, true]);
    check('  before the page\'s own Escape handler, which never saw it', [ev.defaultPrevented, p.pageSaw], [true, []]);
    check('  focus goes back to the HQ button', p.doc._focused === w.opener, true);
    check('  the page\'s styles come back exactly', [p.doc.body.getAttribute('style'), p.doc.documentElement.getAttribute('style')], ['margin: 0', null]);
    check('  and every listener it added is gone', p.doc.listeners.filter((l) => l.capture).length, 0);
    w.view.close();
    w.view.set('front', { src: DATA });
    check('closing again or a late picture changes nothing', w.closes(), 1);
  }
  {
    const p = page();
    const w = openHq(p);
    p.doc.dispatch(p.doc.body, 'keydown', { key: 'Escape' });
    check('Escape with focus left on the page\'s <body> closes it too', w.view.state().closed, true);
  }
  {
    const p = page();
    const w = openHq(p);
    w.close.click();
    check('the close button closes it', w.view.state().closed, true);
  }
  {
    const p = page();
    const w = openHq(p, { title: '', studioUrl: 'javascript:alert(1)' });
    check('an unnamed item reads "This item", and a link that is not ours is left off',
      [w.root.find('title').textContent, w.root.find('ghost')], ['This item', null]);
  }
  console.log('\n   the sentences');
  const m = L.hq.message;
  ok('no key: the secret key, from the Extension key tab on Lens or Keys & origins, into the popup', /popup/.test(m({ code: 'no_key' })) && /secret key \(cs2sk_\)/.test(m({ code: 'no_key' }))
    && /the Extension key tab on Lens, Keys & origins on other plans/.test(m({ code: 'no_key' })));
  ok('quota: the period resets', /resets/.test(m({ status: 429, code: 'quota_exceeded' })));
  ok('  ...and Retry now in the popup after a larger plan', /Retry now in the Inspekt Lens popup/.test(m({ status: 429, code: 'quota_exceeded' })));
  check('no plan: subscribe at the dashboard, then Retry now in the popup', m({ status: 402, code: 'plan_required' }),
    'This key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan, then press Retry now in the Inspekt Lens popup.');
  ok('session cap: raise it in the popup', /session cap/.test(m({ code: 'session_cap' })));
  ok('a rotated key: paste the new one', /rotated/.test(m({ status: 401, code: 'key_unknown' })));
  check('anything else names the status and the code', m({ status: 503, code: 'render_failed' }),
    'The render failed (503 render_failed). Close this and press HQ again to retry.');
  check('  ...or the network', m(null), 'The render failed (network). Close this and press HQ again to retry.');

  console.log('\n5. the two halves agree on the name of a side');
  const bg = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
  const rt = fs.readFileSync(path.join(EXT, 'content', 'runtime.js'), 'utf8');
  ok('background.js names a side hq:<view>:<listing id>', /const hqId = \(view, listingId\) => `hq:\$\{view\}:\$\{listingId\}`;/.test(bg));
  const re = /const HQ_ID = (\/.+\/);/.exec(rt);
  ok('content/runtime.js reads it with HQ_ID', Boolean(re));
  if (re) {
    const HQ_ID = new Function(`return ${re[1]};`)();
    check('  ...and gets back the view and the listing id, a colon in the id included',
      HQ_ID.exec('hq:back:i:00ab12').slice(1), ['back', 'i:00ab12']);
    ok('  ...and no grid listing reads as one', !HQ_ID.test('1234567890') && !HQ_ID.test('i:00ab12'));
  }
  ok('runtime.js sends both messages the background answers', /type: 'hq', listingId/.test(rt) && /type: 'hq-close', listingId/.test(rt));
  ok('background.js queues the sides as asked for by a person', /queue\.want\(subs\[i\], urls\[view\], true, \{ always: true \}\)/.test(bg));
  const hqCase = bg.slice(bg.indexOf("case 'hq': {"), bg.indexOf("case 'hq-close':"));
  ok('  ...and leaves a stopped, quota-paused or capped queue to lib/queue.js, which reads the cache first',
    hqCase.length > 100 && !/queue\.blocked\(\)/.test(hqCase));
}

main()
  .catch((err) => { score.fail++; console.log(`  FAIL  ${err.stack}`); })
  .finally(() => process.exit(report() ? 1 : 0));
