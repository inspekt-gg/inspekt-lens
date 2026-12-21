// extension/content/compare.js: Compare, the content script's half
// (extension-compare, 3 October 2026; one flow on the page since ext-compare,
// 8 October). On a marketplace's list page (the adapter's comparePages) a
// small floating "Compare" control starts picking: each listing's picture
// carries a pick control, a tray along the top or the foot of the screen counts the picks
// (up to 12, lib/compare.js COMPARE_MAX), and its Compare button opens the
// compare view over the page (content/compare-view.js) with every pick's
// standard still in the front view.
//
// Imported by content/isolated.js after content/hq.js and before
// content/runtime.js, which attaches it to the page's cards (L.compare.attach)
// and hands it the background's answers: 'compare-plan', and 'image' and
// 'failed' for a tile ("cmp:..."), which go on to the open view. The popup's
// "Compare this page" button starts picking through runtime.js.
//
// PICKING. A click on a listing's picture picks it or puts it back instead of
// opening the listing; so do Space and Enter on its focused control. A picked
// listing wears the accent and its number in the order picked. A card that
// cannot be compared (a tradeit.gg stack, an item the catalog does not know) is
// dimmed and says why on hover; a click on a stack says it in the tray too.
// The picks are kept while the page changes under them
// (a next page of results, a filter), so a comparison can gather listings from
// several pages; Clear empties it. Escape, or Done, stops picking and takes
// every overlay away, putting the cards back exactly; the picks stay, and the
// control counts them.
//
// WHERE IT SITS. Top centre by default, in the empty middle of the market's
// header when the viewport has room, else just below it (the adapter's
// compareInset); the popup offers six places (lib/compare.js POSITIONS), kept in
// storage.sync, and a change applies here at once through storage.onChanged.
// The tray follows the control. It is the last element of <html>, so Tab
// reaches it after the page's own controls; picking moves focus into the tray
// and Done puts it back on the control.
//
// Everything is built in closed shadow roots that start from the theme
// (content/theme.js), like the 3D button and the HQ window: the control and the
// tray hang off <html>, and every event that reaches one of our hosts stops
// there, so the site's own handlers never hear it.
//
// WHAT IT COSTS THE PAGE (lens-compare, after ae1b16a's scroll rules). Not
// picking, the control reads no card and touches no layout. Picking, each scan
// reads the cards' boxes once, all reads together (runtime.js compareCards),
// and new pick overlays are placed in two passes, every mount's computed
// position read first and every write after, so picking over 40 cards costs
// one style recalculation and not one a card.

import {
  COMPARE_MAX, POSITION_DEFAULT, POSITION_KEY, countText, eligibility, firstOnPage, leftOutText, parseTileSub, placeCompare,
  readStoredPosition, toggle,
} from '../lib/compare.js';
import { openCompareView } from './compare-view.js';

const L = globalThis.__inspektLens;

if (L && !L.compare) {
  const CONTROL_TAG = 'inspekt-lens-compare';
  const PICK_TAG = 'inspekt-lens-compare-pick';
  const STOP_EVENTS = ['click', 'auxclick', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'wheel'];
  const stop = (e) => e.stopPropagation();

  // The control is the 3D button's look, larger: near-black glass, a hairline,
  // the brand mark and the accent on hover and focus, and the count of picks
  // in an accent badge. The tray is the 3D window's surface as a floating bar.
  const CONTROL_CSS = `
    .fab {
      position: fixed; z-index: 2147483646;
      display: inline-flex; align-items: center; gap: 7px; height: 34px; padding: 0 14px 0 11px;
      border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-2);
      background: var(--il-surface-glass-strong); color: var(--il-text-hi);
      font: 650 11px/1 var(--il-font-ui); letter-spacing: 0.08em; text-transform: uppercase;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45); cursor: pointer;
      transition: border-color var(--il-t-fast), background var(--il-t-fast);
    }
    .fab .mark { width: 14px; height: 14px; flex: none; }
    .fab.compact { padding: 0 10px; }
    .fab.compact .word { display: none; }
    .fab:hover { border-color: var(--il-accent); background: rgba(13, 15, 20, 0.98); }
    .fab .n {
      min-width: 18px; height: 18px; padding: 0 5px; margin-right: -4px; border-radius: var(--il-r-pill);
      background: var(--il-accent); color: var(--il-on-accent); font: 700 11px/18px var(--il-font-mono); letter-spacing: 0; text-align: center;
    }
    [hidden] { display: none !important; }
    .tray {
      position: fixed; z-index: 2147483647; --tx: 0px; --rise: 8px;
      display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px);
      padding: 8px 8px 8px 14px; border-radius: var(--il-r-3);
      background: rgba(14, 16, 20, 0.96); border: 1px solid var(--il-hairline-strong);
      -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(0, 0, 0, 0.4);
      font: 13px/1.4 var(--il-font-ui); color: var(--il-text-hi); -webkit-font-smoothing: antialiased;
      animation: il-up var(--il-t-med) var(--il-ease-out);
    }
    .tray.c { --tx: -50%; transform: translateX(-50%); }
    .tray.top { --rise: -8px; }
    .tray .mark { width: 18px; height: 18px; flex: none; }
    .what { display: flex; flex-direction: column; gap: 5px; min-width: 150px; }
    .count { font: 600 13px/1.2 var(--il-font-ui); white-space: nowrap; }
    .count b { font: 650 13px/1.2 var(--il-font-mono); font-variant-numeric: tabular-nums; }
    .dots { display: flex; gap: 3px; }
    .dots i { width: 9px; height: 3px; border-radius: 2px; background: var(--il-hairline-strong); transition: background var(--il-t-fast); }
    .dots i.on { background: var(--il-accent); }
    .say { max-width: 260px; color: var(--il-text-dim); font-size: 12px; }
    .say.warn { color: var(--il-danger); }
    .btn {
      display: inline-flex; align-items: center; gap: 7px; height: 32px; padding: 0 12px; flex: none;
      border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-2);
      background: var(--il-surface-raise); color: var(--il-text-hi); font: 600 12px/1 var(--il-font-ui);
      white-space: nowrap; cursor: pointer; transition: background var(--il-t-fast), border-color var(--il-t-fast);
    }
    .btn:hover:not(:disabled) { background: var(--il-surface-raise-hover); }
    .btn:disabled { opacity: 0.42; cursor: not-allowed; }
    .btn.quiet { border-color: transparent; background: transparent; color: var(--il-text-mid); }
    .btn.quiet:hover:not(:disabled) { color: var(--il-text-hi); background: var(--il-surface-raise); }
    .btn.go { background: var(--il-accent); border-color: var(--il-accent); color: var(--il-on-accent); font-weight: 650; padding: 0 14px; }
    .btn.go:hover:not(:disabled) { background: var(--il-accent-hot); border-color: var(--il-accent-hot); }
    .btn.go:disabled { background: var(--il-surface-raise); border-color: var(--il-hairline); color: var(--il-text-dim); opacity: 1; }
    .sep { width: 1px; height: 22px; background: var(--il-hairline-strong); flex: none; }
    button:focus-visible { outline: 2px solid var(--il-accent); outline-offset: 2px; }
    @keyframes il-up { from { opacity: 0; transform: translate(var(--tx), var(--rise)); } }
    @keyframes il-shake { 25% { transform: translate(calc(var(--tx) - 4px), 0); } 75% { transform: translate(calc(var(--tx) + 4px), 0); } }
    .tray.nope { animation: il-shake 180ms ease-in-out 2; }
    @media (prefers-reduced-motion: reduce) { .tray, .tray.nope { animation: none; } }
    @media (max-width: 640px) {
      .tray { flex-wrap: wrap; }
      .say { display: none; }
    }
  `;

  // A card's pick overlay: a frame over the picture with a round pick control
  // in its top-right corner; picked, the accent ring and the pick's number.
  const PICK_CSS = `
    .frame { position: absolute; inset: 0; border-radius: var(--il-r-2); cursor: pointer; outline: none;
      transition: background var(--il-t-fast), box-shadow var(--il-t-fast); }
    .frame.off { background: rgba(6, 7, 9, 0.12); }
    .frame.off:hover { background: rgba(6, 7, 9, 0.04); box-shadow: inset 0 0 0 1px var(--il-hairline-strong); }
    .frame.on { box-shadow: inset 0 0 0 2px var(--il-accent); background: var(--il-accent-dim); }
    .frame.out { background: rgba(6, 7, 9, 0.6); cursor: not-allowed; }
    .frame:focus-visible { box-shadow: inset 0 0 0 2px var(--il-accent), 0 0 0 3px var(--il-accent-ring); }
    .box {
      position: absolute; top: 6px; right: 6px; width: 22px; height: 22px; border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font: 700 11px/1 var(--il-font-mono); color: var(--il-on-accent);
      background: rgba(10, 11, 14, 0.6); border: 1.5px solid rgba(255, 255, 255, 0.7);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
    }
    .on .box { background: var(--il-accent); border-color: var(--il-accent); }
    .tag {
      position: absolute; top: 6px; right: 6px; padding: 2px 6px; border-radius: var(--il-r-1);
      border: 1px solid var(--il-hairline-strong); background: var(--il-surface-glass-strong); color: var(--il-text-mid);
      font: 650 10px/1.3 var(--il-font-ui); letter-spacing: 0.07em; text-transform: uppercase;
    }
  `;

  let host = null; // { doc, win, cards(), send(msg), listPage(), settings(), embed(item, view), site } from runtime.js
  let ui = null; // the control and the tray, once built
  let picking = false;
  // The picks, in the order picked: listing id -> { item, resolved }, kept as
  // they were when picked so a card that leaves the page stays in.
  let picks = new Map();
  let message = '';
  let warn = false;
  let view = null; // the open compare view (content/compare-view.js)
  let position = POSITION_DEFAULT; // where the control sits (lib/compare.js POSITIONS)
  let resizeOn = null; // the window the resize listener is on
  const overlays = new Map(); // card element -> { host, frame, mark, mount, mountStyle }

  // ---- the page's cards ------------------------------------------------------------
  // [{ listingId, card, picture, item, resolved, eligible }] in page order, one per listing.
  function cardsNow() {
    const seen = new Set();
    const out = [];
    for (const c of host?.cards() ?? []) {
      if (!c || seen.has(c.listingId)) continue;
      seen.add(c.listingId);
      out.push({ ...c, eligible: eligibility(c.item, c.resolved, c.unmatched === true, c.stacked === true) });
    }
    return out;
  }

  // ---- the control and the tray ------------------------------------------------------
  function el(tag, attrs = {}, text) {
    const e = host.doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') e.className = v; else e.setAttribute(k, v);
    }
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function build() {
    const doc = host.doc;
    const h = doc.createElement(CONTROL_TAG);
    // One below the 3D window and the HQ view (z-index 2147483647), so they cover it whatever order they were built in.
    h.setAttribute('style', 'all: initial; position: fixed; right: 0; bottom: 0; width: 0; height: 0; z-index: 2147483646; display: block;');
    const root = h.attachShadow({ mode: 'closed' });
    const style = el('style', {}, L.theme.TOKENS_CSS + CONTROL_CSS);
    const fab = el('button', { type: 'button', className: 'fab', title: `Pick up to ${COMPARE_MAX} listings and see them side by side` });
    const fabN = el('span', { className: 'n' });
    fab.append(L.theme.mark(doc, 'mark'), el('span', { className: 'word' }, 'Compare'), fabN);
    fab.addEventListener('click', () => show());

    const tray = el('div', { className: 'tray', role: 'region', 'aria-label': 'Compare: the listings picked' });
    tray.hidden = true;
    const what = el('div', { className: 'what' });
    const count = el('div', { className: 'count', 'aria-live': 'polite' });
    const dots = el('div', { className: 'dots', 'aria-hidden': 'true' });
    for (let i = 0; i < COMPARE_MAX; i++) dots.append(el('i'));
    what.append(count, dots);
    const say = el('div', { className: 'say', role: 'status' });
    const first = el('button', { type: 'button', className: 'btn quiet', title: `Pick the first ${COMPARE_MAX} listings on the page` }, `First ${COMPARE_MAX}`);
    first.addEventListener('click', () => pickFirst());
    const clear = el('button', { type: 'button', className: 'btn quiet' }, 'Clear');
    clear.addEventListener('click', () => { picks = new Map(); message = ''; refresh(); });
    const done = el('button', { type: 'button', className: 'btn quiet', title: 'Stop picking (Esc). The picks are kept.' }, 'Done');
    done.addEventListener('click', () => close());
    const go = el('button', { type: 'button', className: 'btn go' });
    go.addEventListener('click', () => compare());
    tray.append(L.theme.mark(doc, 'mark'), what, say, first, clear, el('span', { className: 'sep' }), done, go);

    root.append(style, fab, tray);
    for (const t of STOP_EVENTS) h.addEventListener(t, stop);
    doc.documentElement.appendChild(h);
    const built = { host: h, fab, fabN, tray, count, dots, say, first, clear, done, go, place: null, css: '' };
    place(built);
    return built;
  }

  function ensureUi() {
    if (!ui || !ui.host.isConnected) ui = build();
    return ui;
  }

  // ---- where the control sits ----------------------------------------------------------
  const viewportWidth = () => host?.win?.innerWidth ?? host?.doc?.defaultView?.innerWidth ?? 1280;

  function trayClass(u, extra = '') {
    const p = u?.place;
    return ['tray', p?.tray.centered ? 'c' : '', p?.vertical === 'top' ? 'top' : '', extra].filter(Boolean).join(' ');
  }

  // Puts the control and the tray where the setting, the market's inset and the
  // window's width say. Writes only when the answer changed.
  function place(u = ui) {
    if (!u || !host) return;
    const p = placeCompare({ position, inset: host.inset, width: viewportWidth() });
    const css = p.fab.css + p.tray.css + (p.fab.compact ? 'c' : '');
    if (css === u.css) return;
    u.css = css;
    u.place = p;
    u.fab.setAttribute('style', p.fab.css);
    u.fab.className = p.fab.compact ? 'fab compact' : 'fab';
    u.tray.setAttribute('style', p.tray.css);
    u.tray.className = trayClass(u);
  }

  async function loadPosition() {
    const next = await readStoredPosition(globalThis.chrome?.storage);
    if (!host || next === position) return;
    position = next;
    place();
  }

  function onStorage(changes, area) {
    if ((area === 'sync' || area === 'local') && POSITION_KEY in changes) loadPosition().catch(() => {});
  }

  function dropUi() {
    if (ui) { ui.host.remove(); ui = null; }
  }

  function renderControl(cards) {
    const u = ensureUi();
    const n = picks.size;
    u.fab.hidden = picking || Boolean(view) || host.settings().compareButton === false;
    u.fabN.textContent = n ? String(n) : '';
    u.fabN.hidden = !n;
    u.fab.setAttribute('aria-label', n ? `Compare: ${n} picked` : 'Compare listings on this page');
    u.tray.hidden = !picking || Boolean(view);
    if (u.tray.hidden) return;
    u.count.textContent = '';
    if (n) u.count.append(el('b', {}, String(n)), ` of ${COMPARE_MAX} picked`); else u.count.append(countText(0));
    for (let i = 0; i < u.dots.children.length; i++) u.dots.children[i].className = i < n ? 'on' : '';
    const left = cards.filter((c) => !c.eligible.ok && c.eligible.reason !== 'pending').length;
    u.say.textContent = message || (n ? '' : `Click a listing's picture to pick it.${left ? ` ${left} on this page cannot be compared.` : ''}`);
    u.say.className = warn && message ? 'say warn' : 'say';
    u.say.hidden = !u.say.textContent;
    u.first.hidden = n > 0 || !cards.some((c) => c.eligible.ok);
    u.clear.hidden = !n;
    u.go.disabled = !n;
    u.go.textContent = n ? `Compare ${n}` : 'Compare';
    u.go.setAttribute('title', n ? `Open the ${n} picked side by side: one render each for the stills this computer has not kept` : 'Pick at least one listing');
  }

  function nope(text) {
    message = text;
    warn = true;
    const t = ui?.tray;
    if (t) {
      t.className = trayClass(ui);
      // Restart the shake on the next frame.
      (host.win?.requestAnimationFrame ?? ((f) => setTimeout(f, 0)))(() => { if (ui) t.className = trayClass(ui, 'nope'); });
    }
  }

  // ---- the pick overlays ---------------------------------------------------------------
  const mountOf = (c) => c.mount ?? c.picture?.parentElement;

  // Whether the overlay a card has is still in place over its picture.
  function inPlace(c) {
    const p = overlays.get(c.card);
    return Boolean(p && p.mount === mountOf(c) && p.host.parentNode === p.mount);
  }

  function flip(id) {
    const now = cardsNow().find((x) => x.listingId === id);
    // A stack is not picked; the tray says to open it, and the page's own
    // controls are left to the person.
    if (now?.eligible.reason === 'stack') { nope(leftOutText(now.eligible)); refresh(); return; }
    if (!now?.eligible.ok) return;
    const r = toggle(picks, id, !picks.has(id), COMPARE_MAX, { item: now.item, resolved: now.resolved });
    picks = r.selected;
    if (r.refused === 'cap') nope(`A comparison holds up to ${COMPARE_MAX} listings. Put one back first.`);
    else { message = ''; warn = false; }
    refresh();
  }

  function makePick(mount, position) {
    const doc = host.doc;
    const h = doc.createElement(PICK_TAG);
    h.setAttribute('style', 'all: initial; position: absolute; inset: 0; z-index: 5; display: block;');
    const root = h.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = L.theme.TOKENS_CSS + PICK_CSS;
    const frame = doc.createElement('div');
    frame.setAttribute('tabindex', '0');
    const mark = doc.createElement('div');
    frame.append(mark);
    root.append(style, frame);
    for (const t of STOP_EVENTS) h.addEventListener(t, stop);
    h.addEventListener('click', (e) => { e.preventDefault?.(); flip(h.getAttribute('data-listing')); });
    frame.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault?.();
      flip(h.getAttribute('data-listing'));
    });
    let mountStyle = null;
    if (position === 'static') {
      mountStyle = { style: mount.getAttribute('style') };
      mount.style.setProperty('position', 'relative');
    }
    mount.appendChild(h);
    return { host: h, frame, mark, mount, mountStyle };
  }

  function dropPick(card, p) {
    p.host.remove();
    if (p.mountStyle) {
      if (p.mountStyle.style === null) p.mount.removeAttribute('style'); else p.mount.setAttribute('style', p.mountStyle.style);
    }
    overlays.delete(card);
  }

  function dropPicks() {
    for (const [card, p] of [...overlays]) dropPick(card, p);
  }

  function renderPicks(cards) {
    const live = new Set();
    const shown = cards.filter((c) => c.eligible.reason !== 'pending');
    // Pass 1, reads only: which cards need an overlay, and their mounts'
    // computed position, all before anything is written.
    const win = host.doc.defaultView;
    const fresh = [];
    for (const c of shown) {
      if (inPlace(c)) continue;
      const mount = mountOf(c);
      if (!mount || !mount.isConnected) continue;
      let position = '';
      try { position = win ? win.getComputedStyle(mount).position : ''; } catch { /* none */ }
      fresh.push([c, mount, position]);
    }
    // Pass 2, writes: an overlay left behind by a card that moved goes, then
    // the new ones are placed.
    for (const [c] of fresh) { const old = overlays.get(c.card); if (old) dropPick(c.card, old); }
    for (const [c, mount, position] of fresh) overlays.set(c.card, makePick(mount, position));
    const rank = new Map([...picks.keys()].map((id, i) => [id, i + 1]));
    for (const c of shown) {
      const p = overlays.get(c.card);
      if (!p) continue;
      live.add(c.card);
      p.host.setAttribute('data-listing', c.listingId);
      const name = c.resolved?.title || c.item?.marketHashName || 'This listing';
      if (c.eligible.ok) {
        const on = picks.has(c.listingId);
        p.frame.className = `frame ${on ? 'on' : 'off'}`;
        p.frame.setAttribute('role', 'checkbox');
        p.frame.setAttribute('aria-checked', String(on));
        p.frame.setAttribute('aria-label', `Compare ${name}`);
        p.frame.setAttribute('tabindex', '0');
        p.mark.className = 'box';
        p.mark.textContent = on ? String(rank.get(c.listingId)) : '';
        p.host.setAttribute('title', on ? 'Picked for the comparison. Click to put it back.' : 'Click to pick it for the comparison.');
      } else {
        p.frame.className = 'frame out';
        p.frame.removeAttribute('role');
        p.frame.removeAttribute('aria-checked');
        p.frame.setAttribute('tabindex', '-1');
        p.mark.className = 'tag';
        p.mark.textContent = c.eligible.reason === 'stack' ? 'Stack' : 'Not drawn';
        p.host.setAttribute('title', leftOutText(c.eligible));
      }
    }
    for (const [card, p] of [...overlays]) if (!live.has(card)) dropPick(card, p);
  }

  // ---- picking and comparing -------------------------------------------------------------
  function pickFirst() {
    const next = new Map(picks);
    for (const c of firstOnPage(cardsNow().filter((x) => x.eligible.ok))) {
      if (next.size >= COMPARE_MAX) break;
      if (!next.has(c.listingId)) next.set(c.listingId, { item: c.item, resolved: c.resolved });
    }
    picks = next;
    message = '';
    refresh();
  }

  // A pick still on the page takes what the page knows now (a price that moved).
  function freshen(cards) {
    for (const c of cards) {
      if (c.eligible.ok && picks.has(c.listingId)) picks.set(c.listingId, { item: c.item, resolved: c.resolved });
    }
  }

  function compare() {
    if (!picks.size || view) return;
    const entries = [...picks].map(([listingId, p]) => ({ listingId, item: p.item, resolved: p.resolved }));
    view = openCompareView({
      doc: host.doc,
      win: host.win ?? host.doc.defaultView,
      entries,
      site: host.site ?? '',
      send: host.send,
      embed: host.embed ?? (() => Promise.resolve({ error: { code: 'lens_restarted' } })),
      returnFocus: ui?.go ?? null,
      onClose: () => { view = null; refresh(); ui?.go?.focus?.({ preventScroll: true }); },
    });
    refresh();
  }

  // ---- the hooks runtime.js calls ---------------------------------------------------------------
  function refresh() {
    if (!host) return;
    const listPage = host.listPage();
    // A list page with no cards (CSFloat's /search signed out, 17 October 2026:
    // a sign-in wall) offers nothing to pick, unless picks from another page
    // are waiting. hasCards is the runtime's count, read without a layout.
    const showFab = listPage && host.settings().compareButton !== false && (picks.size > 0 || host.hasCards?.() !== false);
    if (!listPage && picking) { picking = false; dropPicks(); }
    if (!showFab && !picking && !view) { dropUi(); dropPicks(); return; }
    // Not picking, the control is all there is: the cards are read only while
    // picking, since this runs after every scan of the page.
    if (!picking) { dropPicks(); renderControl([]); return; }
    const cards = cardsNow();
    freshen(cards);
    renderPicks(cards);
    renderControl(cards);
  }

  function show() {
    if (!host || !host.listPage()) return { ok: false, reason: 'not_a_list_page' };
    picking = true;
    message = '';
    warn = false;
    refresh();
    (picks.size ? ui?.go : ui?.first)?.focus?.({ preventScroll: true });
    return { ok: true };
  }

  function close() {
    picking = false;
    message = '';
    dropPicks();
    refresh();
    ui?.fab?.focus?.({ preventScroll: true });
  }

  // Escape stops picking, wherever focus is in the page, while no view or
  // window of ours is open (each of those takes its own Escape first).
  function onDocKey(e) {
    if (!picking || view || e.key !== 'Escape' || host?.doc?.querySelector?.('inspekt-lens-modal, inspekt-lens-hq-view')) return;
    e.stopPropagation?.();
    close();
  }

  function onResize() { place(); }

  function onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'compare-plan') view?.onMessage(msg);
  }

  /** A picture or a failure the background sent for some tiles: those named "cmp:..." go to the view. */
  function onTiles(ids, result) {
    for (const raw of ids) {
      const id = String(raw);
      if (parseTileSub(id)) view?.deliver(id, result);
    }
  }

  L.compare = {
    attach(h) {
      host = h;
      try { host.doc.addEventListener('keydown', onDocKey, true); } catch { /* none */ }
      try { resizeOn = host.win ?? host.doc.defaultView ?? null; resizeOn?.addEventListener('resize', onResize); } catch { resizeOn = null; }
      const st = globalThis.chrome?.storage;
      if (!st) { refresh(); return; }
      try { st.onChanged?.addListener(onStorage); } catch { /* none */ }
      // The first drawing waits for the stored place, so the control does not jump.
      loadPosition().catch(() => {}).finally(() => { if (host === h) refresh(); });
    },
    refresh,
    // A new key, or a background that went away with the view's questions and
    // tiles: the view asks again.
    replan() { view?.resume(); refresh(); },
    open: show,
    onMessage,
    onTiles,
    teardown() {
      picking = false;
      view?.close();
      view = null;
      dropPicks();
      dropUi();
      try { host?.doc.removeEventListener('keydown', onDocKey, true); } catch { /* none */ }
      try { resizeOn?.removeEventListener('resize', onResize); } catch { /* none */ }
      resizeOn = null;
      try { globalThis.chrome?.storage?.onChanged?.removeListener(onStorage); } catch { /* none */ }
      position = POSITION_DEFAULT;
      host = null;
    },
    // For a look from the devtools console in this extension's world.
    state: () => ({ picking, picks: [...picks.keys()], view: view ? view.state() : null, position }),
  };
}
