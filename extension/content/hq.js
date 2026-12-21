// extension/content/hq.js: the HQ view (extension-tier). On an item's own view
// (CSFloat's listing dialog or page, tradeit.gg's details popup) an "HQ" button
// sits beside the 3D button. Pressing it shows the item's front and back at
// 1200 x 630 (lib/params.js HQ_SIZE) in a window over the page.
//
// Imported by content/isolated.js after content/theme.js and content/modal.js
// and before content/runtime.js, which places the button (scanDetail), asks the
// background for the two pictures (port message 'hq'), and hands each one, or
// the reason it failed, to the open window. The background queues them like
// any render, with { always: true } so they go out with the grid toggle off
// (lib/queue.js), and each counts as one render.
//
// THE WINDOW is the "View in 3D" window's (content/modal.js buildItemWindow,
// with its look), with the two sides in it, for the same reasons
// (lens-compare, 5 October):
//   - a <dialog> opened with showModal(), in the browser's top layer, so it is
//     drawn over CSFloat's listing dialog (an Angular CDK overlay in the top
//     layer itself) rather than under it, and the page, that dialog included,
//     is inert while it is open. Until 5 October the view was a fixed host at
//     z-index 2147483647, which a top-layer dialog covers.
//   - a closed shadow root that starts from the theme's ':host { all: initial }'
//     (content/theme.js), hung off <html>, so the page's styles and its own
//     dialog's Escape and outside-click listeners never reach it
//   - Escape closes it, seen by a capture listener on the document before a
//     site's own; the arrow keys switch sides
//   - focus stays inside: a sentinel before and after the panel wraps Tab and
//     Shift+Tab, focus that lands elsewhere in the page comes back, opening
//     focuses the close button and closing gives focus back to the HQ button
//   - the page does not scroll under it, and gets each style attribute back
//     exactly when it closes
//
// Written against a small part of the DOM (createElement, createElementNS,
// setAttribute, append, addEventListener, attachShadow, focus, remove,
// textContent, hidden, className, style.setProperty) so tests/extension/
// hq-test.js can drive it with tests/extension/fake-dom.js.
//
// L.hq.button(doc, onPress)        the HQ button, a host element to insert
// L.hq.open({ doc, win, title, facts, studioUrl, returnFocus, onClose })
//                                  shows the window; -> { host, set, show, close, state }
//   set(view, { src })             a picture arrived, as a data: URL
//   set(view, { reason })          it failed: { status, code } as the queue says
// L.hq.message(reason)             the sentence a failure shows

import { failureText } from '../lib/compare.js';

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.modal || L.hq) return;

  const VIEWS = ['front', 'back'];
  const LABEL = { front: 'Front', back: 'Back' };
  const BUTTON_TAG = 'inspekt-lens-hq';
  const OVERLAY_TAG = 'inspekt-lens-hq-view';
  const STUDIO_PREFIX = 'https://inspekt.gg/';
  // STOP_EVENTS: the events a site's own handlers listen for, stopped at our hosts.
  const { STOP_EVENTS, buildItemWindow, studioLink, windowCss } = L.modal;

  // The sentence for a failure: Compare's (lib/compare.js failureText), but for
  // the codes below, and closing the window is the way to try again. Two codes
  // Compare words for itself take the generic sentence here.
  const HQ_WORDS = {
    text: {
      no_key: 'HQ views need your secret key (cs2sk_). Copy it from your dashboard at inspekt.gg (the Extension key tab on Lens, Keys & origins on other plans) into the Inspekt Lens popup.',
      key_disabled: 'This key has been disabled. Email hello@inspekt.gg if that is unexpected.',
      quota_exceeded: "This key has used this billing period's renders. They come back when the period resets. After a move to a larger plan, press Retry now in the Inspekt Lens popup.",
      extension_reloaded: null,
      hq_unavailable: null,
    },
    retry: 'Close this and press HQ again to retry.',
    pause: 'Close this and press HQ again in a minute.',
  };
  const message = (reason) => failureText(reason, HQ_WORDS);

  // The same look as the 3D button (content/runtime.js PILL_CSS): near-black
  // glass, a hairline, the site's 3 px corner, the accent on hover and focus.
  const BUTTON_CSS = `
    button {
      display: inline-flex; align-items: center; gap: 4px;
      height: 20px; padding: 0 7px; margin: 0;
      border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-1);
      background: var(--il-surface-glass-strong); color: var(--il-text-hi);
      font: 650 10px/1 var(--il-font-ui); letter-spacing: 0.07em; text-transform: uppercase;
      white-space: nowrap; cursor: pointer;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
      transition: border-color var(--il-t-fast), background var(--il-t-fast);
    }
    button:hover { border-color: var(--il-accent); background: rgba(13, 15, 20, 0.98); }
    button:focus-visible { outline: 2px solid var(--il-accent); outline-offset: 2px; }
    .hq { color: var(--il-accent-hot); }
  `;

  const stop = (e) => e.stopPropagation();

  function button(doc, onPress) {
    const host = doc.createElement(BUTTON_TAG);
    host.setAttribute('style', 'all: initial; display: inline-block; vertical-align: middle; align-self: center; margin: 0 0 0 6px; line-height: 0;');
    const root = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = L.theme.TOKENS_CSS + BUTTON_CSS;
    const b = doc.createElement('button');
    b.setAttribute('type', 'button');
    const word = doc.createElement('span');
    word.className = 'hq';
    word.textContent = 'HQ';
    b.append(word);
    b.setAttribute('title', "This item's front and back at 1200 x 630 on inspekt.gg: two renders from your key");
    b.setAttribute('aria-label', "Show this item's front and back in high quality");
    b.addEventListener('click', (e) => { e.preventDefault?.(); onPress(b); });
    root.append(style, b);
    for (const t of STOP_EVENTS) host.addEventListener(t, stop);
    host.button = b; // where focus goes back to when the window closes
    return host;
  }

  // The window's own look, after the one it shares with the 3D window
  // (content/modal.js windowCss): the side tabs, the studio link, the stage
  // and the note at its foot.
  const CSS = `
  .tabs {
    display: inline-flex; flex: none; padding: 2px; gap: 2px;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-2);
    background: var(--il-surface-raise);
  }
  .tab {
    padding: 4px 12px; margin: 0;
    border: 0; border-radius: var(--il-r-1);
    background: transparent; color: var(--il-text-mid);
    font: 650 11px/1.2 var(--il-font-ui); letter-spacing: 0.07em; text-transform: uppercase; cursor: pointer;
  }
  .tab:hover { color: var(--il-text-hi); }
  .tab.on { background: var(--il-accent-dim); color: var(--il-accent-hot); }
  .tab.bad { color: var(--il-danger); }
  .ghost {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-1);
    background: var(--il-surface-raise); color: var(--il-text-hi);
    font: 600 12px/1.2 var(--il-font-ui); text-decoration: none; white-space: nowrap; cursor: pointer;
  }
  .ghost:hover { background: var(--il-surface-raise-hover); }
  .ghost svg { width: 12px; height: 12px; flex: none; }
  .tab:focus-visible, .ghost:focus-visible, .close:focus-visible { outline: 2px solid var(--il-accent); outline-offset: 2px; }
  .stage {
    position: relative; display: flex; align-items: center; justify-content: center;
    width: 100%; aspect-ratio: 1200 / 630; max-height: calc(100vh - 48px - 96px); min-height: 200px;
    background: radial-gradient(ellipse at center, #1a1d24 0%, var(--il-bg-0) 75%);
  }
  .stage img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
  .status {
    display: flex; flex-direction: column; align-items: center; gap: 12px;
    margin: 0; padding: 0 24px; max-width: 60ch; text-align: center; color: var(--il-text-mid);
  }
  .status .mark { width: 36px; height: 36px; }
  .status.loading .mark-item, .status.loading .mark-lit { animation: il-pulse 1.2s ease-in-out infinite; }
  .status.failed .mark-item, .status.failed .mark-lit { fill: var(--il-danger); }
  .foot { margin: 0; padding: 8px 16px 10px; border-top: 1px solid var(--il-hairline); font-size: 12px; color: var(--il-text-dim); }
  @media (prefers-reduced-motion: reduce) {
    .backdrop, .panel, .status.loading .mark-item, .status.loading .mark-lit { animation: none; }
  }
  @media (max-width: 640px) {
    .head { flex-wrap: wrap; padding: 8px 8px 8px 12px; gap: 8px; }
    .ghost .long { display: none; }
    .stage { flex: 1 1 auto; aspect-ratio: auto; max-height: none; }
  }
  `;

  /**
   * Show the HQ window. `onClose` runs once, whichever way it closes: the
   * close button, Escape, a click on the backdrop, the browser's own close
   * request, or close() from runtime.js.
   */
  function open(opts) {
    const { doc, win } = opts;
    const T = L.theme;
    const name = String(opts.title || 'This item');
    const facts = Array.isArray(opts.facts) ? opts.facts : [];
    const studioUrl = typeof opts.studioUrl === 'string' && opts.studioUrl.startsWith(STUDIO_PREFIX) ? opts.studioUrl : null;
    const views = { front: { status: 'loading' }, back: { status: 'loading' } };
    let shown = 'front';
    let closed = false;

    const el = (tag, cls, text) => {
      const e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    };

    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Side');
    const tabOf = {};
    for (const v of VIEWS) {
      const t = el('button', 'tab', LABEL[v]);
      t.setAttribute('type', 'button');
      t.setAttribute('role', 'tab');
      t.addEventListener('click', () => show(v));
      tabs.append(t);
      tabOf[v] = t;
    }
    const studio = studioUrl ? studioLink(doc, 'ghost', studioUrl) : null;

    const stage = el('div', 'stage');
    const imgOf = {};
    for (const v of VIEWS) {
      const img = el('img');
      img.setAttribute('alt', `${name}, ${LABEL[v].toLowerCase()}`);
      img.hidden = true;
      stage.append(img);
      imgOf[v] = img;
    }
    const status = el('div', 'status loading');
    status.setAttribute('role', 'status');
    const statusText = el('p');
    status.append(T.mark(doc, 'mark'), statusText);
    stage.append(status);

    const foot = el('p', 'foot', 'Front and back at 1200 x 630: two renders from your key, each kept on this computer for 24 hours.');

    const focusables = () => [...VIEWS.map((v) => tabOf[v]), studio, w.closeBtn].filter((x) => x && !x.hidden);
    // Escape closes it; the arrow keys switch sides.
    const onDocKey = (e) => {
      if (closed) return;
      if (e.key === 'Escape') {
        e.preventDefault?.();
        e.stopPropagation?.();
        close();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault?.();
        show(shown === 'front' ? 'back' : 'front');
      }
    };

    function render() {
      for (const v of VIEWS) {
        const on = v === shown;
        tabOf[v].className = `tab${on ? ' on' : ''}${views[v].status === 'failed' ? ' bad' : ''}`;
        tabOf[v].setAttribute('aria-selected', String(on));
        const img = imgOf[v];
        if (views[v].status === 'ready' && img.getAttribute('src') !== views[v].src) img.setAttribute('src', views[v].src);
        img.hidden = !(on && views[v].status === 'ready');
      }
      const cur = views[shown];
      status.hidden = cur.status === 'ready';
      status.className = `status ${cur.status}`;
      statusText.textContent = cur.status === 'loading' ? `Rendering the ${shown}…`
        : cur.status === 'failed' ? cur.text : '';
    }

    function show(v) {
      if (closed || !VIEWS.includes(v)) return;
      shown = v;
      render();
    }

    function set(v, result) {
      if (closed || !VIEWS.includes(v)) return;
      const src = typeof result?.src === 'string' ? result.src : null;
      views[v] = src && src.startsWith('data:image/')
        ? { status: 'ready', src }
        : { status: 'failed', text: message(result?.reason) };
      render();
    }

    function close() {
      if (closed) return;
      closed = true;
      w.remove(opts.returnFocus);
      try { opts.onClose?.(); } catch { /* the caller's own trouble */ }
    }

    const w = buildItemWindow({
      doc, win, tag: OVERLAY_TAG, css: windowCss(1248) + CSS, titleId: 'il-hq-title', title: name, facts,
      label: `${name}, front and back`, closeLabel: 'Close', middle: [tabs], actions: studio ? [studio] : [],
      body: [stage, foot], focusables, onKey: onDocKey, close,
    });
    render();
    const modal = w.show();
    w.closeBtn.focus?.({ preventScroll: true });

    return {
      host: w.host,
      set,
      show,
      close,
      state: () => ({ shown, closed, modal, views: JSON.parse(JSON.stringify(views)) }),
    };
  }

  L.hq = { button, open, message, VIEWS, TAG: OVERLAY_TAG };
})();
