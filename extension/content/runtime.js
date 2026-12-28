// extension/content/runtime.js: the isolated-world half, shared by every site.
// Imported by content/isolated.js after content/adapter-api.js, content/swap.js,
// the site's adapter file and content/hq.js. The adapter says where the cards
// are; this does the rest:
//
//   - takes the items the MAIN-world tap posts (adapter-api.js "THE CHANNEL")
//   - asks the background which catalog item each listing is, once per listing
//   - watches the page with a MutationObserver and asks the adapter for its
//     cards after each burst of changes (120 ms debounce)
//   - watches each card with an IntersectionObserver and tells the background
//     which listings are on screen, so the queue renders those and cancels
//     the rest
//   - swaps a card's picture for the render when it arrives, and puts the
//     site's picture back exactly (content/swap.js) when the toggle goes off,
//     the view changes, the card is reused for another listing or leaves the
//     page
//   - puts one "3D" pill on each card and one on a listing's own page, in the
//     inspekt.gg look (content/theme.js), whose mark shows the card's render
//     on its way or failed while the grid is rendering
//   - opens the "View in 3D" window (content/modal.js) on a plain click of a
//     pill, when the popup says so and the background has answered; with no
//     key, or one the server refuses for the viewer, the window carries a free
//     pass (ext-free, 10 December 2026). Otherwise, and on a ctrl-, shift- or
//     middle-click, the pill is an ordinary link to the studio in a new tab
//   - puts a grade badge (lens-fade) on each card whose adapter names a place
//     for it (gradeMount, tradeit.gg alone): the fade percentage of a Fade and
//     a bar and figure for the float, from the background's answer about the
//     listing (lib/compare.js gradeOf). It needs no key and follows no setting
//   - beside the pill on a listing's own page, an "HQ" button (extension-tier)
//     that shows the item's front and back at 1200 x 630 in a window of its
//     own (content/hq.js), a <dialog> opened with showModal() as the 3D
//     window is
//   - hands the page's cards, in page order, to the Compare control on a list
//     page (extension-compare, content/compare.js), and the background's
//     answers and tiles to it, frames the 3D viewers its compare view opens,
//     and starts picking when the popup asks
//   - drops everything when an SPA navigation leaves the adapter's pages, or
//     the extension is reloaded under it
//
// A listing the catalog has no row for (a vanilla knife, a case, an agent, a
// sticker) gets no pill and keeps its picture.
//
// The background makes every request, with the secret key or the free pass, and sends the
// picture here as a data: URL; no message to this script carries the key.
//
// TIMING. For each page (reset on navigation, on a change of view and when
// renders are switched on) this logs, with the prefix [inspekt-lens timing]:
// each render shown (from the want to the picture on the card, and the
// network part the background measured), and the time from the first card
// asked for to the first render shown, to half and to all of the cards then
// in the viewport. The summary also goes to the background, for the popup.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.adapterFor || !L.swap || !L.theme || !L.modal || L.runtimeStarted) return;
  const adapter = L.adapterFor(location);
  if (!adapter) return;
  L.runtimeStarted = true;

  const SWAP = L.swap;
  const PILL_TAG = 'inspekt-lens-3d';
  const ITEMS_MAX = 5000;
  const IMAGES_MAX = 150;
  const RESOLVE_RETRY_MS = 15000;
  const RESOLVE_CHUNK = 200;
  const SCAN_DELAY_MS = 120;
  const VIEWS = ['front', 'hero', 'back'];
  // The events a card's own handlers listen for. Stopped at the pill so that
  // clicking it opens the 3D view and does not also open the listing.
  const STOP_EVENTS = ['click', 'auxclick', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown'];
  const RELEASE_EVENTS = ['mouseup', 'pointerup', 'touchend'];
  // The pill: the brand mark and INSPEKT 3D, near-black glass with a hairline,
  // the site's 3 px corner, and the accent on hover and focus. On a card while
  // the grid renders, the mark's facet pulses while the render is on its way
  // and turns red when it failed (data-state).
  //
  // What scrolling costs, measured on 5 October: the shadow is one small blur,
  // since a 12 px one on 40 pills repainted with every card CSFloat repaints.
  // The pulse is the one animation, and Chrome runs it on the main thread
  // (it would not composite it, reason "no visible change"): with 40 renders
  // pending it cost 140 to 190 ms of style recalculation in 8 s of
  // scrolling. So only a pill on a card in view pulses ('pending'); one
  // further off shows the facet dimmed and still ('waiting'). The mark is two
  // stacked <svg>s, brackets under facet, so the facet alone fades.
  const PILL_CSS = `
    a {
      display: inline-flex; align-items: center; gap: 5px;
      height: 20px; padding: 0 7px 0 5px; margin: 0;
      border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-1);
      background: var(--il-surface-glass-strong); color: var(--il-text-hi);
      font: 650 10px/1 var(--il-font-ui); letter-spacing: 0.07em; text-transform: uppercase;
      white-space: nowrap; text-decoration: none; cursor: pointer;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
      transition: border-color var(--il-t-fast), background var(--il-t-fast);
    }
    a:hover { border-color: var(--il-accent); background: rgba(13, 15, 20, 0.98); }
    a:focus-visible { outline: 2px solid var(--il-accent); outline-offset: 2px; }
    .mark { position: relative; display: block; width: 11px; height: 11px; flex: none; }
    .mark svg { position: absolute; inset: 0; width: 100%; height: 100%; }
    .brackets .mark-item, .brackets .mark-lit, .facet .mark-bracket { display: none; }
    .three { color: var(--il-accent-hot); }
    .ext { width: 9px; height: 9px; flex: none; margin-left: -1px; color: var(--il-text-dim); }
    .ext path { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: square; }
    a:hover .ext { color: var(--il-accent-hot); }
    .ext.off { display: none; }
    a.short .word { display: none; }
    a.compact { height: 18px; padding: 0 6px 0 4px; gap: 4px; font-size: 9.5px; }
    a.compact .mark { width: 10px; height: 10px; }
    a[data-state="pending"] .facet { animation: il-pulse 1.1s ease-in-out infinite; }
    a[data-state="waiting"] .facet { opacity: 0.45; }
    a[data-state="failed"] .facet path { fill: var(--il-danger); }
    @keyframes il-pulse { 50% { opacity: 0.25; } }
    @media (prefers-reduced-motion: reduce) {
      a[data-state="pending"] .facet { animation: none; opacity: 0.45; }
    }
  `;
  // The grade badge: the pill's glass, two short lines at most, right-aligned:
  // the pattern figure ('Fade 99.1%') and the float's bar (the skin's own
  // range, each exterior in its colour, a white mark at the float) with how
  // far into its exterior the float is ('FN top 32%'). It takes no clicks, so the
  // card under it stays the site's.
  const GRADE_TAG = 'inspekt-lens-grade';
  const GRADE_STYLE = 'all: initial; position: absolute; right: 6px; bottom: 6px; z-index: 3; display: block; line-height: 0; pointer-events: none;';
  const GRADE_CSS = `
    .g {
      display: flex; flex-direction: column; align-items: flex-end; gap: 2px;
      padding: 3px 5px; border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-1);
      background: var(--il-surface-glass-strong); color: var(--il-text-hi);
      font: 650 10px/12px var(--il-font-ui); font-variant-numeric: tabular-nums; white-space: nowrap;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
    }
    .float { display: flex; align-items: center; gap: 4px; color: var(--il-text-mid); }
    .bar { position: relative; display: block; width: 24px; height: 4px; border-radius: 2px; }
    .at { position: absolute; top: -2px; width: 2px; height: 8px; margin-left: -1px; border-radius: 1px; background: var(--il-text-hi); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6); }
  `;

  const items = new Map(); // listingId -> normalized item
  const resolved = new Map(); // listingId -> { catalogId, studioUrl }; catalogId null: not ours
  const resolveSent = new Map(); // listingId -> when we asked
  const pendingResolve = new Set();
  const images = new Map(); // listingId -> data: URL of the render, most recent last
  const failed = new Set(); // listingIds the queue gave up on, for this view
  const records = new Map(); // card element -> record
  const byListing = new Map(); // listingId -> Set of records
  const wanted = new Map(); // listingId -> the visibility the background last heard
  const wantAt = new Map(); // listingId -> performance.now() when its want went out
  const TIMING = '[inspekt-lens timing]';
  const freshTiming = () => ({ t0: 0, first: null, half: null, all: null, shown: new Set(), renders: [] });
  let timing = freshTiming();
  let timingTimer = 0;
  let settings = { renderGrid: false, viewIn3d: true, view3dOpens: 'modal', view: 'hero', hqButton: true, compareButton: true };
  const failReasons = new Map(); // listingId -> { status, code } the queue gave up with
  // The "View in 3D" window. embedReady is the background's word that it can
  // serve a window, with a key or on a free pass ('embed-ready'); embedWaits are
  // the frame URLs asked for and not answered yet ('embed', embedFor), by request
  // number.
  let embedReady = false;
  let modal = null;
  let embedSeq = 0;
  const embedWaits = new Map();
  // element the controls follow (or their mount) -> { listingId, pill, hq }; pill
  // and hq are each null when its setting is off
  const details = new Map();
  const byLink = L.makeItemIndex(); // an inspect link (its hex, or its asset key) -> listingId of the tap's item
  // Cards the page shows that no item of the tap matches by id, hex or alt key,
  // for the Compare picker to mark (card element -> { card, picture }), rebuilt every scan.
  let unmatched = new Map();
  // extension-tier: the HQ view open on this page, at most one: { listingId, view }
  // (content/hq.js open()).
  let hqOpen = null;
  const HQ_ID = /^hq:(front|back):(.+)$/; // the background's subscriber name for one side
  // An item's own view, a popup's large picture: the still at that box's size,
  // asked for as { detail: true } and named "detail:<listing id>" by the
  // background. picture element -> { picture, listingId, swap, contested }.
  const DETAIL_ID = /^detail:(.+)$/;
  const detailPics = new Map();
  const detailImages = new Map(); // listingId -> picture, while a view shows it
  const detailWanted = new Set(); // listingIds asked for and not answered
  const detailFailed = new Map(); // listingId the queue gave up on -> the code it gave
  let active = false;
  let dead = false;
  let port = null;
  let scanTimer = 0;
  let lastHref = location.href;
  let io = null;
  let mo = null;

  const isEl = (x) => x instanceof Element;
  const pagesOk = () => { try { return !!adapter.pages(new URL(location.href)); } catch { return false; } };
  const readSettings = (raw) => ({
    renderGrid: raw?.renderGrid === true,
    viewIn3d: typeof raw?.viewIn3d === 'boolean' ? raw.viewIn3d : true,
    view3dOpens: raw?.view3dOpens === 'tab' ? 'tab' : 'modal',
    view: VIEWS.includes(raw?.view) ? raw.view : 'hero',
    hqButton: typeof raw?.hqButton === 'boolean' ? raw.hqButton : true,
    compareButton: typeof raw?.compareButton === 'boolean' ? raw.compareButton : true,
  });
  const SETTING_NAMES = ['renderGrid', 'viewIn3d', 'view3dOpens', 'view', 'hqButton', 'compareButton'];
  // extension-compare: a page the Compare control is offered on, the adapter's
  // list pages (comparePages), while the runtime is active on it.
  const comparePage = () => {
    if (!active || typeof adapter.comparePages !== 'function') return false;
    try { return !!adapter.comparePages(new URL(location.href)); } catch { return false; }
  };

  // ---- the background ------------------------------------------------------------
  function ensurePort() {
    if (port) return port;
    if (!chrome.runtime?.id) { die(); return null; }
    try {
      port = chrome.runtime.connect({ name: 'inspekt-lens' });
    } catch {
      die();
      return null;
    }
    port.onMessage.addListener(onPortMessage);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      port = null;
      // The background went to sleep (it does after 30 s idle) or the
      // extension was reloaded. Its queue went with it, so every outstanding
      // want and question is asked again on the next scan.
      wanted.clear();
      detailWanted.clear();
      resolveSent.clear();
      // A window waiting for its frame's URL will not get it from this port.
      for (const m of embedWaits.values()) m.setError({ code: 'lens_restarted' });
      embedWaits.clear();
      if (!chrome.runtime?.id) { die(); return; }
      scheduleScan();
      // An open HQ view asks again too; a side it already shows is a cache hit.
      if (hqOpen) {
        const id = hqOpen.listingId;
        setTimeout(() => { if (hqOpen?.listingId === id) send({ type: 'hq', listingId: id, item: items.get(id) }); }, 0);
      }
      // So does an open Compare panel, whose question may have gone with it.
      setTimeout(() => L.compare?.replan(), 0);
    });
    return port;
  }

  function send(msg) {
    if (dead) return false;
    const p = ensurePort();
    if (!p) return false;
    try {
      p.postMessage(msg);
      return true;
    } catch {
      port = null;
      return false;
    }
  }

  function onPortMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'resolved' && Array.isArray(msg.results)) {
      for (const r of msg.results) {
        const id = String(r?.listingId ?? '');
        if (!id) continue;
        resolveSent.delete(id);
        resolved.set(id, {
          catalogId: typeof r.catalogId === 'string' ? r.catalogId : null,
          studioUrl: typeof r.studioUrl === 'string' && r.studioUrl.startsWith('https://inspekt.gg/') ? r.studioUrl : null,
          note: typeof r.note === 'string' ? r.note.slice(0, 400) : null,
          title: typeof r.title === 'string' ? r.title.slice(0, 200) : null,
          facts: Array.isArray(r.facts) ? r.facts.slice(0, 12) : [],
          grade: r.grade && typeof r.grade === 'object' ? r.grade : null,
        });
      }
      scheduleScan();
    } else if (msg.type === 'image' && Array.isArray(msg.listingIds)) {
      // A data: URL. A picture for a view we have moved off since asking is
      // dropped.
      const picture = typeof msg.dataUrl === 'string' && msg.dataUrl.startsWith('data:image/') ? msg.dataUrl : null;
      // An HQ side goes to the open view, whatever the grid's view setting is,
      // and a compare tile to the compare view.
      const result = picture ? { src: picture } : { reason: { status: 0, code: 'not_an_image' } };
      toHq(msg.listingIds, result);
      L.compare?.onTiles(msg.listingIds, result);
      if (msg.view !== settings.view || !picture) return;
      for (const raw of msg.listingIds) {
        const id = String(raw);
        const detail = DETAIL_ID.exec(id);
        if (detail) {
          if (!detailWanted.delete(detail[1])) continue;
          detailImages.set(detail[1], picture);
          for (const h of detailPics.values()) if (h.listingId === detail[1] && !h.contested) showRender(h, picture);
          continue;
        }
        if (HQ_ID.test(id)) continue;
        if (!wanted.has(id)) continue;
        wanted.delete(id);
        images.delete(id);
        images.set(id, picture);
        for (const r of byListing.get(id) ?? []) refresh(r);
        if ([...(byListing.get(id) ?? [])].some((r) => r.swap?.ours)) timingShown(id, msg);
      }
      while (images.size > IMAGES_MAX) images.delete(images.keys().next().value);
    } else if (msg.type === 'compare-plan') {
      L.compare?.onMessage(msg);
    } else if (msg.type === 'failed' && Array.isArray(msg.listingIds)) {
      const reason = msg.reason && typeof msg.reason === 'object' ? msg.reason : null;
      toHq(msg.listingIds, { reason });
      L.compare?.onTiles(msg.listingIds, { reason });
      if (reason?.code === 'ip_daily_limit' && Number.isFinite(reason.until)) askAgainAt(reason.until);
      for (const raw of msg.listingIds) {
        const id = String(raw);
        const detail = DETAIL_ID.exec(id);
        if (detail) {
          if (detailWanted.delete(detail[1])) detailFailed.set(detail[1], reason?.code);
          continue;
        }
        if (!wanted.has(id)) continue;
        wanted.delete(id);
        failed.add(id);
        if (reason) failReasons.set(id, { status: reason.status ?? null, code: reason.code ?? null });
        for (const r of byListing.get(id) ?? []) refreshPillState(r);
      }
    } else if (msg.type === 'embed-ready') {
      const next = msg.ready === true;
      if (next !== embedReady) { embedReady = next; refreshPillModes(); }
      askAgain();
    } else if (msg.type === 'embed') {
      const m = embedWaits.get(msg.req);
      if (!m) return;
      embedWaits.delete(msg.req);
      if (typeof msg.url === 'string') m.setSrc(msg.url, msg.free === true);
      else m.setError(msg.error && typeof msg.error === 'object' ? msg.error : { code: '' });
    }
  }

  // ---- the HQ view (extension-tier) ---------------------------------------------------
  // The background names each side's subscriber "hq:<view>:<listing id>", so a
  // picture or a failure for one is told apart from the grid's.
  function toHq(ids, result) {
    if (!hqOpen) return;
    for (const raw of ids) {
      const m = HQ_ID.exec(String(raw));
      if (m && m[2] === hqOpen.listingId) hqOpen.view.set(m[1], result);
    }
  }

  function openHq(id, opener = null) {
    closeHq();
    modal?.close();
    const item = items.get(id);
    const res = resolved.get(id);
    if (!item || !res?.catalogId || !L.hq) return;
    const view = L.hq.open({
      doc: document,
      win: window,
      // The 3D window's header (background.js 'resolved'): the name and facts.
      title: res.title || item.marketHashName || 'This item',
      facts: res.facts ?? [],
      studioUrl: res.studioUrl,
      returnFocus: opener,
      // Closing hands both sides back: a side still rendering is cancelled.
      onClose: () => {
        if (hqOpen?.view !== view) return;
        hqOpen = null;
        send({ type: 'hq-close', listingId: id });
      },
    });
    hqOpen = { listingId: id, view };
    if (!send({ type: 'hq', listingId: id, item })) {
      for (const v of L.hq.VIEWS) view.set(v, { reason: { status: 0, code: 'extension_reloaded' } });
    }
  }

  function closeHq() {
    if (hqOpen) hqOpen.view.close();
  }

  function askResolve(id) {
    const at = resolveSent.get(id);
    if (at && Date.now() - at < RESOLVE_RETRY_MS) return;
    pendingResolve.add(id);
  }

  function flushResolves() {
    if (!pendingResolve.size) return;
    const list = [...pendingResolve].map((id) => items.get(id)).filter(Boolean);
    pendingResolve.clear();
    for (let i = 0; i < list.length; i += RESOLVE_CHUNK) {
      const chunk = list.slice(i, i + RESOLVE_CHUNK);
      if (!send({ type: 'resolve', items: chunk })) return;
      const now = Date.now();
      for (const it of chunk) resolveSent.set(it.listingId, now);
    }
  }

  // The visibility of a listing is that of its most visible card. A want goes
  // out the first time one is on screen; after that only changes are sent.
  function syncVisibility(id) {
    const set = byListing.get(id);
    if (!set || !settings.renderGrid || images.has(id) || failed.has(id)) return;
    const res = resolved.get(id);
    if (!res || !res.catalogId) return;
    let shown = null;
    for (const r of set) if (r.visible && r.takesRender && !r.contested && r.picture?.isConnected) { shown = r; break; }
    const prev = wanted.get(id);
    if (prev === undefined) {
      if (!shown) return;
      const rect = shown.picture.getBoundingClientRect();
      const box = { w: rect.width, h: rect.height, dpr: window.devicePixelRatio || 1 };
      // The view rides along so a want never uses a view the background has
      // not heard about yet.
      if (send({ type: 'want', listingId: id, item: items.get(id), box, view: settings.view })) {
        wanted.set(id, true);
        const now = performance.now();
        if (!wantAt.has(id)) wantAt.set(id, now);
        if (!timing.t0) timing.t0 = now;
      }
    } else if (prev !== !!shown) {
      if (send({ type: 'visible', listingId: id, visible: !!shown })) wanted.set(id, !!shown);
    }
  }

  function release(ids) {
    const list = ids.filter((id) => wanted.has(id));
    for (const id of list) { wanted.delete(id); wantAt.delete(id); }
    if (list.length) send({ type: 'release', listingIds: list });
  }

  // ---- the pill ---------------------------------------------------------------------
  // Escape goes on to the page: with focus on a pill in a site's own dialog
  // (CSFloat's listing), Escape still closes that dialog.
  function stop(e) { if (e.type !== 'keydown' || e.key !== 'Escape') e.stopPropagation(); }

  // What a plain click on a pill does now: open the window, or the studio in
  // a tab.
  const pillMode = () => (settings.view3dOpens === 'modal' && embedReady ? 'modal' : 'tab');

  function pillTitle(pill) {
    const lead = pillMode() === 'modal'
      ? 'View in 3D. Ctrl-click opens it on inspekt.gg in a new tab.'
      : 'View in 3D on inspekt.gg';
    const state = pill.state === 'pending' || pill.state === 'waiting' ? "Rendering this item's picture."
      : pill.state === 'failed' ? `The render failed (${pill.reason || 'no answer'}).` : '';
    return [lead, state, pill.note ? `${pill.note}.` : ''].filter(Boolean).join(' ');
  }

  // overlay: absolute in a picture's top-left corner; inline: after a
  // line's text; line-end: absolute at the right end of a text line, compact;
  // corner: absolute in a tile's top right corner, shown by content/tile-corner.css.
  // An item's own view takes its controls in one box (scanDetail).
  const BOX_TAG = 'inspekt-lens-controls';
  const BOX_STYLE = 'all: initial; display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; align-self: center; margin: 0 0 0 8px; line-height: 0;';
  const HOST_STYLE = {
    overlay: 'all: initial; position: absolute; top: 6px; left: 6px; z-index: 3; display: block; line-height: 0;',
    inline: 'all: initial; display: inline-block; vertical-align: middle; align-self: center; margin: 0 0 0 8px; line-height: 0;',
    'line-end': 'all: initial; position: absolute; top: 0; right: 0; z-index: 3; display: block; line-height: 0;',
    corner: 'all: initial; position: absolute; top: 1px; inset-inline-end: 1px; z-index: 21; display: block; line-height: 0;',
  };

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // The arrow a pill shows while it opens a tab.
  function arrow() {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'ext');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M4 12L12 4M5.5 4H12V10.5');
    s.appendChild(p);
    return s;
  }

  function makePill(url, placement, note, listingId) {
    const host = document.createElement(PILL_TAG);
    host.setAttribute('style', HOST_STYLE[placement] ?? HOST_STYLE.inline);
    // Closed, so the page's own scripts and stylesheets cannot reach inside.
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = L.theme.TOKENS_CSS + PILL_CSS;
    const a = document.createElement('a');
    // "Inspekt" because CSFloat has a 3D button of its own.
    const word = document.createElement('span');
    word.className = 'word';
    word.textContent = 'Inspekt';
    const three = document.createElement('span');
    three.className = 'three';
    three.textContent = '3D';
    const ext = arrow();
    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.append(L.theme.mark(document, 'brackets'), L.theme.mark(document, 'facet'));
    a.append(mark, word, three, ext);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    // Compact on a card, where it shares a corner or a line with the site's text.
    if (placement !== 'inline') a.className = labelClass(placement === 'corner');
    if (placement === 'corner') a.draggable = false;
    root.append(style, a);
    // Steam ends a tile's drag on a release event that reaches the document.
    for (const t of STOP_EVENTS) if (placement !== 'corner' || !RELEASE_EVENTS.includes(t)) host.addEventListener(t, stop);
    const pill = { host, a, ext, url, note: note ?? null, placement, listingId, state: '', reason: '' };
    // A plain left click opens the window; any other click is the link's own.
    a.addEventListener('click', (e) => {
      if (pillMode() !== 'modal' || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openWindow(pill);
    });
    applyPillMode(pill);
    return pill;
  }

  function applyPillMode(pill) {
    const inPage = pillMode() === 'modal';
    pill.ext.setAttribute('class', inPage ? 'ext off' : 'ext');
    pill.a.setAttribute('aria-label', inPage ? 'View this item in 3D' : 'View this item in 3D on inspekt.gg, in a new tab');
    pill.a.title = pillTitle(pill);
  }

  function updatePill(pill, url, note, listingId) {
    if (pill.url !== url) { pill.a.href = url; pill.url = url; }
    if (listingId !== undefined) pill.listingId = listingId;
    if (pill.note !== (note ?? null)) { pill.note = note ?? null; pill.a.title = pillTitle(pill); }
  }

  const HELD_BACK = new Set(['no_key', 'ip_daily_limit']);
  const heldBack = (id) => HELD_BACK.has(failReasons.get(id)?.code);
  let dayTimer = 0;

  function askAgain() {
    const ids = [...failed].filter(heldBack);
    const detailIds = [...detailFailed.keys()].filter((id) => HELD_BACK.has(detailFailed.get(id)));
    if (!ids.length && !detailIds.length) return;
    for (const id of ids) { failed.delete(id); failReasons.delete(id); }
    for (const id of detailIds) detailFailed.delete(id);
    scheduleScan();
  }

  function askAgainAt(until) {
    clearTimeout(dayTimer);
    dayTimer = setTimeout(askAgain, Math.max(0, until - Date.now()));
  }

  // The render state a card's pill shows: '' (nothing to say), 'pending' (asked
  // for, not here yet), 'failed' (the queue gave up), 'done'.
  // 'pending' pulses, so it is kept to a card in view (r.visible, the
  // IntersectionObserver's, 200 px beyond the viewport); 'waiting' is the
  // same state held still.
  function renderState(r) {
    const id = r.listingId;
    if (!settings.renderGrid) return '';
    if (failed.has(id)) return heldBack(id) ? '' : 'failed';
    if (images.has(id)) return 'done';
    if (!wanted.has(id)) return '';
    return r.visible ? 'pending' : 'waiting';
  }

  function refreshPillState(r) {
    const pill = r.pill;
    if (!pill) return;
    const state = renderState(r);
    const why = failReasons.get(r.listingId);
    const reason = state === 'failed' && why ? [why.status || 'network', why.code].filter(Boolean).join(' ') : '';
    if (pill.state === state && pill.reason === reason) return;
    pill.state = state;
    pill.reason = reason;
    if (state) pill.a.setAttribute('data-state', state); else pill.a.removeAttribute('data-state');
    pill.a.title = pillTitle(pill);
  }

  // The window or the tab: every pill's arrow, label and title, and the
  // line-end pills placed again, since the arrow changes their width (the
  // sizes are kept per mode, see lineSizes).
  function refreshPillModes() {
    const lines = [];
    for (const r of records.values()) {
      if (!r.pill) continue;
      applyPillMode(r.pill);
      if (r.pill.placement === 'line-end') lines.push(r);
    }
    for (const held of details.values()) applyPillMode(held.pill);
    placeLines(lines);
  }

  // ---- the "View in 3D" window ----------------------------------------------------------
  function openWindow(pill) {
    const id = pill.listingId;
    const res = resolved.get(id);
    const item = items.get(id);
    modal?.close();
    closeHq();
    // ext-steam: where the page's own policy may refuse the frame
    // (sites/steam.js), the extension page the window moves it into. getURL
    // can throw once the extension has been reloaded under this page (not
    // measured); the window then opens without it, as on the four markets,
    // and embedFor below finds the extension gone.
    let frameHost = null;
    if (adapter.frameFallback === 'extension-page') {
      try { frameHost = chrome.runtime.getURL('content/frame-host.html'); } catch { /* reloaded */ }
    }
    const m = L.modal.open({
      doc: document,
      win: window,
      title: res?.title || item?.marketHashName || 'This item',
      facts: res?.facts ?? [],
      studioUrl: pill.url,
      site: location.origin,
      returnFocus: pill.a,
      onClose: () => { if (modal === m) modal = null; },
      // A refusal the window can get past (content/modal.js askAgain): the
      // background answers with the next URL, a free pass or a fresh token, or
      // with the reason.
      retry: (how) => embedFor(item, settings.view, how),
      frameHost,
    });
    modal = m;
    // The background builds the frame's URL with the key, or with a free pass
    // (background.js 'embed', mode 'window'); the window shows its loading
    // veil until then. This is the one place a frame's URL reaches modal.js
    // setSrc from the background.
    embedFor(item, settings.view, { mode: 'window' }).then((r) => ('url' in r ? m.setSrc(r.url, r.free) : m.setError(r.error)));
  }

  // A frame URL for the 3D window and the compare view's 3D viewers
  // (content/compare-view.js): -> Promise of { url, free } or { error }. `how`
  // is the single-item window's: { mode: 'window' | 'free', fresh? }
  // (background.js embedCredential). The compare view passes none, so its
  // viewers, which are sent commands a free frame ignores, never get a pass.
  function embedFor(item, view, how) {
    return new Promise((resolve) => {
      const req = ++embedSeq;
      embedWaits.set(req, { setSrc: (url, free) => resolve({ url, free }), setError: (error) => resolve({ error }) });
      if (!item || !send({ type: 'embed', req, item, view, ...how })) {
        embedWaits.delete(req);
        resolve({ error: { code: item ? 'lens_restarted' : 'not_in_catalog' } });
      }
    });
  }

  const pillPlaced = (r) => (r.pill.placement === 'line-end'
    ? r.pill.host.parentNode === r.linkMount.parentElement && r.pill.host.previousSibling === r.linkMount
    : r.pill.host.parentNode === r.linkMount);

  const cornerBox = (tile) => [tile, tile.parentElement, tile.parentElement?.parentElement]
    .find((el) => el && getComputedStyle(el).position !== 'static') ?? null;

  function ensurePill(r, res) {
    const mount = r.linkMount;
    const url = res.studioUrl;
    if (!url || !mount || !mount.isConnected) return;
    const placement = r.linkPlacement;
    if (r.pill && r.pill.placement === placement && pillPlaced(r)) {
      updatePill(r.pill, url, res.note, r.listingId);
      refreshPillState(r);
      // Placed already: again only when the line's text changed (reading
      // textContent costs no layout). A change of size is lineResize's.
      if (placement === 'line-end' && r.lineText !== mount.textContent) toPlace.add(r);
      return;
    }
    removePill(r);
    // An overlay pill sits absolute in the mount's top-left corner and a
    // line-end pill absolute beside the mount, so the box they are placed in
    // has to be a containing block. A static one is made relative, and its
    // style attribute is put back when the pill goes. An inline pill follows
    // the mount's text and needs nothing.
    const box = placement === 'line-end' ? mount.parentElement : placement === 'corner' ? cornerBox(mount) : mount;
    if (!box) return;
    if (placement !== 'inline' && getComputedStyle(box).position === 'static') {
      r.mountStyle = { el: box, style: box.getAttribute('style') };
      box.style.position = 'relative';
    }
    r.pill = makePill(url, placement, res.note, r.listingId);
    refreshPillState(r);
    if (placement === 'line-end') {
      mount.after(r.pill.host);
      r.lineStyle = { el: mount, style: mount.getAttribute('style'), margin: parseFloat(getComputedStyle(mount).marginRight) || 0, added: 0 };
      lineBoxes.set(box, r);
      lineResize?.observe(box);
      toPlace.add(r);
    } else {
      mount.appendChild(r.pill.host);
    }
  }

  // An overlay pill on a card whose site draws a tag in the same corner goes
  // under the tag (the adapter's `avoid`, adapter-api.js pillTop). Read from the
  // layout every scan, since a tag can arrive after the card; written only when
  // the place changes.
  function clearOfTags(r) {
    const pill = r.pill;
    if (!pill || pill.placement !== 'overlay' || !r.avoid?.length || !r.linkMount?.isConnected) return;
    const size = pill.host.getBoundingClientRect();
    if (!(size.width > 0)) return;
    const top = `${L.pillTop(r.linkMount.getBoundingClientRect(), size, r.avoid.map((t) => t.getBoundingClientRect()))}px`;
    if (pill.host.style.top !== top) pill.host.style.setProperty('top', top);
  }

  // ---- the grade badge (lens-fade) ------------------------------------------------------
  function makeGrade(grade) {
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      e.className = cls;
      if (text) e.textContent = text;
      return e;
    };
    const host = document.createElement(GRADE_TAG);
    host.setAttribute('style', GRADE_STYLE);
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = L.theme.TOKENS_CSS + GRADE_CSS;
    const box = el('div', 'g');
    if (grade.pattern) {
      const p = el('div', 'pattern', grade.pattern);
      if (grade.patternTitle) p.setAttribute('title', grade.patternTitle);
      box.append(p);
    }
    const f = grade.float;
    if (f) {
      const bar = el('span', 'bar');
      bar.style.setProperty('background', f.bar);
      const at = el('span', 'at');
      at.style.setProperty('left', `${f.at}%`);
      bar.append(at);
      const line = el('div', 'float');
      line.append(bar, el('span', 'top', f.text));
      box.append(line);
    }
    root.append(style, box);
    return host;
  }

  // One badge per card, made again only when the background's answer changes.
  // A stack has no one seed or float, so it gets none. tradeit.gg opens a card
  // while the pointer or the focus is in it (its text slides up 40 px in 0.2 s,
  // its picture shrinks and its buttons show; live store, 6 December 2026), so
  // the badge hides while the card is open and is placed again GRADE_SETTLE_MS
  // after the pointer and the focus have both left, once the card is back.
  const GRADE_SETTLE_MS = 250;
  const GRADE_HOLD = { pointerenter: 'hold', focusin: 'hold', pointerleave: 'settle', focusout: 'settle' };
  function ensureGrade(r, res) {
    const grade = r.stacked || !r.gradeMount?.isConnected ? null : res.grade;
    if (r.grade && r.grade.of === grade && r.grade.host.parentNode === r.gradeMount) return;
    removeGrade(r);
    if (!grade) return;
    const card = r.card;
    const g = { of: grade, host: makeGrade(grade), held: false, timer: 0 };
    const open = () => Boolean(card.matches?.(':hover, :focus-within'));
    const on = {
      hold() { clearTimeout(g.timer); g.held = true; g.host.style.setProperty('visibility', 'hidden'); },
      settle() {
        clearTimeout(g.timer);
        g.timer = setTimeout(() => {
          if (open()) return;
          g.held = false;
          placeGrade(records.get(card) ?? r);
          g.host.style.setProperty('visibility', 'visible');
        }, GRADE_SETTLE_MS);
      },
    };
    for (const [type, fn] of Object.entries(GRADE_HOLD)) card.addEventListener?.(type, on[fn]);
    g.off = () => { clearTimeout(g.timer); for (const [type, fn] of Object.entries(GRADE_HOLD)) card.removeEventListener?.(type, on[fn]); };
    r.grade = g;
    r.gradeMount.append(g.host);
    if (open()) on.hold();
  }

  // At the mount's bottom right, just above the site's text and clear of its
  // stickers (adapter-api.js gradeSpot). Written only when the place changes.
  // A sticker still loading has no height yet (tradeit.gg's load lazily): the
  // badge is placed again when it arrives.
  const gradeWaits = new WeakSet();
  function placeGrade(r) {
    const host = r.grade?.host;
    if (!host || r.grade.held) return;
    for (const t of r.gradeAvoid ?? []) {
      if (t.complete !== false || gradeWaits.has(t)) continue;
      gradeWaits.add(t);
      t.addEventListener?.('load', () => { gradeWaits.delete(t); const now = records.get(r.card); if (now) placeGrade(now); }, { once: true });
    }
    const size = host.getBoundingClientRect();
    if (!(size.width > 0)) return;
    const at = L.gradeSpot(r.gradeMount.getBoundingClientRect(), size, r.gradeAbove?.getBoundingClientRect() ?? null,
      (r.gradeAvoid ?? []).map((t) => t.getBoundingClientRect()));
    for (const k of ['right', 'bottom']) if (host.style[k] !== `${at[k]}px`) host.style.setProperty(k, `${at[k]}px`);
  }

  function removeGrade(r) {
    if (r.grade) { r.grade.off(); r.grade.host.remove(); r.grade = null; }
  }

  // A line-end pill: at the right end of its line, centred on it. The line
  // gives up the pill's width (plus 6 px) through margin-right, so its own
  // overflow clip and ellipsis end before the pill and no text can run under
  // it; padding would not do, because overflow clips at the padding edge. The
  // label is the full one (INSPEKT 3D) when it fits beside the line's text and
  // the short one (3D, class "short") when it does not, so the line loses as
  // little text as it can.
  //
  // Placed when the pill is made, when the line's text changes, when the box
  // holding it changes size (lineResize) and when the arrow comes or goes; not
  // on every scan. On 5 October CSFloat's countdowns set off a scan about once
  // a second, and placing all 40 pills each time, a read after a write per
  // card, forced a layout per card: 67 to 143 ms a scan while scrolling. Now a
  // batch is placed in two passes, every read and then every write
  // (placeLines), which costs one layout however many cards it holds.
  const lineBoxes = new WeakMap(); // box holding a line-end pill -> record
  const toPlace = new Set(); // records whose line-end pill a scan places
  const lineResize = typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => {
      placeLines(entries.map((e) => lineBoxes.get(e.target)).filter(Boolean));
    })
    : null;
  // The two labels' boxes, by what a click does ([full, short]): every compact
  // pill has the same, so they are measured on one pill, once.
  const lineSizes = new Map();

  function textRight(el) {
    let right = -Infinity;
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const q of range.getClientRects()) if (q.width > 0) right = Math.max(right, q.right);
    }
    return right;
  }

  const labelClass = (short) => (short ? 'compact short' : 'compact');

  function labelSizes(pill) {
    const mode = pillMode();
    let sizes = lineSizes.get(mode);
    if (sizes) return sizes;
    sizes = [false, true].map((short) => {
      pill.a.className = labelClass(short);
      const b = pill.host.getBoundingClientRect();
      return { width: b.width, height: b.height };
    });
    // A pill on a line that is not drawn measures 0: not kept.
    if (sizes[0].width > 0) lineSizes.set(mode, sizes);
    return sizes[0].width > 0 ? sizes : null;
  }

  function placeLines(list) {
    const todo = list.filter((r) => r?.pill?.placement === 'line-end' && r.pill.host.isConnected && r.linkMount?.parentElement);
    if (!todo.length) return;
    const sizes = labelSizes(todo[0].pill);
    if (!sizes) return;
    // Every read first: where each line would end without us, where its text
    // ends, and where its box is.
    const plans = todo.map((r) => {
      const line = r.linkMount;
      const parent = line.parentElement;
      const lineRight = line.getBoundingClientRect().right + r.lineStyle.added;
      const textEnd = textRight(line);
      const room = Number.isFinite(textEnd) ? lineRight - textEnd : Infinity;
      const short = !(room >= sizes[0].width + 6);
      const size = sizes[short ? 1 : 0];
      const pr = parent.getBoundingClientRect();
      return {
        r,
        short,
        added: Math.ceil(size.width + 6),
        right: Math.max(0, Math.round(pr.left + parent.clientLeft + parent.clientWidth - lineRight)),
        top: Math.round(line.offsetTop + (line.offsetHeight - size.height) / 2),
        text: line.textContent,
      };
    });
    // Then every write.
    for (const { r, short, added, right, top, text } of plans) {
      const { a, host } = r.pill;
      if (a.className !== labelClass(short)) a.className = labelClass(short);
      const margin = `margin-right: ${r.lineStyle.margin + added}px;`;
      const want = r.lineStyle.style ? `${r.lineStyle.style.replace(/;?\s*$/, ';')} ${margin}` : margin;
      if (r.linkMount.getAttribute('style') !== want) r.linkMount.setAttribute('style', want);
      r.lineStyle.added = added;
      if (host.style.top !== `${top}px`) host.style.setProperty('top', `${top}px`);
      if (host.style.right !== `${right}px`) host.style.setProperty('right', `${right}px`);
      r.lineText = text;
    }
  }

  function removePill(r) {
    if (r.pill?.placement === 'line-end') {
      const box = r.linkMount?.parentElement;
      if (box && lineBoxes.get(box) === r) { lineBoxes.delete(box); lineResize?.unobserve(box); }
    }
    toPlace.delete(r);
    if (r.pill) { r.pill.host.remove(); r.pill = null; }
    for (const k of ['mountStyle', 'lineStyle']) {
      if (!r[k]) continue;
      const { el, style } = r[k];
      if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style);
      r[k] = null;
    }
  }

  // ---- the picture ---------------------------------------------------------------------
  // r is a card's record or a view's { picture, swap, contested }.
  function showRender(r, dataUrl) {
    const el = r.picture;
    if (!el || !el.isConnected) return;
    const live = r.swap && r.swap.el === el && r.swap.ours ? r.swap : null;
    if (live) {
      if (SWAP.intact(live)) return;
      // The site wrote its own picture back over ours.
      if (!SWAP.adopt(live)) {
        SWAP.restore(live);
        r.swap = null;
        r.contested = true;
        return;
      }
    }
    // Where the box is held, ours waits for one: the site's picture has none
    // while it loads (the page is scanned again when it has) or while the site
    // hides it (a tile on another inventory page: shown when it is on screen).
    const box = live ? null : heldBox(el);
    if (!live && adapter.pictureHold === true && (loadingHeld(el) || !box)) return;
    r.swap = SWAP.apply(el, dataUrl, live, { fit: L.pictureFitOf(adapter), box });
  }

  // For an adapter that holds the box (pictureHold): the size the site's
  // picture has now, before ours goes in. Null for a picture with no box yet.
  function heldBox(el) {
    if (adapter.pictureHold !== true) return null;
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0 ? { w: b.width, h: b.height } : null;
  }

  // For the same adapter: true while the site's <img> is still loading. Its
  // size is its picture's, so it has no box yet, and its arrival is no change
  // to the page: the page is scanned again when it loads or fails.
  const loadWaits = new WeakSet();
  function loadingHeld(el) {
    if (adapter.pictureHold !== true || el.complete !== false) return false;
    if (!loadWaits.has(el)) {
      loadWaits.add(el);
      const done = () => { loadWaits.delete(el); scheduleScan(); };
      for (const type of ['load', 'error']) el.addEventListener?.(type, done, { once: true });
    }
    return true;
  }

  // ---- timing ----------------------------------------------------------------------------
  // The listings with a render to show whose card is inside the viewport now.
  function inViewport() {
    const out = new Set();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const r of records.values()) {
      if (!resolved.get(r.listingId)?.catalogId || !r.card.isConnected) continue;
      const b = r.card.getBoundingClientRect();
      if (b.bottom > 0 && b.right > 0 && b.top < vh && b.left < vw && b.width > 0) out.add(r.listingId);
    }
    return out;
  }

  function logTiming(data) {
    try { console.log(TIMING, JSON.stringify({ page: location.pathname, ...data })); } catch { /* ignore */ }
  }

  function timingShown(id, msg) {
    if (timing.shown.has(id)) return;
    const now = performance.now();
    timing.shown.add(id);
    const asked = wantAt.get(id);
    wantAt.delete(id);
    const entry = {
      listingId: id.length > 40 ? `${id.slice(0, 40)}...` : id,
      ms: asked ? Math.round(now - asked) : null,
      fetchMs: Number.isFinite(msg.ms) ? Math.round(msg.ms) : null,
      fromCache: msg.fromCache === true,
    };
    if (timing.renders.length < 1000) timing.renders.push(entry);
    logTiming({ event: 'render', ...entry });
    const visible = inViewport();
    let shown = 0;
    for (const v of visible) if (timing.shown.has(v)) shown++;
    const since = timing.t0 ? Math.round(now - timing.t0) : null;
    const mark = (key) => { timing[key] = since; logTiming({ event: key, ms: since, shown, visible: visible.size }); };
    if (timing.first === null) mark('first');
    if (timing.half === null && visible.size && shown >= Math.ceil(visible.size / 2)) mark('half');
    if (timing.all === null && visible.size && shown >= visible.size) mark('all');
    if (!timingTimer) timingTimer = setTimeout(sendTiming, 500);
  }

  const median = (xs) => {
    const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null;
  };

  function sendTiming() {
    timingTimer = 0;
    send({
      type: 'timing',
      summary: {
        page: location.pathname,
        first: timing.first,
        half: timing.half,
        all: timing.all,
        renders: timing.renders.length,
        fromCache: timing.renders.filter((r) => r.fromCache).length,
        medianMs: median(timing.renders.map((r) => r.ms)),
        medianFetchMs: median(timing.renders.filter((r) => !r.fromCache).map((r) => r.fetchMs)),
        visible: inViewport().size,
      },
    });
  }

  function resetTiming() {
    timing = freshTiming();
    wantAt.clear();
  }

  function restorePicture(r) {
    if (r.swap?.ours) SWAP.restore(r.swap);
    r.swap = null;
  }

  // ---- cards ------------------------------------------------------------------------------
  function addRecord(card, id) {
    const r = { card, listingId: id, picture: null, linkMount: null, visible: false, swap: null, pill: null, grade: null, mountStyle: null, contested: false };
    records.set(card, r);
    if (!byListing.has(id)) byListing.set(id, new Set());
    byListing.get(id).add(r);
    io?.observe(card);
    return r;
  }

  function dropRecord(r) {
    records.delete(r.card);
    io?.unobserve(r.card);
    restorePicture(r);
    removePill(r);
    removeGrade(r);
    const set = byListing.get(r.listingId);
    if (!set) return;
    set.delete(r);
    if (set.size === 0) { byListing.delete(r.listingId); release([r.listingId]); } else syncVisibility(r.listingId);
  }

  function refresh(r) {
    if (!items.has(r.listingId)) return; // the tap has not seen this listing yet
    const res = resolved.get(r.listingId);
    if (res === undefined) { askResolve(r.listingId); return; }
    if (!res.catalogId) { restorePicture(r); removePill(r); removeGrade(r); return; }
    ensureGrade(r, res);
    placeGrade(r);
    if (settings.viewIn3d && r.linkPlacement !== 'none') { ensurePill(r, res); clearOfTags(r); } else removePill(r);
    if (!settings.renderGrid || r.contested) { restorePicture(r); refreshPillState(r); return; }
    const dataUrl = images.get(r.listingId);
    if (dataUrl) showRender(r, dataUrl);
    else syncVisibility(r.listingId);
    refreshPillState(r);
  }

  function scanDetail() {
    let got = null;
    try { got = adapter.detailMount(document); } catch { got = null; }
    const list = Array.isArray(got) ? got : got ? [got] : [];
    scanDetailPictures(list);
    const seen = new Set();
    for (const d of list) {
      if (!d || !isEl(d.mount)) continue;
      const anchor = isEl(d.after) && d.after.parentNode === d.mount ? d.after : null;
      const at = anchor ?? d.mount;
      const id = idFor(d.listingId, d.inspectLink);
      if (!id || seen.has(at)) continue;
      seen.add(at);
      const res = items.has(id) ? resolved.get(id) : undefined;
      if (items.has(id) && res === undefined) askResolve(id);
      const held = details.get(at);
      // Two controls, each behind its own setting: the Inspekt 3D link and,
      // after it, the HQ button (extension-tier, content/hq.js).
      const want3d = settings.viewIn3d;
      const wantHq = settings.hqButton && Boolean(L.hq);
      if (!res || !res.catalogId || !res.studioUrl || (!want3d && !wantHq)) { if (held) dropDetail(at, held); continue; }
      const placed = held && held.listingId === id && Boolean(held.pill) === want3d && Boolean(held.hq) === wantHq
        && held.box.parentNode === d.mount && (!anchor || anchor.nextSibling === held.box);
      if (placed) { if (held.pill) updatePill(held.pill, res.studioUrl, res.note, id); continue; }
      if (held) dropDetail(at, held);
      const pill = want3d ? makePill(res.studioUrl, 'inline', res.note, id) : null;
      const hq = wantHq ? L.hq.button(document, (b) => openHq(id, b)) : null;
      // Beside the HQ button the 3D button is its short form ("3D"), and the
      // two sit in one box, one item wherever the adapter puts it, 4 px apart.
      // CSFloat and tradeit.gg put the box on a line of its own (17 October
      // 2026): on the sites' own lines the two cut CSFloat's Similar and
      // FloatDB and tradeit.gg's Add To Cart.
      if (pill && hq) pill.a.className = 'short';
      const box = document.createElement(BOX_TAG);
      box.setAttribute('style', BOX_STYLE);
      for (const h of [pill?.host, hq].filter(Boolean)) { h.style.margin = '0'; box.append(h); }
      if (anchor) anchor.after(box); else d.mount.append(box);
      details.set(at, { listingId: id, pill, hq, box });
    }
    for (const [at, held] of [...details]) if (!seen.has(at)) dropDetail(at, held);
  }

  // A view's large picture (an entry's `picture`): asked for once at the size of
  // its box, shown when it comes, and given back when the entry is gone from the
  // next call or has no box, when the item in the view changes, or when the
  // setting goes off.
  function scanDetailPictures(list) {
    const seen = new Set();
    if (settings.renderGrid) {
      for (const d of list) {
        if (!d || !isEl(d.picture) || !d.picture.isConnected) continue;
        const id = idFor(d.listingId, d.inspectLink);
        if (!id || !items.has(id) || !resolved.get(id)?.catalogId) continue;
        // A picture with no box is not shown (the popup still opening, or kept
        // in the page but hidden after it closed): it keeps nothing of ours.
        const rect = d.picture.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) { loadingHeld(d.picture); continue; }
        seen.add(d.picture);
        let held = detailPics.get(d.picture);
        if (held && held.listingId !== id) { dropDetailPicture(held); held = undefined; }
        if (!held) { held = { picture: d.picture, listingId: id, swap: null, contested: false }; detailPics.set(d.picture, held); }
        const url = detailImages.get(id);
        if (url) { if (!held.contested) showRender(held, url); continue; }
        if (detailWanted.has(id) || detailFailed.has(id)) continue;
        const box = { w: rect.width, h: rect.height, dpr: window.devicePixelRatio || 1 };
        if (send({ type: 'want', listingId: id, item: items.get(id), box, view: settings.view, detail: true })) detailWanted.add(id);
      }
    }
    for (const held of [...detailPics.values()]) if (!seen.has(held.picture)) dropDetailPicture(held);
  }

  function dropDetailPicture(held) {
    restorePicture(held);
    detailPics.delete(held.picture);
    const id = held.listingId;
    for (const h of detailPics.values()) if (h.listingId === id) return;
    detailImages.delete(id);
    if (detailWanted.delete(id)) send({ type: 'release', listingIds: [`detail:${id}`] });
  }

  // Every view's picture back and everything asked for forgotten: the view
  // changed or the setting went off, and a setting that goes on asks again.
  function resetDetailPictures() {
    for (const held of detailPics.values()) { restorePicture(held); held.contested = false; }
    if (detailWanted.size) send({ type: 'release', listingIds: [...detailWanted].map((id) => `detail:${id}`) });
    detailWanted.clear();
    detailImages.clear();
    detailFailed.clear();
  }

  function dropDetail(at, held) {
    held.box.remove();
    details.delete(at);
  }

  function removeDetails() {
    for (const held of [...detailPics.values()]) dropDetailPicture(held);
    for (const [at, held] of [...details]) dropDetail(at, held);
  }

  function scheduleScan() {
    if (dead || scanTimer) return;
    scanTimer = setTimeout(scan, SCAN_DELAY_MS);
  }

  function scan() {
    scanTimer = 0;
    if (dead) return;
    if (location.href !== lastHref) {
      // A new page is a new timing run, whether or not the cards change.
      if (new URL(lastHref).pathname !== location.pathname) resetTiming();
      lastHref = location.href;
      const now = pagesOk();
      active = now;
      if (!now) teardown();
    }
    if (!active) { mo?.takeRecords(); return; }
    let found = [];
    try { found = adapter.findCards(document) || []; } catch { found = []; }
    const live = new Set();
    const lost = new Map();
    for (const f of found) {
      if (!f || !isEl(f.card) || !isEl(f.picture)) continue;
      const id = idFor(f.listingId, f.inspectLink);
      if (!id) { lost.set(f.card, { card: f.card, picture: f.picture }); continue; }
      if (live.has(f.card)) continue;
      live.add(f.card);
      let r = records.get(f.card);
      // The site reused this card element for another listing.
      if (r && r.listingId !== id) { dropRecord(r); r = null; }
      if (!r) r = addRecord(f.card, id);
      if (r.picture !== f.picture) {
        restorePicture(r);
        r.picture = f.picture;
        r.contested = false;
      }
      r.linkMount = isEl(f.linkMount) ? f.linkMount : (f.picture.parentElement || f.card);
      r.linkPlacement = ['inline', 'line-end', 'corner', 'none'].includes(f.linkPlacement) ? f.linkPlacement : 'overlay';
      r.takesRender = f.render !== false;
      r.pickMount = isEl(f.pickMount) ? f.pickMount : null;
      r.stacked = f.stacked === true;
      r.avoid = Array.isArray(f.avoid) ? f.avoid.filter(isEl) : null;
      r.gradeMount = isEl(f.gradeMount) ? f.gradeMount : null;
      r.gradeAbove = isEl(f.gradeAbove) ? f.gradeAbove : null;
      r.gradeAvoid = Array.isArray(f.gradeAvoid) ? f.gradeAvoid.filter(isEl) : null;
      refresh(r);
    }
    for (const r of [...records.values()]) if (!live.has(r.card)) dropRecord(r);
    unmatched = lost;
    scanDetail();
    placeLines([...toPlace]);
    toPlace.clear();
    flushResolves();
    // Inside the scan, so the overlays it adds or moves are our own writes
    // that takeRecords() below drops.
    L.compare?.refresh();
    // What is left in the observer's queue now is our own writes from this
    // scan; the site cannot run in the middle of it.
    mo?.takeRecords();
  }

  function teardown() {
    for (const r of [...records.values()]) dropRecord(r);
    removeDetails();
    closeHq();
    L.compare?.refresh();
    release([...wanted.keys()]);
  }

  function die() {
    if (dead) return;
    dead = true;
    modal?.close();
    closeHq();
    teardown();
    L.compare?.teardown();
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = 0; }
    io?.disconnect();
    mo?.disconnect();
  }

  // ---- inputs -------------------------------------------------------------------------------
  // Which item a card or a detail view stands for. Its listingId when the tap
  // has that item; else the tap's item with the same inspect payload; else an
  // item made of the inspect link alone, which the background decodes.
  function idFor(listingId, inspectLink) {
    const id = listingId == null ? '' : String(listingId);
    if (id && items.has(id)) return id;
    const known = inspectLink ? byLink.find(String(inspectLink)) : '';
    if (known && items.has(known)) return known;
    const hex = inspectLink ? L.inspectHex(String(inspectLink)) : null;
    if (!hex) return id;
    const own = `i:${hex}`;
    if (!items.has(own)) {
      const it = L.normalizeItem({ listingId: own, inspectLink });
      if (it) items.set(own, it);
    }
    return own;
  }

  function onWindowMessage(event) {
    const got = L.readChannelMessage(event, window);
    if (!got || !got.length) return;
    for (const it of got) {
      const prev = items.get(it.listingId);
      items.delete(it.listingId);
      items.set(it.listingId, it);
      byLink.add(it);
      // The same listing with different data (a refreshed listing, a re-roll):
      // forget what we knew about it. A new price, fade or blue figure alone is
      // the same picture (adapter-api.js renderIdentity), kept for the compare
      // page and nothing else.
      if (prev && L.renderIdentity(prev) !== L.renderIdentity(it)) {
        resolved.delete(it.listingId);
        images.delete(it.listingId);
        failed.delete(it.listingId);
        release([it.listingId]);
        for (const r of byListing.get(it.listingId) ?? []) restorePicture(r);
        for (const h of [...detailPics.values()]) if (h.listingId === it.listingId) dropDetailPicture(h);
      }
    }
    for (const id of items.keys()) {
      if (items.size <= ITEMS_MAX) break;
      if (!byListing.has(id)) {
        byLink.drop(items.get(id));
        items.delete(id);
        resolved.delete(id);
      }
    }
    scheduleScan();
  }

  function applySettings(raw) {
    const next = readSettings(raw);
    const prev = settings;
    settings = next;
    if (prev.view !== next.view) {
      // A render of another view is another picture: put the site's back,
      // forget ours, and ask again for what is on screen.
      for (const r of records.values()) { restorePicture(r); r.contested = false; }
      release([...wanted.keys()]);
      images.clear();
      failed.clear();
      resetTiming();
    }
    if (prev.view !== next.view || prev.renderGrid !== next.renderGrid) resetDetailPictures();
    if (prev.renderGrid && !next.renderGrid) {
      for (const r of records.values()) restorePicture(r);
      release([...wanted.keys()]);
    }
    // Off and on again is the owner's retry: listings that failed are asked for again.
    if (!prev.renderGrid && next.renderGrid) { failed.clear(); failReasons.clear(); resetTiming(); }
    if (prev.view !== next.view) failReasons.clear();
    if (prev.view3dOpens !== next.view3dOpens) refreshPillModes();
    if (prev.renderGrid !== next.renderGrid) for (const r of records.values()) refreshPillState(r);
    scheduleScan();
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local' || dead) return;
    // A new key in the popup is a new answer to whether a compare can run. The
    // background's own 'embed-ready' reaches only the ports open on the worker
    // that read the key; a worker that slept since took this tab's port with
    // it, so the tab asks again.
    if ('renderKey' in changes) L.compare?.replan();
    if ('renderKey' in changes || 'freePictures' in changes) send({ type: 'hello' });
    if (!SETTING_NAMES.some((k) => k in changes)) return;
    chrome.storage.local.get(SETTING_NAMES).then(applySettings, () => {});
  }

  function begin() {
    if (dead) return;
    active = pagesOk();
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const r = records.get(e.target);
        if (!r) continue;
        r.visible = e.isIntersecting;
        syncVisibility(r.listingId);
        // A render that came while the site hid the card had no box to hold.
        if (r.visible && adapter.pictureHold === true && !r.swap?.ours) refresh(r);
        refreshPillState(r);
      }
    }, { rootMargin: '200px 0px' });
    for (const card of records.keys()) io.observe(card);
    // A scan for a change that can move a card or a picture: an element added
    // or removed, or a picture's src. Not for text alone: CSFloat's countdowns
    // swap a text node on every card every second (525 times in 8 s of
    // scrolling on 5 October), and each one used to cost a whole scan. Nor for
    // our own elements.
    const ours = (n) => n.nodeType === 1 && n.localName.startsWith('inspekt-lens-');
    const counts = (r) => r.type === 'attributes'
      || [...r.addedNodes, ...r.removedNodes].some((n) => n.nodeType === 1 && !ours(n));
    mo = new MutationObserver((list) => { if (list.some(counts)) scheduleScan(); });
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset'] });
    L.compare?.attach({
      doc: document, win: window, cards: compareCards, hasCards: () => records.size > 0, send, listPage: comparePage, settings: () => settings,
      embed: embedFor, site: location.origin, inset: adapter.compareInset,
    });
    window.addEventListener('popstate', scheduleScan);
    try { globalThis.navigation?.addEventListener('navigatesuccess', scheduleScan); } catch { /* no Navigation API */ }
    scheduleScan();
  }

  // What the runtime holds for each card on the page, top-left first. Read-only,
  // for a look from the devtools console in this extension's world.
  L.lensSnapshot = () => [...records.values()]
    .filter((r) => r.card.isConnected)
    .map((r) => {
      const rect = r.picture?.getBoundingClientRect();
      const cardRect = r.card.getBoundingClientRect();
      return {
        listingId: r.listingId,
        item: items.get(r.listingId) ?? null,
        resolved: resolved.get(r.listingId) ?? null,
        box: rect ? { w: rect.width, h: rect.height, dpr: window.devicePixelRatio || 1 } : null,
        top: cardRect.top + window.scrollY,
        left: cardRect.left + window.scrollX,
        pill: !!r.pill,
        swapped: !!r.swap?.ours,
      };
    })
    .sort((a, b) => a.top - b.top || a.left - b.left);

  // extension-compare: the cards for the Compare panel, one per listing, in
  // page order (top to bottom, then left to right), with what the tap and the
  // background know of each.
  function compareCards() {
    const seen = new Set();
    const at = (card) => {
      const b = card.getBoundingClientRect();
      return { top: Math.round(b.top + window.scrollY), left: Math.round(b.left + window.scrollX) };
    };
    const listed = [...records.values()]
      .filter((r) => r.card.isConnected && r.picture?.isConnected && !seen.has(r.listingId) && seen.add(r.listingId))
      .map((r) => ({ ...at(r.card), card: { listingId: r.listingId, card: r.card, picture: r.picture, mount: r.pickMount, item: items.get(r.listingId), resolved: resolved.get(r.listingId), stacked: r.stacked === true } }));
    // A card that matched no item cannot be drawn; the picker marks it.
    const lost = [...unmatched.values()]
      .filter((u) => u.card.isConnected && u.picture.isConnected)
      .map((u, n) => ({ ...at(u.card), card: { listingId: `unmatched:${n}`, card: u.card, picture: u.picture, item: undefined, resolved: undefined, unmatched: true } }));
    return [...listed, ...lost].sort((a, b) => a.top - b.top || a.left - b.left).map((x) => x.card);
  }

  // The popup's "Compare this page" button: start picking.
  function onRuntimeMessage(msg, sender, sendResponse) {
    if (sender?.id !== chrome.runtime.id || msg?.type !== 'compare-start') return false;
    if (dead || !L.compare) { sendResponse({ ok: false, reason: 'not_ready' }); return false; }
    if (scanTimer) { clearTimeout(scanTimer); scan(); }
    sendResponse(comparePage() ? L.compare.open() : { ok: false, reason: 'not_a_list_page' });
    return false;
  }

  // The controls on a listing's own view, for the same look.
  L.lensDetails = () => [...details.values()].map((d) => ({
    listingId: d.listingId, studioUrl: d.pill?.url ?? null, note: d.pill?.note ?? null, hq: Boolean(d.hq),
  }));

  // Listening before anything else, so no post from the MAIN world is missed,
  // and then asking it to replay what it saw before we were here.
  window.addEventListener('message', onWindowMessage);
  try { window.postMessage({ channel: L.CHANNEL, kind: 'hello' }, location.origin); } catch { /* ignore */ }
  try { chrome.storage.onChanged.addListener(onStorageChanged); } catch { die(); return; }
  try { chrome.runtime.onMessage.addListener(onRuntimeMessage); } catch { /* no popup button, nothing else lost */ }
  chrome.storage.local.get(SETTING_NAMES)
    .then((raw) => { settings = readSettings(raw); }, () => {})
    .finally(begin);
  // Asked now, so the first click on a pill knows whether the background is
  // there to serve the window (it answers 'embed-ready' on the port).
  send({ type: 'hello' });
})();
