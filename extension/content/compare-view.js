// extension/content/compare-view.js: the compare view (ext-compare, 8 October
// 2026). The picker (content/compare.js) opens it with the listings picked on
// the marketplace page, up to 12, and it fills the screen over the page:
//
//   - every item's standard still (1200 x 630, transparent) in the front view,
//     in a grid sized so every tile is as large as the screen allows
//     (lib/compare.js gridFit), each with a loading shimmer until it arrives
//     and the reason, with Retry, if it did not
//   - the view switcher: front, back, hero and top, the four /api/still draws.
//     A view not seen yet asks for its stills, one render each for the ones
//     this computer has not kept
//   - "Re-render in HQ" for the items picked in the view, or all of them,
//     which says what one HQ still counts and what the batch uses before it
//     starts (lib/compare.js hqCostText, the plan from background.js)
//   - per-item picking: the tick box in each tile's top-left corner, or Space
//     on a focused tile
//   - a click on a tile's picture, or Enter on a focused tile, opens that item
//     alone in the 3D window a card's 3D button opens (content/modal.js), over
//     the view, to turn it and zoom in; closing it comes back to the view as
//     it was (lens-fade, 6 December 2026)
//   - under each picture the float's bar, along the caption's top edge, and in
//     the caption the float's grade and the fade percentage (lib/compare.js
//     gradeOf, from the background's answer about the listing)
//   - "View in 3D" for 1 to 3 picked items: inspekt.gg's embeddable viewer for
//     each, side by side, filling the screen, with one set of controls that
//     turns them all (setView, resetView and setAutorotate, which the embed
//     takes by postMessage: web/src/embed/bridge.ts). "Grid" or Escape goes
//     back
//   - "Save picture": the tiles on screen drawn into one PNG
//
// WHY IN THE PAGE. /embed checks the embedding page's origin against the key's
// websites (server/gate.js), and an extension page's origin is
// chrome-extension:// or moz-extension://, which no key can list. So the view
// is a <dialog> opened with showModal() in a closed shadow root hung off <html>,
// on the window the HQ and 3D windows stand on (content/modal.js buildWindow):
// in the top layer over any site dialog, the page inert and not scrolling
// under it, focus kept inside, every event stopped at the host.
//
// KEYS. Escape closes the HQ question, then leaves 3D, then closes the view;
// with one item open in the 3D window, Escape closes that window alone. The
// arrow keys, Home and End move through the tiles; Space picks one and Enter
// opens it in 3D. Tab stays inside.
//
// The tiles come from the background's compare lane as 'image' and 'failed'
// messages for "cmp:<view>:<quality>:<listing id>" (lib/compare.js tileSub),
// which content/runtime.js hands to the picker and the picker to deliver().
//
// Written against a small part of the DOM so tests/extension/compare-test.js
// can drive it with tests/extension/fake-dom.js.
//
// openCompareView({ doc, win, entries: [{ listingId, item, resolved }], site,
//                   send(msg) -> bool, embed(item, view) -> Promise<{ url } | { error }>,
//                   returnFocus, onClose })
//   -> { host, deliver(subId, { src } | { reason }), onMessage(msg), resume(), close(), state() }

import {
  COMPARE_3D_MAX, COMPARE_VIEWS, STANDARD_TILE, VIEW_LABEL, availableSorts, compareLayout, failureText, gridFit, hqCostText,
  moveFocus, parseTileSub, pick3d, sortEntries, tileLabel, tileSub,
} from '../lib/compare.js';

const L = globalThis.__inspektLens;
const TAG = 'inspekt-lens-compare-view';
// The 3D window's parts (content/modal.js, loaded before this file).
const { EMBED_ORIGIN, FRAME_CHANNEL, buildWindow, embedFrame, errorText, frameSays, lineIcon } = L.modal;
const EMBED_PREFIX = `${EMBED_ORIGIN}/embed?`;
const STUDIO_PREFIX = `${EMBED_ORIGIN}/`;
const GAP = 12;
const CAPTION_H = 50;
const STAGE_PAD = 16;

const CSS = `
  dialog.window {
    position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none;
    margin: 0; padding: 0; border: 0; overflow: hidden; background: transparent; color: inherit;
  }
  dialog.window::backdrop { background: transparent; }
  dialog.window:focus { outline: none; }
  [hidden] { display: none !important; }
  .sentinel { position: absolute; width: 1px; height: 1px; overflow: hidden; opacity: 0; }
  .shell {
    position: fixed; inset: 0; display: flex; flex-direction: column;
    background: var(--il-bg-0);
    font: 13px/1.45 var(--il-font-ui); color: var(--il-text-hi); -webkit-font-smoothing: antialiased;
    animation: il-fade var(--il-t-med) var(--il-ease-out);
  }

  /* the bar */
  .bar {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: none;
    min-height: 56px; padding: 10px 16px;
    background: var(--il-bg-1); border-bottom: 1px solid var(--il-hairline);
  }
  /* The brand takes the bar's spare width up to its own text and gives it back first: the line under the
     title is cut with an ellipsis before any button wraps to a second row (1280 px, lens-fade). */
  .brand { display: flex; align-items: center; gap: 10px; min-width: 0; margin-right: 4px; flex: 999 1 110px; max-width: max-content; overflow: hidden; }
  .brand .mark { width: 22px; height: 22px; flex: none; }
  .brand h2 { margin: 0; font: 650 15px/1.2 var(--il-font-ui); letter-spacing: 0.01em; white-space: nowrap; flex: none; }
  .sub { color: var(--il-text-dim); font: 500 12px/1.2 var(--il-font-mono); font-variant-numeric: tabular-nums; white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .spacer { flex: 1 1 0; min-width: 0; }
  .divider { width: 1px; height: 22px; background: var(--il-hairline-strong); flex: none; }
  .seg {
    display: inline-flex; flex: none; padding: 2px; gap: 2px;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-2); background: var(--il-surface-raise);
  }
  .seg button {
    height: 26px; padding: 0 12px; margin: 0; border: 0; border-radius: var(--il-r-1);
    background: transparent; color: var(--il-text-mid);
    font: 650 11px/1 var(--il-font-ui); letter-spacing: 0.07em; text-transform: uppercase; cursor: pointer;
    transition: color var(--il-t-fast), background var(--il-t-fast);
  }
  .seg button:hover { color: var(--il-text-hi); }
  .seg button.on { background: var(--il-accent-dim); color: var(--il-accent-hot); }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px; flex: none;
    height: 32px; padding: 0 12px; margin: 0;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-2);
    background: var(--il-surface-raise); color: var(--il-text-hi);
    font: 600 12px/1 var(--il-font-ui); white-space: nowrap; text-decoration: none; cursor: pointer;
    transition: background var(--il-t-fast), border-color var(--il-t-fast), color var(--il-t-fast);
  }
  .btn:hover:not(:disabled) { background: var(--il-surface-raise-hover); }
  .btn:disabled { opacity: 0.42; cursor: not-allowed; }
  .btn.primary { background: var(--il-accent); border-color: var(--il-accent); color: var(--il-on-accent); font-weight: 650; }
  .btn.primary:hover:not(:disabled) { background: var(--il-accent-hot); border-color: var(--il-accent-hot); }
  .btn.primary:active:not(:disabled) { background: var(--il-accent-press); }
  .btn.on { border-color: var(--il-accent); color: var(--il-accent-hot); background: var(--il-accent-dim); }
  .btn.icon { width: 32px; padding: 0; color: var(--il-text-mid); }
  .btn.icon:hover:not(:disabled) { color: var(--il-text-hi); }
  .btn svg { width: 14px; height: 14px; flex: none; }
  .line { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: square; stroke-linejoin: miter; }
  .hqword { color: var(--il-accent-hot); font-weight: 750; letter-spacing: 0.06em; }
  .btn.primary .hqword { color: inherit; }
  .count {
    min-width: 18px; height: 18px; padding: 0 5px; border-radius: var(--il-r-pill);
    background: rgba(0, 0, 0, 0.22); font: 650 11px/18px var(--il-font-mono); text-align: center;
  }
  .btn:not(.primary) .count { background: var(--il-surface-raise-hover); color: var(--il-text-mid); }
  select.sort {
    height: 32px; padding: 0 8px; flex: none;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-2);
    background: var(--il-bg-0); color: var(--il-text-hi); font: 500 12px/1 var(--il-font-ui); cursor: pointer;
  }
  .picked { color: var(--il-text-mid); font-size: 12px; white-space: nowrap; }
  .picked b { color: var(--il-text-hi); font: 650 12px/1 var(--il-font-mono); }
  .link { padding: 0; border: 0; background: none; color: var(--il-accent-hot); font: 600 12px/1 var(--il-font-ui); cursor: pointer; }
  .link:hover { text-decoration: underline; }
  button:focus-visible, select:focus-visible, a:focus-visible, .tile:focus-visible, iframe:focus-visible {
    outline: 2px solid var(--il-accent); outline-offset: 2px;
  }

  /* the HQ question */
  .ask {
    display: flex; align-items: center; gap: 12px; flex-wrap: wrap; flex: none;
    padding: 10px 16px; border-bottom: 1px solid var(--il-hairline);
    background: linear-gradient(var(--il-accent-dim), var(--il-accent-dim)), var(--il-bg-1);
    animation: il-drop var(--il-t-med) var(--il-ease-out);
  }
  .ask .say { flex: 1 1 320px; margin: 0; color: var(--il-text-mid); }
  .ask .say strong { color: var(--il-text-hi); font-weight: 650; }
  .ask .warn { display: block; margin-top: 2px; color: var(--il-danger); }
  .note { flex: none; margin: 0; padding: 8px 16px; border-bottom: 1px solid var(--il-hairline); color: var(--il-danger); background: var(--il-danger-dim); font-size: 12px; }

  /* the grid */
  .stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: auto; padding: ${STAGE_PAD}px; overscroll-behavior: contain; }
  .stage.fill { overflow: hidden; }
  .grid { display: grid; gap: ${GAP}px; justify-content: center; align-content: center; min-height: 100%; }
  .tile {
    position: relative; display: flex; flex-direction: column; min-width: 0;
    border: 1px solid var(--il-hairline); border-radius: var(--il-r-3); overflow: hidden;
    background: var(--il-bg-1);
    transition: border-color var(--il-t-fast), box-shadow var(--il-t-fast);
    animation: il-rise var(--il-t-med) var(--il-ease-out) both;
  }
  .tile:hover { border-color: var(--il-hairline-strong); }
  .tile.on { border-color: var(--il-accent); box-shadow: 0 0 0 1px var(--il-accent), 0 0 0 5px var(--il-accent-dim); }
  .pic { position: relative; aspect-ratio: 1200 / 630; background: radial-gradient(ellipse at center, #1a1d24 0%, var(--il-bg-0) 75%); cursor: zoom-in; }
  .pic img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block; animation: il-fade var(--il-t-med) var(--il-ease-out); }
  .skel { position: absolute; inset: 0; overflow: hidden; }
  .skel::after {
    content: ''; position: absolute; inset: 0; transform: translateX(-100%);
    background: linear-gradient(100deg, transparent 20%, rgba(255, 255, 255, 0.06) 50%, transparent 80%);
    animation: il-shimmer 1.5s ease-in-out infinite;
  }
  .skel .mark { position: absolute; left: 50%; top: 50%; width: 30px; height: 30px; margin: -15px 0 0 -15px; opacity: 0.28; }
  .err {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    padding: 12px 18px; text-align: center; background: var(--il-bg-0); color: var(--il-text-mid); font-size: 12px; line-height: 1.45;
  }
  .err .mark { width: 24px; height: 24px; flex: none; }
  .err .mark-item, .err .mark-lit { fill: var(--il-danger); }
  .err p { margin: 0; max-width: 46ch; }
  .err .btn { height: 28px; }
  .check {
    position: absolute; top: 8px; left: 8px; width: 24px; height: 24px; padding: 0; margin: 0;
    display: flex; align-items: center; justify-content: center; border-radius: var(--il-r-1);
    border: 1.5px solid rgba(255, 255, 255, 0.6); background: rgba(10, 11, 14, 0.55); color: transparent; cursor: pointer;
    transition: background var(--il-t-fast), border-color var(--il-t-fast);
  }
  .check:hover { border-color: var(--il-accent); }
  .check svg { width: 14px; height: 14px; }
  .tile.on .check { background: var(--il-accent); border-color: var(--il-accent); color: var(--il-on-accent); }
  .badge {
    position: absolute; top: 8px; right: 8px; display: inline-flex; align-items: center; gap: 5px;
    padding: 2px 7px; border-radius: var(--il-r-1);
    background: var(--il-surface-glass-strong); border: 1px solid var(--il-hairline-strong); color: var(--il-text-mid);
    font: 700 10px/1.4 var(--il-font-ui); letter-spacing: 0.08em; text-transform: uppercase;
  }
  .badge.hq { color: var(--il-accent-hot); border-color: rgba(255, 107, 44, 0.5); }
  .badge.bad { color: var(--il-danger); border-color: rgba(242, 118, 107, 0.5); }
  .badge.busy::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--il-accent); animation: il-pulse 1.1s ease-in-out infinite; }
  .cap { position: relative; padding: 7px 12px 9px; border-top: 1px solid var(--il-hairline); min-width: 0; }
  .fbar { position: absolute; left: 0; right: 0; top: -1px; height: 3px; }
  .fbar .at { position: absolute; top: -2px; width: 2px; height: 7px; margin-left: -1px; background: var(--il-text-hi); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6); }
  .name { font: 600 13px/1.3 var(--il-font-ui); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .detail {
    margin-top: 2px; min-height: 15px; color: var(--il-text-dim);
    font: 500 11.5px/1.3 var(--il-font-mono); font-variant-numeric: tabular-nums;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }

  /* 3D */
  .three { display: grid; gap: ${GAP}px; height: 100%; min-height: 0; }
  .pane {
    display: flex; flex-direction: column; min-width: 0; min-height: 0;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-3); overflow: hidden; background: var(--il-bg-0);
    animation: il-rise var(--il-t-med) var(--il-ease-out) both;
  }
  .pane-head { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 8px 8px 8px 12px; background: var(--il-bg-1); border-bottom: 1px solid var(--il-hairline); }
  .pane-head .titles { flex: 1; min-width: 0; }
  .pane-head .btn { height: 28px; }
  .pane-stage { position: relative; flex: 1 1 auto; min-height: 220px; }
  .pane-stage iframe { position: absolute; inset: 0; display: block; width: 100%; height: 100%; border: 0; background: var(--il-bg-0); color-scheme: normal; }
  .veil, .perr {
    position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
    padding: 20px; text-align: center; background: var(--il-bg-0);
  }
  .veil { color: var(--il-text-dim); font: 600 10px/1 var(--il-font-ui); letter-spacing: 0.12em; text-transform: uppercase; transition: opacity var(--il-t-med) var(--il-ease-out); }
  .veil.gone { opacity: 0; pointer-events: none; }
  .veil .mark { width: 36px; height: 36px; }
  .veil .mark-item, .veil .mark-lit { animation: il-pulse 1.2s ease-in-out infinite; }
  .bar2 { position: relative; width: 120px; height: 2px; overflow: hidden; background: var(--il-hairline); }
  .bar2::after { content: ''; position: absolute; top: 0; bottom: 0; left: 0; width: 40%; background: var(--il-accent); animation: il-slide 1.1s var(--il-ease-out) infinite; }
  .perr { color: var(--il-text-mid); font-size: 12px; }
  .perr .mark { width: 28px; height: 28px; }
  .perr .mark-item, .perr .mark-lit { fill: var(--il-danger); }
  .perr p { margin: 0; max-width: 44ch; }
  .code { padding: 1px 6px; border: 1px solid var(--il-hairline); border-radius: var(--il-r-1); color: var(--il-text-dim); font: 11px/1.4 var(--il-font-mono); }
  .code:empty { display: none; }

  @keyframes il-fade { from { opacity: 0; } }
  @keyframes il-rise { from { opacity: 0; transform: translateY(6px); } }
  @keyframes il-drop { from { opacity: 0; transform: translateY(-4px); } }
  @keyframes il-pulse { 50% { opacity: 0.3; } }
  @keyframes il-shimmer { to { transform: translateX(100%); } }
  @keyframes il-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @media (prefers-reduced-motion: reduce) {
    .shell, .tile, .pane, .ask, .pic img, .skel::after, .badge.busy::before, .veil .mark-item, .veil .mark-lit, .bar2::after { animation: none; }
  }
  @media (max-width: 900px) {
    .bar { padding: 8px 10px; gap: 8px; }
    .stage { padding: 10px; }
    .stage.fill { overflow: auto; }
    .three { grid-template-columns: 1fr !important; grid-auto-rows: minmax(340px, 1fr); height: auto; }
    .wide { display: none; }
  }
`;

const ICON = {
  cross: 'M4 4L12 12M12 4L4 12',
  arrow: 'M5 11L11 5M6 5H11V10',
  back: 'M10 3L5 8L10 13',
  tick: 'M3.5 8.5L6.5 11.5L12.5 4.5',
  save: 'M8 2.5V10M4.5 6.5L8 10L11.5 6.5M3 13.5H13',
  reset: 'M3.5 8A4.5 4.5 0 1 0 5 4.6M3.5 2.5V5.5H6.5',
  cube: 'M8 2L13.5 5V11L8 14L2.5 11V5ZM2.5 5L8 8L13.5 5M8 8V14',
  spin: 'M13 8A5 5 0 1 1 11.5 4.4M11.5 1.5V4.5H8.5',
};

/** Open the compare view. See the top of the file. */
export function openCompareView(opts) {
  const { doc, win } = opts;
  const T = L.theme;
  const site = typeof opts.site === 'string' ? opts.site : '';
  const siteName = site.replace(/^https?:\/\/(?:www\.)?/, '');
  const items = (Array.isArray(opts.entries) ? opts.entries : []).filter((e) => e && e.item && e.listingId)
    .map((e, order) => {
      // The grade's fade and blue stand in for a site that sends none, for the label and the sorts.
      const grade = e.resolved?.grade ?? null;
      let item = e.item.fade == null && grade?.fade != null ? { ...e.item, fade: grade.fade } : e.item;
      if (item.blue == null && grade?.blue != null) item = { ...item, blue: grade.blue };
      const label = tileLabel(item, grade);
      const studioUrl = typeof e.resolved?.studioUrl === 'string' && e.resolved.studioUrl.startsWith(STUDIO_PREFIX) ? e.resolved.studioUrl : null;
      return {
        id: String(e.listingId), item, grade, order, label,
        title: String(e.resolved?.title || label.title),
        facts: Array.isArray(e.resolved?.facts) ? e.resolved.facts : [],
        studioUrl, el: null,
      };
    });
  const byId = new Map(items.map((it) => [it.id, it]));
  const tiles = new Map(); // tileSub -> { status: 'loading' | 'ready' | 'failed', src, reason }
  let view = 'front';
  let sort = 'page';
  let reverse = false;
  let order = items.map((it) => it.id); // the ids in the grid's order
  let picked = new Set();
  let mode = 'grid';
  let focusIdx = 0;
  let cols = 1;
  let closed = false;
  let ask = null; // the HQ question: { scope, reqId, plan, ids }
  let hqSize = null; // the HQ tile the server offered, from the last plan
  let note = '';
  let planSeq = 0;
  let panes = [];
  let spin = false;
  let saving = false;

  const el = (tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const icon = (name) => lineIcon(doc, ICON[name]);
  const button = (cls, label, title) => {
    const b = el('button', cls);
    b.setAttribute('type', 'button');
    if (label != null) b.append(label);
    if (title) b.setAttribute('title', title);
    return b;
  };

  // ---- the frame of the view --------------------------------------------------------
  // What the window (buildWindow, at the start below) holds, in this box.
  const shell = el('div', 'shell');

  // The grid's bar.
  const bar = el('div', 'bar');
  const brand = el('div', 'brand');
  const h = el('h2', null, 'Compare');
  h.setAttribute('id', 'il-cmp-title');
  const sub = el('span', 'sub');
  brand.append(T.mark(doc, 'mark'), h, sub);
  const viewSeg = el('div', 'seg');
  viewSeg.setAttribute('role', 'radiogroup');
  viewSeg.setAttribute('aria-label', 'View');
  const viewBtn = {};
  for (const v of COMPARE_VIEWS) {
    const b = button('', VIEW_LABEL[v], `${VIEW_LABEL[v]} view. One render for each item this computer has not kept.`);
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => setView(v));
    viewBtn[v] = b;
    viewSeg.append(b);
  }
  const sortSel = el('select', 'sort wide');
  sortSel.setAttribute('aria-label', 'Order');
  sortSel.setAttribute('title', 'Order');
  for (const s of availableSorts(items.map((it) => it.item))) {
    const o = el('option', null, s.label);
    o.setAttribute('value', s.key);
    sortSel.append(o);
    if (s.key !== 'page') {
      const r = el('option', null, s.rev ?? `${s.label}, reversed`);
      r.setAttribute('value', `${s.key}:r`);
      sortSel.append(r);
    }
  }
  sortSel.addEventListener('change', () => {
    const [k, r] = String(sortSel.value).split(':');
    sort = k; reverse = r === 'r';
    reorder();
  });
  const pickedText = el('span', 'picked');
  pickedText.setAttribute('aria-live', 'polite');
  const pickAll = button('link', 'Pick all');
  pickAll.addEventListener('click', () => { picked = new Set(items.map((it) => it.id)); renderAll(); });
  const pickNone = button('link', 'Clear');
  pickNone.addEventListener('click', () => { picked = new Set(); renderAll(); });
  const hqBtn = button('btn', null);
  const hqWord = el('span', 'hqword', 'HQ');
  const hqLabel = el('span', 'wide', 'Re-render');
  hqBtn.append(hqLabel, hqWord);
  hqBtn.addEventListener('click', () => (ask ? closeAsk() : openAsk()));
  const threeBtn = button('btn primary', null);
  const threeLabel = el('span', null, 'View in 3D');
  const threeCount = el('span', 'count');
  threeBtn.append(icon('cube'), threeLabel, threeCount);
  threeBtn.addEventListener('click', () => open3d());
  const saveBtn = button('btn icon', icon('save'));
  saveBtn.setAttribute('aria-label', 'Save the tiles as one picture');
  saveBtn.addEventListener('click', () => { savePicture().catch((err) => setNote(`The picture could not be saved: ${err.message}`)); });
  const closeBtn = button('btn icon', icon('cross'), 'Close (Esc)');
  closeBtn.setAttribute('aria-label', 'Close the comparison');
  bar.append(brand, viewSeg, el('span', 'spacer'), sortSel, pickedText, pickAll, pickNone, el('span', 'divider wide'), hqBtn, threeBtn, saveBtn, closeBtn);

  // The 3D bar.
  const bar3 = el('div', 'bar');
  bar3.hidden = true;
  const backBtn = button('btn', null, 'Back to the grid (Esc)');
  backBtn.append(icon('back'), el('span', null, 'Grid'));
  backBtn.addEventListener('click', () => leave3d());
  const brand3 = el('div', 'brand');
  const h3 = el('h2', null, 'In 3D');
  const sub3 = el('span', 'sub');
  brand3.append(T.mark(doc, 'mark'), h3, sub3);
  const seg3 = el('div', 'seg');
  seg3.setAttribute('role', 'group');
  seg3.setAttribute('aria-label', 'Turn every viewer to');
  const view3Btn = {};
  for (const v of COMPARE_VIEWS) {
    const b = button('', VIEW_LABEL[v], `Turn every viewer to the ${VIEW_LABEL[v].toLowerCase()} view`);
    b.addEventListener('click', () => { command({ type: 'setView', view: v }); view3 = v; render3Bar(); });
    view3Btn[v] = b;
    seg3.append(b);
  }
  let view3 = view;
  const resetBtn = button('btn', null, 'Put every viewer back where it started');
  resetBtn.append(icon('reset'), el('span', 'wide', 'Reset'));
  resetBtn.addEventListener('click', () => command({ type: 'resetView' }));
  const spinBtn = button('btn', null, 'Turn every item slowly');
  spinBtn.append(icon('spin'), el('span', 'wide', 'Spin'));
  spinBtn.setAttribute('aria-pressed', 'false');
  spinBtn.addEventListener('click', () => { spin = !spin; command({ type: 'setAutorotate', on: spin }); render3Bar(); });
  const close3 = button('btn icon', icon('cross'), 'Close (Esc twice)');
  close3.setAttribute('aria-label', 'Close the comparison');
  close3.addEventListener('click', () => close());
  bar3.append(backBtn, brand3, el('span', 'spacer'), seg3, resetBtn, spinBtn, close3);

  // The HQ question.
  const askBar = el('div', 'ask');
  askBar.hidden = true;
  askBar.setAttribute('role', 'region');
  askBar.setAttribute('aria-label', 'Re-render in HQ');
  const askSeg = el('div', 'seg');
  askSeg.setAttribute('role', 'radiogroup');
  askSeg.setAttribute('aria-label', 'Which items');
  const scopePicked = button('', '');
  const scopeAll = button('', '');
  for (const [b, s] of [[scopePicked, 'picked'], [scopeAll, 'all']]) {
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => { if (ask && ask.scope !== s) { ask.scope = s; askPlan(); } });
    askSeg.append(b);
  }
  const askSay = el('p', 'say');
  askSay.setAttribute('role', 'status');
  const askCancel = button('btn', 'Cancel');
  askCancel.addEventListener('click', () => closeAsk());
  const askGo = button('btn primary', null);
  askGo.append(el('span', null, 'Re-render in '), el('span', 'hqword', 'HQ'));
  askGo.addEventListener('click', () => confirmHq());
  askBar.append(askSeg, askSay, askCancel, askGo);

  const noteBar = el('p', 'note');
  noteBar.setAttribute('role', 'alert');
  noteBar.hidden = true;

  const stage = el('div', 'stage');
  const grid = el('div', 'grid');
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', 'The items, side by side');
  grid.setAttribute('aria-multiselectable', 'true');
  const three = el('div', 'three');
  three.hidden = true;
  stage.append(grid, three);

  // ---- the tiles -------------------------------------------------------------------------
  function buildTile(it) {
    const t = el('div', 'tile');
    t.setAttribute('role', 'gridcell');
    t.setAttribute('tabindex', '-1');
    t.setAttribute('aria-selected', 'false');
    t.setAttribute('data-id', it.id);
    const pic = el('div', 'pic');
    const skel = el('div', 'skel');
    skel.append(T.mark(doc, 'mark'));
    const img = el('img');
    img.setAttribute('alt', it.title);
    img.setAttribute('decoding', 'async');
    img.hidden = true;
    const err = el('div', 'err');
    err.setAttribute('role', 'alert');
    err.hidden = true;
    const errText = el('p');
    const retry = button('btn', 'Retry');
    retry.addEventListener('click', (e) => { e.stopPropagation?.(); retryTile(it.id); });
    err.append(T.mark(doc, 'mark'), errText, retry);
    // The tick box picks the item; a click anywhere else on the picture opens it in 3D.
    const tick = button('check', icon('tick'), 'Pick this item');
    tick.setAttribute('role', 'checkbox');
    tick.setAttribute('aria-label', `Pick ${it.title}`);
    tick.setAttribute('tabindex', '-1');
    tick.addEventListener('click', (e) => { e.stopPropagation?.(); setFocus(order.indexOf(it.id), false); togglePick(it.id); });
    const badge = el('span', 'badge');
    badge.hidden = true;
    pic.append(skel, img, err, tick, badge);
    pic.setAttribute('title', 'View in 3D');
    pic.addEventListener('click', () => { setFocus(order.indexOf(it.id), false); openSolo(it); });
    const cap = el('div', 'cap');
    if (it.grade?.float) {
      const fbar = el('div', 'fbar');
      fbar.setAttribute('aria-hidden', 'true');
      fbar.style.setProperty('background', it.grade.float.bar);
      const at = el('span', 'at');
      at.style.setProperty('left', `${it.grade.float.at}%`);
      fbar.append(at);
      cap.append(fbar);
    }
    const name = el('div', 'name', it.label.title);
    name.setAttribute('title', it.label.title);
    const detail = el('div', 'detail', it.label.detail);
    detail.setAttribute('title', it.label.detail);
    cap.append(name, detail);
    t.append(pic, cap);
    t.addEventListener('focus', () => { const i = order.indexOf(it.id); if (i >= 0) focusIdx = i; });
    it.el = { t, skel, img, err, errText, retry, tick, badge };
  }

  // What tile `it` shows in the current view: the HQ still once it is here,
  // else the standard one, and a badge for HQ on its way or refused.
  function shown(it) {
    const hq = tiles.get(tileSub(view, 'hq', it.id));
    const std = tiles.get(tileSub(view, 'standard', it.id));
    if (hq?.status === 'ready') return { cur: hq, quality: 'hq', hq };
    return { cur: std ?? { status: 'loading' }, quality: 'standard', hq };
  }

  function renderTile(it) {
    if (!it.el) return;
    const { t, skel, img, err, errText, tick, badge } = it.el;
    const { cur, quality, hq } = shown(it);
    const on = picked.has(it.id);
    t.className = `tile${on ? ' on' : ''}`;
    t.setAttribute('aria-selected', String(on));
    tick.setAttribute('aria-checked', String(on));
    t.setAttribute('aria-label', `${it.label.title}${it.label.detail ? `, ${it.label.detail}` : ''}${on ? ', picked' : ''}`);
    skel.hidden = cur.status !== 'loading';
    err.hidden = cur.status !== 'failed';
    if (cur.status === 'failed') errText.textContent = failureText(cur.reason);
    if (cur.status === 'ready') {
      if (img.getAttribute('src') !== cur.src) img.setAttribute('src', cur.src);
      img.hidden = false;
    } else {
      img.hidden = true;
    }
    // The badge: HQ when the HQ still shows, a pulse while one is on its way,
    // and red when it was refused (the title says why).
    badge.removeAttribute('title');
    if (quality === 'hq') { badge.className = 'badge hq'; badge.textContent = 'HQ'; badge.hidden = false; }
    else if (hq?.status === 'loading') { badge.className = 'badge hq busy'; badge.textContent = 'HQ'; badge.hidden = false; }
    else if (hq?.status === 'failed') {
      badge.className = 'badge bad'; badge.textContent = 'HQ failed'; badge.hidden = false;
      badge.setAttribute('title', failureText(hq.reason));
    } else badge.hidden = true;
  }

  function renderBar() {
    const n = items.length;
    const ready = items.filter((it) => shown(it).cur.status === 'ready').length;
    const failed = items.filter((it) => shown(it).cur.status === 'failed').length;
    const progress = ready + failed < n ? `${ready} of ${n} rendered` : failed ? `${failed} failed` : `${VIEW_LABEL[view]} view`;
    sub.textContent = `${n} item${n === 1 ? '' : 's'}${siteName ? ` from ${siteName}` : ''} · ${progress}`;
    for (const v of COMPARE_VIEWS) {
      viewBtn[v].className = v === view ? 'on' : '';
      viewBtn[v].setAttribute('aria-checked', String(v === view));
    }
    const k = picked.size;
    pickedText.textContent = '';
    if (k) { pickedText.append(el('b', null, String(k)), ` of ${n} picked`); } else pickedText.append('Tick items to compare in 3D');
    pickAll.hidden = k === n;
    pickNone.hidden = k === 0;
    hqBtn.className = `btn${ask ? ' on' : ''}`;
    hqBtn.setAttribute('aria-expanded', String(Boolean(ask)));
    hqBtn.setAttribute('title', k ? `Re-render the ${k} picked in HQ. Says what it uses first.` : 'Re-render every item in HQ. Says what it uses first.');
    const ids3 = pick3d(picked);
    threeBtn.disabled = !ids3;
    threeCount.textContent = String(k || 0);
    threeCount.hidden = !k || !ids3;
    threeBtn.setAttribute('title', ids3 ? `Open the ${ids3.length} picked side by side in 3D`
      : k > COMPARE_3D_MAX ? `3D shows up to ${COMPARE_3D_MAX} at once; ${k} are picked.` : `Tick 1 to ${COMPARE_3D_MAX} items to see them side by side in 3D.`);
    const canSave = savable();
    saveBtn.disabled = !canSave.ok;
    saveBtn.setAttribute('title', canSave.ok ? 'Save the tiles on screen as one PNG' : canSave.why);
  }

  function renderAll() {
    for (const it of items) renderTile(it);
    renderBar();
    renderAsk();
  }

  function setNote(text) {
    note = text || '';
    noteBar.textContent = note;
    noteBar.hidden = !note;
  }

  // ---- the order and the fit ---------------------------------------------------------------
  function reorder() {
    const entries = sortEntries(items.map((it) => ({ item: it.item, order: it.order, id: it.id })), sort, reverse);
    order = entries.map((e) => e.id);
    grid.textContent = '';
    order.forEach((id, i) => {
      const it = byId.get(id);
      it.el.t.setAttribute('style', `animation-delay: ${Math.min(i, 11) * 25}ms`);
      grid.append(it.el.t);
    });
    setFocus(Math.min(focusIdx, order.length - 1), false);
  }

  function fit() {
    if (closed || mode !== 'grid') return;
    const w = (Number(stage.clientWidth) || Number(win?.innerWidth) || 1280) - STAGE_PAD * 2;
    const hgt = (Number(stage.clientHeight) || (Number(win?.innerHeight) || 800) - 56) - STAGE_PAD * 2;
    const g = gridFit({ n: items.length, width: w, height: hgt, captionH: CAPTION_H, gap: GAP });
    cols = g.cols;
    grid.style.setProperty('grid-template-columns', `repeat(${g.cols}, ${g.tileW}px)`);
    stage.className = g.scroll ? 'stage' : 'stage fill';
  }

  // ---- focus and picking ---------------------------------------------------------------------
  function setFocus(i, move = true) {
    if (!order.length) return;
    focusIdx = Math.max(0, Math.min(order.length - 1, i));
    // One tile, and its tick box, in the Tab order at a time.
    order.forEach((id, k) => { for (const x of [byId.get(id).el.t, byId.get(id).el.tick]) x.setAttribute('tabindex', k === focusIdx ? '0' : '-1'); });
    if (move) byId.get(order[focusIdx]).el.t.focus?.({ preventScroll: false });
  }

  function togglePick(id) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id); else next.add(id);
    picked = next;
    renderTile(byId.get(id));
    renderBar();
    if (ask) askPlan();
  }

  grid.addEventListener('keydown', (e) => {
    // Keys on a tile itself; a tile's Retry button keeps its own.
    if (mode !== 'grid' || e.target?.getAttribute?.('role') !== 'gridcell') return;
    const to = moveFocus(focusIdx, e.key, order.length, cols);
    if (to !== null) { e.preventDefault?.(); setFocus(to); return; }
    if (e.key === ' ') { e.preventDefault?.(); togglePick(order[focusIdx]); }
    if (e.key === 'Enter') { e.preventDefault?.(); openSolo(byId.get(order[focusIdx])); }
  });

  // ---- the stills ------------------------------------------------------------------------------
  /** Ask the background for `ids` at this view and quality; a failed one is asked again when `retry`. */
  function want(v, quality, ids, { retry = false } = {}) {
    const go = ids.filter((id) => {
      const cur = tiles.get(tileSub(v, quality, id));
      return !cur || (retry && cur.status === 'failed');
    });
    if (!go.length) return;
    for (const id of go) tiles.set(tileSub(v, quality, id), { status: 'loading' });
    const ok = opts.send({ type: 'compare-want', items: go.map((id) => byId.get(id).item), view: v, quality });
    if (!ok) for (const id of go) tiles.set(tileSub(v, quality, id), { status: 'failed', reason: { status: 0, code: 'extension_reloaded' } });
  }

  function retryTile(id) {
    const { quality } = shown(byId.get(id));
    want(view, quality, [id], { retry: true });
    renderTile(byId.get(id));
    renderBar();
  }

  // Stills still on their way for a view the view has moved off are handed
  // back, so the queue can cancel them.
  function release(keys) {
    if (!keys.length) return;
    for (const k of keys) tiles.delete(k);
    opts.send({ type: 'compare-release', ids: keys });
  }
  const loadingKeys = (pred = () => true) => [...tiles].filter(([k, t]) => t.status === 'loading' && pred(k)).map(([k]) => k);

  function setView(v) {
    if (!COMPARE_VIEWS.includes(v) || v === view) return;
    release(loadingKeys((k) => parseTileSub(k)?.view === view));
    view = v;
    view3 = v;
    closeAsk();
    want(view, 'standard', items.map((it) => it.id));
    renderAll();
  }

  /** A picture or a failure from the background, for one tile. */
  function deliver(subName, result) {
    if (closed) return;
    const s = parseTileSub(subName);
    if (!s || !byId.has(s.listingId)) return;
    const key = tileSub(s.view, s.quality, s.listingId);
    const cur = tiles.get(key);
    if (!cur || cur.status === 'ready') return; // released, or already here
    const src = typeof result?.src === 'string' ? result.src : null;
    tiles.set(key, src && src.startsWith('data:image/')
      ? { status: 'ready', src }
      : { status: 'failed', reason: result?.reason && typeof result.reason === 'object' ? result.reason : { status: 0, code: 'not_an_image' } });
    if (s.view === view) { renderTile(byId.get(s.listingId)); renderBar(); }
  }

  // ---- HQ ----------------------------------------------------------------------------------------
  const hqHere = (id) => {
    const t = tiles.get(tileSub(view, 'hq', id));
    return t && t.status !== 'failed';
  };

  function openAsk() {
    // Focus goes to the question once it can be answered: Re-render in HQ
    // when it can start, Cancel when it cannot.
    ask = { scope: picked.size ? 'picked' : 'all', reqId: 0, plan: null, ids: [], focus: true };
    askBar.hidden = false;
    askPlan();
    renderBar();
  }

  function closeAsk() {
    if (!ask) return;
    ask = null;
    askBar.hidden = true;
    renderBar();
  }

  function askPlan() {
    if (!ask) return;
    if (ask.scope === 'picked' && !picked.size) ask.scope = 'all';
    const scope = ask.scope === 'picked' ? order.filter((id) => picked.has(id)) : [...order];
    ask.ids = scope.filter((id) => !hqHere(id));
    ask.plan = null;
    ask.reqId = ++planSeq;
    if (ask.ids.length) {
      const ok = opts.send({ type: 'compare-plan', reqId: ask.reqId, items: ask.ids.map((id) => byId.get(id).item), view, quality: 'hq' });
      if (!ok) ask.plan = { error: 'extension_reloaded' };
    }
    renderAsk();
  }

  function renderAsk() {
    if (!ask) return;
    const k = picked.size;
    scopePicked.textContent = `Picked (${k})`;
    scopePicked.disabled = !k;
    scopeAll.textContent = `All (${items.length})`;
    for (const [b, s] of [[scopePicked, 'picked'], [scopeAll, 'all']]) {
      b.className = ask.scope === s ? 'on' : '';
      b.setAttribute('aria-checked', String(ask.scope === s));
    }
    askSay.textContent = '';
    const p = ask.plan;
    let go = false;
    if (!ask.ids.length) {
      askSay.append(ask.scope === 'picked' ? 'The picked items are already in HQ in this view.' : 'Every item is already in HQ in this view.');
    } else if (!p) {
      askSay.append('Working out what it uses…');
    } else if (p.error) {
      askSay.append(failureText({ code: p.error }));
    } else if (p.refusal) {
      askSay.append(failureText(p.refusal));
    } else if (!p.hqTile) {
      askSay.append('HQ stills larger than 1600 px are not offered to this key yet.');
    } else {
      const strong = el('strong', null, hqCostText(p.cost, p.hqTile));
      askSay.append(strong);
      const warn = p.blocked?.code ? failureText(p.blocked)
        : p.cost.overCap ? `This browser session has ${p.remaining} of its ${p.cap} renders left. Raise the session cap in the Inspekt Lens popup, or pick fewer.`
          : '';
      if (warn) askSay.append(el('span', 'warn', warn));
      go = !warn;
    }
    askGo.disabled = !go;
    if (ask.focus && (p || !ask.ids.length)) {
      ask.focus = false;
      (go ? askGo : askCancel).focus?.({ preventScroll: true });
    }
  }

  function confirmHq() {
    if (!ask || askGo.disabled) return;
    const ids = ask.ids;
    hqSize = ask.plan?.hqTile ?? hqSize;
    closeAsk();
    want(view, 'hq', ids, { retry: true });
    renderAll();
  }

  // The background went away (it sleeps, or the extension was reloaded) with
  // the tiles it was rendering and the question it was answering: both are
  // asked again. A tile it had already kept arrives from its cache.
  function resume() {
    if (closed) return;
    const groups = new Map();
    for (const k of loadingKeys()) {
      const s = parseTileSub(k);
      if (!s) continue;
      const g = `${s.view}|${s.quality}`;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(s.listingId);
    }
    for (const [g, ids] of groups) {
      const [v, quality] = g.split('|');
      for (const id of ids) tiles.delete(tileSub(v, quality, id));
      want(v, quality, ids);
    }
    if (ask) askPlan();
    renderAll();
  }

  function onMessage(msg) {
    if (closed || !msg || typeof msg !== 'object') return;
    if (msg.type === 'compare-plan' && ask && msg.reqId === ask.reqId) {
      ask.plan = msg.plan && typeof msg.plan === 'object' ? msg.plan : { error: 'no_plan' };
      renderAsk();
    }
  }

  // ---- one item in 3D --------------------------------------------------------------------------------
  // The 3D window a card's 3D button opens (content/modal.js), over the view,
  // with the same frame URL (opts.embed) and the same reasons when it cannot
  // show the item. While it is open the view hears no key and holds no focus;
  // it is inert under the window's own <dialog>.
  let solo = null;
  function openSolo(it) {
    if (closed || solo || mode !== 'grid' || !it) return;
    // Set before the window opens, so its first focus is not pulled back here (focusables).
    solo = { close() {} };
    const m = L.modal.open({
      doc, win, title: it.title, facts: it.facts, studioUrl: it.studioUrl, site, returnFocus: it.el.t,
      onClose: () => { if (solo === m) solo = null; },
    });
    solo = m;
    Promise.resolve(opts.embed(it.item, view)).then((r) => (r?.url ? m.setSrc(r.url) : m.setError(r?.error ?? { code: '' })),
      () => m.setError({ code: 'lens_restarted' }));
  }

  // ---- 3D ------------------------------------------------------------------------------------------
  function open3d() {
    const ids = pick3d(order.filter((id) => picked.has(id)));
    if (!ids || closed) return;
    closeAsk();
    mode = '3d';
    view3 = view;
    spin = false;
    bar.hidden = true;
    bar3.hidden = false;
    grid.hidden = true;
    three.hidden = false;
    stage.className = 'stage fill';
    three.style.setProperty('grid-template-columns', `repeat(${ids.length}, minmax(0, 1fr))`);
    sub3.textContent = `${ids.length} item${ids.length === 1 ? '' : 's'}`;
    panes = ids.map((id) => makePane(byId.get(id)));
    for (const p of panes) three.append(p.el);
    render3Bar();
    backBtn.focus?.({ preventScroll: true });
    for (const p of panes) {
      Promise.resolve(opts.embed(p.it.item, view)).then((r) => {
        if (r?.url) p.setSrc(r.url); else p.setError(r?.error ?? { code: '' });
      }, () => p.setError({ code: 'lens_restarted' }));
    }
  }

  function leave3d() {
    if (mode !== '3d') return;
    for (const p of panes) p.drop();
    panes = [];
    three.textContent = '';
    three.hidden = true;
    grid.hidden = false;
    bar3.hidden = true;
    bar.hidden = false;
    mode = 'grid';
    fit();
    renderAll();
    threeBtn.focus?.({ preventScroll: true });
  }

  function render3Bar() {
    for (const v of COMPARE_VIEWS) view3Btn[v].className = v === view3 ? 'on' : '';
    spinBtn.className = `btn${spin ? ' on' : ''}`;
    spinBtn.setAttribute('aria-pressed', String(spin));
  }

  // Every viewer the same command: the embed takes setView, resetView and
  // setAutorotate from its parent page (web/src/embed/bridge.ts).
  function command(msg) {
    for (const p of panes) {
      if (!p.frame || p.error) continue;
      try { p.frame.contentWindow?.postMessage({ channel: FRAME_CHANNEL, ...msg }, EMBED_ORIGIN); } catch { /* gone */ }
    }
  }

  function makePane(it) {
    const pane = el('div', 'pane');
    const head = el('div', 'pane-head');
    const titles = el('div', 'titles');
    const name = el('div', 'name', it.title);
    name.setAttribute('title', it.title);
    const detail = el('div', 'detail', it.label.detail);
    titles.append(name, detail);
    head.append(titles);
    if (it.studioUrl) {
      const a = el('a', 'btn');
      a.setAttribute('href', it.studioUrl);
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      a.setAttribute('aria-label', `Open ${it.title} in the inspekt.gg studio, in a new tab`);
      a.append(el('span', 'wide', 'Studio'), icon('arrow'));
      head.append(a);
    }
    const st = el('div', 'pane-stage');
    const veil = el('div', 'veil');
    veil.setAttribute('role', 'status');
    veil.append(T.mark(doc, 'mark'), el('span', null, 'Loading the 3D view'), el('div', 'bar2'));
    const perr = el('div', 'perr');
    perr.setAttribute('role', 'alert');
    perr.hidden = true;
    const perrText = el('p');
    const perrCode = el('span', 'code');
    perr.append(T.mark(doc, 'mark'), perrText, perrCode);
    st.append(veil, perr);
    pane.append(head, st);
    const p = {
      it, el: pane, frame: null, error: null, loaded: false,
      setSrc(url) {
        if (closed || p.error || p.frame) return;
        if (typeof url !== 'string' || !url.startsWith(EMBED_PREFIX)) { p.setError({ code: 'bad_url' }); return; }
        p.frame = embedFrame(doc, it.title, url, () => p.markLoaded());
        st.prepend(p.frame);
      },
      setError(err) {
        if (closed) return;
        p.error = { code: String(err?.code ?? ''), message: String(err?.message ?? '') };
        if (p.frame) { p.frame.remove(); p.frame = null; }
        veil.hidden = true;
        perrText.textContent = errorText(p.error, site);
        perrCode.textContent = p.error.code;
        perr.hidden = false;
      },
      markLoaded() {
        if (p.loaded) return;
        p.loaded = true;
        veil.className = 'veil gone';
      },
      drop() { if (p.frame) { p.frame.remove(); p.frame = null; } pane.remove(); },
    };
    return p;
  }

  const onWinMessage = (e) => {
    if (closed || mode !== '3d') return;
    const p = panes.find((x) => x.frame && e.source === x.frame.contentWindow);
    const said = p ? frameSays(e, p.frame) : null;
    if (said === 'escape') leave3d();
    else if (said === 'loaded') p.markLoaded();
    else if (said) p.setError(said);
  };

  // ---- Save picture -------------------------------------------------------------------------------
  function savable() {
    const list = order.map((id) => shown(byId.get(id)).cur);
    if (list.some((c) => c.status === 'loading')) return { ok: false, why: 'Save picture waits for every tile to arrive.' };
    const ready = list.filter((c) => c.status === 'ready');
    if (!ready.length) return { ok: false, why: 'No tile to save.' };
    if (typeof doc.createElement('canvas').getContext !== 'function') return { ok: false, why: 'This browser cannot draw the picture.' };
    return { ok: true };
  }

  function blobOf(dataUrl) {
    const m = /^data:([a-z0-9.+/-]+);base64,(.*)$/i.exec(String(dataUrl ?? ''));
    if (!m) return null;
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1].toLowerCase() });
  }

  function fitText(ctx, text, width) {
    if (ctx.measureText(text).width <= width) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= width) lo = mid; else hi = mid - 1;
    }
    return `${text.slice(0, lo)}…`;
  }

  async function savePicture() {
    if (saving || !savable().ok) return;
    saving = true;
    saveBtn.disabled = true;
    try {
      const list = order.map((id) => ({ it: byId.get(id), s: shown(byId.get(id)) })).filter((x) => x.s.cur.status === 'ready');
      const [tw, th] = list.some((x) => x.s.quality === 'hq') && hqSize ? hqSize : STANDARD_TILE;
      const lay = compareLayout({ n: list.length, tileW: tw, tileH: th, labels: true });
      const canvas = doc.createElement('canvas');
      canvas.width = lay.width;
      canvas.height = lay.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0a0b0e';
      ctx.fillRect(0, 0, lay.width, lay.height);
      const font = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      for (let k = 0; k < list.length; k++) {
        const { it, s } = list[k];
        const r = lay.rect(k);
        const g = ctx.createRadialGradient(r.x + r.w / 2, r.y + r.h / 2, 0, r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) * 0.6);
        g.addColorStop(0, '#1a1d24');
        g.addColorStop(1, '#0e1014');
        ctx.fillStyle = g;
        ctx.fillRect(r.x, r.y, lay.cell.w, lay.cell.h);
        const blob = blobOf(s.cur.src);
        if (blob) {
          let bmp;
          try { bmp = await createImageBitmap(blob, { resizeWidth: r.w, resizeHeight: r.h, resizeQuality: 'high' }); } catch { bmp = await createImageBitmap(blob); }
          ctx.drawImage(bmp, r.x, r.y, r.w, r.h);
          bmp.close?.();
        }
        const padX = Math.round(lay.labelH * 0.16);
        ctx.fillStyle = '#f3f5f9';
        ctx.font = `600 ${Math.max(8, Math.round(lay.labelH * 0.3))}px ${font}`;
        ctx.fillText(fitText(ctx, it.label.title, r.w - padX * 2), r.x + padX, r.labelY + Math.round(lay.labelH * 0.42));
        ctx.fillStyle = '#b9bfcb';
        ctx.font = `${Math.max(7, Math.round(lay.labelH * 0.24))}px ${font}`;
        ctx.fillText(fitText(ctx, it.label.detail, r.w - padX * 2), r.x + padX, r.labelY + Math.round(lay.labelH * 0.8));
      }
      const size = Math.max(7, Math.round(lay.footH * 0.42));
      const y = lay.height - Math.round(lay.footH * 0.4);
      const when = new Date().toISOString().slice(0, 10);
      ctx.font = `${size}px ${font}`;
      ctx.fillStyle = '#8a91a1';
      ctx.fillText(`${list.length} item${list.length === 1 ? '' : 's'}${siteName ? ` from ${siteName}` : ''} · ${VIEW_LABEL[view]} · ${when}`, lay.pad, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#ff6b2c';
      ctx.fillText('Rendered by inspekt.gg', lay.width - lay.pad, y);
      const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) throw new Error('the browser made no file');
      const url = URL.createObjectURL(blob);
      const a = el('a');
      a.setAttribute('href', url);
      a.setAttribute('download', `inspekt-compare-${(siteName || 'page').replace(/[^a-z0-9.-]/gi, '')}-${view}-${when}.png`);
      w.root.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } finally {
      saving = false;
      renderBar();
    }
  }

  // ---- focus, keys and closing ---------------------------------------------------------------------
  const visible = (x) => x && !x.hidden && !x.disabled;
  function focusables() {
    if (solo) return [];
    if (mode === '3d') return [backBtn, ...COMPARE_VIEWS.map((v) => view3Btn[v]), resetBtn, spinBtn, close3, ...panes.map((p) => p.frame)].filter(visible);
    const tile = order.length ? byId.get(order[focusIdx]).el : null;
    const askers = ask ? [...askSeg.children, askCancel, askGo] : [];
    return [...COMPARE_VIEWS.map((v) => viewBtn[v]), sortSel, pickAll, pickNone, hqBtn, threeBtn, saveBtn, closeBtn, ...askers, tile?.t, tile?.tick].filter(visible);
  }
  // Escape closes the HQ question, then leaves 3D, then closes the view. The
  // 3D window over the view takes its own Escape (content/modal.js).
  const onDocKey = (e) => {
    if (closed || solo || e.key !== 'Escape') return;
    e.preventDefault?.();
    e.stopPropagation?.();
    if (ask) { closeAsk(); hqBtn.focus?.({ preventScroll: true }); } else if (mode === '3d') leave3d(); else close();
  };

  function close() {
    if (closed) return;
    solo?.close();
    leave3d();
    release(loadingKeys());
    closed = true;
    win.removeEventListener?.('message', onWinMessage);
    win.removeEventListener?.('resize', fit);
    try { resizer?.disconnect(); } catch { /* none */ }
    w.remove(opts.returnFocus);
    try { opts.onClose?.(); } catch { /* the caller's own trouble */ }
  }

  closeBtn.addEventListener('click', close);

  // ---- start -------------------------------------------------------------------------------------
  const w = buildWindow({
    doc, win, tag: TAG, css: CSS, labelledBy: 'il-cmp-title', box: shell, content: [bar, bar3, askBar, noteBar, stage],
    focusables, onKey: onDocKey, close,
  });
  for (const it of items) buildTile(it);
  reorder();
  want(view, 'standard', items.map((it) => it.id));
  renderAll();
  win.addEventListener?.('message', onWinMessage);
  win.addEventListener?.('resize', fit);
  const modal = w.show();
  const RO = globalThis.ResizeObserver;
  const resizer = typeof RO === 'function' ? new RO(() => fit()) : null;
  resizer?.observe(stage);
  fit();
  setFocus(0);

  return {
    host: w.host,
    deliver,
    onMessage,
    resume,
    close,
    state: () => ({
      open: !closed, modal, mode, solo: Boolean(solo), view, cols, focus: order[focusIdx] ?? null, order: [...order], picked: [...picked],
      ask: ask ? { scope: ask.scope, ids: [...ask.ids], plan: ask.plan } : null,
      tiles: Object.fromEntries([...tiles].map(([k, t]) => [k, t.status])),
      panes: panes.map((p) => ({ id: p.it.id, src: p.frame ? p.frame.getAttribute('src') : null, error: p.error, loaded: p.loaded })),
    }),
  };
}
