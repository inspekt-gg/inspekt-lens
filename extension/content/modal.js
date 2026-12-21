// extension/content/modal.js: the "View in 3D" window. A click on an item's 3D
// link opens it over the marketplace page, with inspekt.gg's embeddable viewer
// (server/routes/embed.js, web/src/embed/) for that exact item in a frame, and
// a link that opens the full studio in a new tab.
//
// WHY THE EMBED, IN A FRAME OF THE PAGE'S OWN. The studio refuses to be framed
// (X-Frame-Options: SAMEORIGIN and frame-ancestors 'self', server/csp.js); the
// embed is the page built to be framed on other sites. It takes the studio
// link's item parameters, and with a key it sends frame-ancestors naming the
// key's websites, and serves only a request whose Referer names one of them
// (server/gate.js). So the frame is put in the marketplace page itself, with
// referrerpolicy="strict-origin", which sends https://csfloat.com/ or
// https://tradeit.gg/ even on tradeit.gg, whose pages send Referrer-Policy:
// same-origin. Neither site sends a Content-Security-Policy (checked on 5
// October 2026), so no frame-src stands in the way. A frame inside an
// extension page would name chrome-extension://<id> instead, which no key can
// list (server/tenants.js validOrigin takes http and https only).
//
// STEAM'S POLICY (ext-steam, 10 December 2026). steamcommunity.com sends a
// Content-Security-Policy whose frame-src leaves inspekt.gg out. Chrome 148
// loaded a frame made here, in the extension's isolated world, all the same;
// a browser that holds that frame to the page's policy refuses it. A site whose
// adapter names frameFallback: 'extension-page' (sites/steam.js) opens the
// window with opts.frameHost, the URL of content/frame-host.html. The direct
// frame comes first. When the page reports a frame-src violation for our
// origin, or the frame has posted nothing on 'cs2embed' after FALLBACK_MS, the
// window makes its frame once more, on that page with the embed's URL in its
// hash: the page frames the embed and passes its messages on. From then on the
// window takes the frame's messages from the extension's origin too.
//
// The frame's URL carries a key the page can read (lib/params.js
// buildEmbedUrl): a token that lasts 10 minutes, minted with the secret key
// (background.js embedCredential), or the free pass (cs2xf_) the background
// gives a window when there is no key or the server refuses the key for the
// viewer (ext-free, 10 December 2026). The secret key itself never reaches
// the page.
//
// TWO REFUSALS THE WINDOW GETS PAST, ONCE EACH (ext-free). The frame says why
// it refused with an 'error' message. When the frame carried a key's own token
// and says key_unknown, plan_required, not_in_plan or quota_exceeded, the
// window drops the frame, keeps its veil and asks opts.retry({ mode: 'free' })
// for a free pass: the same viewer, with the free tier's own chrome and no
// embed commands (the window sends none, only the compare view does). When
// the frame says token_expired or token_invalid, it asks once for a fresh token
// of the same kind. If the answer is a refusal, the window shows it, except
// after a key's refusal, where the key's reason is shown.
//
// ISOLATION. Everything is built in a closed shadow root that starts with the
// theme's ':host { all: initial }' (content/theme.js), so the page's styles do
// not reach in and ours do not reach out. The host hangs off <html>, not
// <body>: a site's own dialog (CSFloat's is Angular CDK) listens for Escape and
// outside clicks on <body>, and nothing in here passes through it. The events
// a site listens for stop at the host as well.
//
// THE TOP LAYER. The window is a <dialog> opened with showModal(). CSFloat's
// listing dialog is an Angular CDK overlay, which since CDK 19 is a popover in
// the browser's top layer, and a top-layer element is drawn over any z-index:
// on 5 October 2026 a fixed host at z-index 2147483647 opened from that
// dialog's 3D link was hidden behind it. A modal <dialog> opened after it is
// drawn over it, and the rest of the page, that dialog included, is inert
// until ours closes, so neither a click nor focus can reach it.
//
// WHILE IT IS OPEN:
//   - Escape closes it. A keydown anywhere in the page is seen first by a
//     capture listener on the document; one inside the frame never reaches
//     the page, so content/embed-frame.js, which runs in the frame, posts
//     { channel: KEYS_CHANNEL, type: 'escape' } to it.
//   - a click on the backdrop closes it, when the press started there too
//   - focus stays inside: a sentinel before and after the panel wraps Tab and
//     Shift+Tab (Tab out of the frame's last control lands on the end
//     sentinel), and focus that lands anywhere else in the page is brought
//     back. Opening focuses the close button; closing gives focus back to the
//     link that opened it.
//   - the page does not scroll: overflow hidden on <html> and <body>, with the
//     scrollbar's width given back as padding so the page does not shift.
//     Closing puts each style attribute back exactly (lockScroll).
//   - the frame's messages (web/src/embed/bridge.ts, channel 'cs2embed'),
//     taken only from its own window and https://inspekt.gg: 'ready' or
//     'loaded' lifts the loading veil, 'error' (a key the server refused)
//     shows why in the window's own words, with the studio link.
//
// L.modal.open({ doc, win, title, facts, studioUrl, site, returnFocus, onClose, retry, frameHost })
//     -> { host, setSrc(url, free), setError({ code, message }), close(), state() }
//     retry({ mode, fresh }) -> Promise of { url, free } or { error }: another
//     frame URL after a refusal (above); without it a refusal is shown at once
//     frameHost: content/frame-host.html's URL, or null (Steam's policy, above)
// L.modal.lockScroll(doc, win) -> unlock()
// L.modal.errorText({ code, message }, site, free)
// L.modal.showDialog(dialog) -> in the top layer?; L.modal.dismiss({ dialog, host,
//     unlock, returnFocus }); L.modal.lineIcon(doc, pathData); L.modal.STOP_EVENTS:
//     the parts content/hq.js and content/compare-view.js build their windows from
//
// Written against a small part of the DOM (createElement, createElementNS,
// setAttribute, append, addEventListener, attachShadow, focus, remove,
// textContent, hidden, className, style.setProperty) so tests/extension can
// drive it with a fake document.

(function () {
  'use strict';
  const L = globalThis.__inspektLens || (globalThis.__inspektLens = {});
  if (L.modal) return;

  const TAG = 'inspekt-lens-modal';
  const EMBED_ORIGIN = 'https://inspekt.gg';
  const EMBED_PREFIX = `${EMBED_ORIGIN}/embed?`;
  const STUDIO_PREFIX = 'https://inspekt.gg/'; // where "Open in inspekt.gg" may point
  const FRAME_CHANNEL = 'cs2embed'; // web/src/embed/bridge.ts CHANNEL
  const KEYS_CHANNEL = 'inspekt-lens/embed-keys'; // content/embed-frame.js
  // What the frame says when it refuses a key for the viewer (background.js
  // KEY_REFUSED is the same list), and when it will not take a token.
  const KEY_REFUSED = ['key_unknown', 'plan_required', 'not_in_plan', 'quota_exceeded'];
  const TOKEN_REFUSED = ['token_expired', 'token_invalid'];
  // How long a direct frame may stay silent before the window moves it into
  // opts.frameHost. content/embed-frame.js posts 'alive' when the frame's
  // document starts, before the viewer's own script has arrived, and the embed
  // posts 'progress' as soon as its page runs; either one ends the wait.
  const FALLBACK_MS = 8000;
  // How long the frame in opts.frameHost may stay silent before the window
  // says the viewer could not open here (the review of 10 December 2026: with
  // no second timer a page that refused that frame too left the veil up).
  const HOST_MS = 15000;
  // The events a site's own handlers listen for, stopped at the host.
  const STOP_EVENTS = ['click', 'auxclick', 'dblclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
    'touchstart', 'touchend', 'keydown', 'keyup', 'keypress', 'wheel'];

  // The window this one and content/hq.js's both draw, at most `width` px
  // wide. The <dialog> itself is only the top-layer box: the whole viewport,
  // no chrome of its own. The backdrop and the panel inside it draw the
  // window, and the panel's head holds the brand mark, the item's name and
  // facts, and the close button. On a phone the panel is the whole screen.
  const windowCss = (width) => `
  dialog.window {
    position: fixed; inset: 0;
    width: 100%; height: 100%; max-width: none; max-height: none;
    margin: 0; padding: 0; border: 0; overflow: hidden;
    background: transparent; color: inherit;
  }
  dialog.window::backdrop { background: transparent; }
  dialog.window:focus { outline: none; }
  .backdrop {
    position: fixed; inset: 0;
    display: flex; align-items: center; justify-content: center;
    padding: 24px;
    background: var(--il-veil);
    -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
    overscroll-behavior: contain;
    font: 13px/1.5 var(--il-font-ui); color: var(--il-text-hi);
    -webkit-font-smoothing: antialiased;
    animation: il-fade var(--il-t-med) var(--il-ease-out);
  }
  [hidden] { display: none !important; }
  .sentinel { position: absolute; width: 1px; height: 1px; overflow: hidden; opacity: 0; }
  .panel {
    position: relative;
    display: flex; flex-direction: column;
    width: min(${width}px, 100%); max-height: 100%; min-width: 0;
    background: var(--il-bg-1);
    border: 1px solid var(--il-hairline-strong);
    border-radius: var(--il-r-3);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(0, 0, 0, 0.4);
    overflow: hidden;
    animation: il-rise var(--il-t-med) var(--il-ease-out);
  }
  .head {
    display: flex; align-items: center; gap: 12px; min-width: 0;
    padding: 10px 10px 10px 16px;
    border-bottom: 1px solid var(--il-hairline);
  }
  .head > .mark { width: 22px; height: 22px; flex: none; }
  .titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
  .title {
    margin: 0; min-width: 0;
    font: 650 14px/1.25 var(--il-font-ui); letter-spacing: 0.01em; color: var(--il-text-hi);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .facts { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
  .facts:empty { display: none; }
  .fact {
    padding: 0 6px;
    border: 1px solid var(--il-hairline); border-radius: var(--il-r-1);
    background: var(--il-surface-raise); color: var(--il-text-mid);
    font: 600 10px/16px var(--il-font-ui); letter-spacing: 0.07em; text-transform: uppercase;
    white-space: nowrap;
  }
  .fact.num { font: 500 11px/16px var(--il-font-mono); letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums; }
  .actions { display: flex; align-items: center; gap: 8px; flex: none; }
  .close {
    display: inline-flex; align-items: center; justify-content: center;
    width: 32px; height: 32px; padding: 0;
    border: 1px solid var(--il-hairline); border-radius: var(--il-r-1);
    background: var(--il-surface-raise); color: var(--il-text-mid); cursor: pointer;
    transition: color var(--il-t-fast), background var(--il-t-fast);
  }
  .close:hover { color: var(--il-text-hi); background: var(--il-surface-raise-hover); }
  .close svg { width: 14px; height: 14px; }
  .line { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: square; }
  @keyframes il-fade { from { opacity: 0; } }
  @keyframes il-rise { from { opacity: 0; transform: translateY(8px) scale(0.985); } }
  @keyframes il-pulse { 50% { opacity: 0.3; } }
  @media (max-width: 640px) {
    .backdrop { padding: 0; }
    .panel { width: 100%; height: 100%; max-height: none; border: 0; border-radius: 0; }
  }
  `;

  const CSS = `
  .panel:focus { outline: none; }

  .open {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 6px 12px;
    border: 1px solid var(--il-accent); border-radius: var(--il-r-1);
    background: var(--il-accent); color: var(--il-on-accent);
    font: 650 12px/1.2 var(--il-font-ui); letter-spacing: 0.01em;
    text-decoration: none; white-space: nowrap; cursor: pointer;
    transition: background var(--il-t-fast), border-color var(--il-t-fast);
  }
  .open:hover { background: var(--il-accent-hot); border-color: var(--il-accent-hot); }
  .open:active { background: var(--il-accent-press); border-color: var(--il-accent-press); }
  .open svg { width: 12px; height: 12px; flex: none; }
  .ghost {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    padding: 6px 12px;
    border: 1px solid var(--il-hairline-strong); border-radius: var(--il-r-1);
    background: var(--il-surface-raise); color: var(--il-text-hi);
    font: 600 12px/1.2 var(--il-font-ui); cursor: pointer;
  }
  .ghost:hover { background: var(--il-surface-raise-hover); }
  .open:focus-visible, .ghost:focus-visible, .close:focus-visible { outline: 2px solid var(--il-accent); outline-offset: 2px; }

  .stage {
    position: relative; flex: 1 1 auto;
    width: 100%; aspect-ratio: 16 / 10;
    max-height: calc(100vh - 48px - 66px); min-height: 240px;
    background: var(--il-bg-0);
  }
  .stage iframe {
    position: absolute; inset: 0; display: block;
    width: 100%; height: 100%; border: 0;
    background: var(--il-bg-0); color-scheme: normal;
  }
  .veil, .error {
    position: absolute; inset: 0;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
    padding: 24px; text-align: center;
    background: var(--il-bg-0);
  }
  .veil { color: var(--il-text-dim); font: 600 10px/1 var(--il-font-ui); letter-spacing: 0.12em; text-transform: uppercase;
    transition: opacity var(--il-t-med) var(--il-ease-out); }
  .veil.gone { opacity: 0; pointer-events: none; }
  .veil .mark { width: 40px; height: 40px; }
  .veil .mark-item, .veil .mark-lit { animation: il-pulse 1.2s ease-in-out infinite; }
  .bar { position: relative; width: 120px; height: 2px; overflow: hidden; background: var(--il-hairline); }
  .bar::after { content: ''; position: absolute; top: 0; bottom: 0; left: 0; width: 40%; background: var(--il-accent);
    animation: il-slide 1.1s var(--il-ease-out) infinite; }
  .error .mark { width: 36px; height: 36px; }
  .error .mark-item, .error .mark-lit { fill: var(--il-danger); }
  .error h3 { margin: 4px 0 0; font: 650 15px/1.3 var(--il-font-ui); color: var(--il-text-hi); }
  .error p { margin: 0; max-width: 48ch; color: var(--il-text-mid); font-size: 13px; line-height: 1.5; }
  .code { padding: 1px 6px; border: 1px solid var(--il-hairline); border-radius: var(--il-r-1);
    color: var(--il-text-dim); font: 11px/1.4 var(--il-font-mono); }
  .code:empty { display: none; }
  .error .buttons { display: flex; gap: 8px; margin-top: 6px; }

  @keyframes il-slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @media (prefers-reduced-motion: reduce) {
    .backdrop, .panel, .veil .mark-item, .veil .mark-lit, .bar::after { animation: none; }
  }

  /* phones: the frame takes what the header leaves; the facts scroll
     sideways on one line */
  @media (max-width: 640px) {
    .head { padding: 8px 8px 8px 12px; gap: 10px; }
    .head > .mark { width: 18px; height: 18px; }
    .facts { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
    .open { padding: 8px 10px; }
    .open .long { display: none; }
    .close { width: 40px; height: 40px; }
    .stage { aspect-ratio: auto; max-height: none; min-height: 0; }
  }
  `;

  // The sentence the window shows when it cannot show the item, by the code
  // the server (server/gate.js, through the frame's 'error' message) or the
  // background (background.js embedCredential) gave. `site` is the page's
  // origin; `free` is true when the refused frame carried a free pass.
  function errorText(err, site, free = false) {
    const code = err && typeof err.code === 'string' ? err.code : '';
    const here = typeof site === 'string' && site ? site : 'this site';
    switch (code) {
      case 'no_key':
      case 'key_required':
        return 'The 3D window needs your secret key (cs2sk_). Copy it from your dashboard at inspekt.gg (the Extension key tab on Lens, Keys & origins on other plans) into the Inspekt Lens popup.';
      case 'origin_not_allowed':
        return `The 3D viewer does not open on ${here}. Open the item on inspekt.gg instead.`;
      case 'origin_required':
        return 'The viewer was asked for without naming this site, so the key could not be checked.';
      case 'frame_blocked':
        return `The 3D viewer could not open on ${here}. Open the item on inspekt.gg instead.`;
      case 'key_unknown':
        return 'inspekt.gg does not know this key. If you rotated it, paste the new one in the Inspekt Lens popup.';
      case 'key_disabled':
      case 'tenant_suspended':
        return 'This key has been switched off on inspekt.gg.';
      case 'plan_required':
        return 'This key has no plan, or its Lens trial has ended. Subscribe to Lens at inspekt.gg/dashboard#plan.';
      case 'not_in_plan':
        return "This key's plan does not include the 3D viewer. Open the item on inspekt.gg instead.";
      case 'quota_exceeded':
        return "This key has used its views for this billing period. They come back when the period resets.";
      case 'ip_daily_limit':
        return free ? "Today's free 3D views are used. They start again at 00:00 UTC, or subscribe to Lens at inspekt.gg/dashboard#plan."
          : 'This key has shown as many views to this address today as it allows.';
      case 'token_required':
        return 'This account takes tokens only. Paste the secret key in the Inspekt Lens popup, and the extension mints them.';
      case 'token_expired':
      case 'token_invalid':
        return 'The token for this view was not accepted. Close this window and open it again for a fresh one.';
      case 'extension_only':
        return 'This key is on the Lens plan and works only here. If you see this, update the extension.';
      case 'rate_limited': {
        const wait = Number(err.retryAfter);
        return wait > 0 ? `Too many 3D views were asked for. Try again in ${Math.ceil(wait)} s.`
          : 'Too many tokens were asked for in the last minute. Try again in a minute.';
      }
      case 'free_unavailable':
        return 'The free 3D view is switched off for now. Open the item on inspekt.gg instead.';
      case 'not_in_catalog':
        return 'inspekt.gg cannot draw this item yet.';
      case 'network':
        return 'inspekt.gg could not be reached.';
      default: {
        const said = err && typeof err.message === 'string' ? err.message.trim().slice(0, 300) : '';
        return said || 'The 3D view could not be shown.';
      }
    }
  }

  /**
   * Stop the page from scrolling under the window: overflow hidden on <html>
   * and <body>, and the scrollbar's width added to <body>'s right padding so
   * the page does not shift. Returns unlock(), which puts each style attribute
   * back exactly as it was when nobody else changed it meanwhile, and
   * otherwise puts back only the properties it set.
   */
  function lockScroll(doc, win) {
    const held = [];
    const hold = (el, props) => {
      if (!el || !el.style) return;
      const attr = el.getAttribute('style');
      const before = props.map(([p]) => [p, el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]);
      for (const [p, v] of props) el.style.setProperty(p, v, 'important');
      held.push({ el, attr, before, ours: el.getAttribute('style') });
    };
    const html = doc.documentElement;
    const body = doc.body;
    const gap = Math.max(0, Math.round(Number(win?.innerWidth) - Number(html?.clientWidth)) || 0);
    hold(html, [['overflow-x', 'hidden'], ['overflow-y', 'hidden']]);
    if (body) {
      const props = [['overflow-x', 'hidden'], ['overflow-y', 'hidden']];
      if (gap > 0) {
        let pad = 0;
        try { pad = parseFloat(win.getComputedStyle(body).paddingRight) || 0; } catch { /* none */ }
        props.push(['padding-right', `${pad + gap}px`]);
      }
      hold(body, props);
    }
    let done = false;
    return function unlock() {
      if (done) return;
      done = true;
      for (const h of held.reverse()) {
        if (h.el.getAttribute('style') === h.ours) {
          if (h.attr === null) h.el.removeAttribute('style'); else h.el.setAttribute('style', h.attr);
        } else {
          for (const [p, v, pri] of h.before) {
            if (v) h.el.style.setProperty(p, v, pri); else h.el.style.removeProperty(p);
          }
        }
      }
    };
  }

  // In the top layer, over a site's own top-layer dialog. Where showModal is
  // missing or refuses, the dialog opens in place, fixed over the page.
  // -> whether it is in the top layer.
  function showDialog(dialog) {
    if (typeof dialog.showModal === 'function') {
      try { dialog.showModal(); return true; } catch { /* below */ }
    }
    dialog.setAttribute('open', '');
    return false;
  }

  // The end every window's close() shares: the dialog out of the top layer, the
  // host off the page, the scroll lock released, and focus back on what opened it.
  function dismiss({ dialog, host, unlock, returnFocus }) {
    if (dialog.open && typeof dialog.close === 'function') { try { dialog.close(); } catch { /* already out of the top layer */ } }
    host.remove();
    unlock();
    if (returnFocus && returnFocus.isConnected !== false) { try { returnFocus.focus({ preventScroll: true }); } catch { /* gone */ } }
  }

  const NS = 'http://www.w3.org/2000/svg';
  function lineIcon(doc, d) {
    const s = doc.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    const p = doc.createElementNS(NS, 'path');
    p.setAttribute('class', 'line');
    p.setAttribute('d', d);
    s.appendChild(p);
    return s;
  }
  const ARROW = 'M5 11L11 5M6 5H11V10';
  const CROSS = 'M4 4L12 12M12 4L4 12';

  const make = (doc, tag, cls, text) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  /** The "Open in inspekt.gg" link to the studio in a new tab, hidden without a URL. */
  function studioLink(doc, cls, url) {
    const a = make(doc, 'a', cls);
    if (url) a.setAttribute('href', url);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
    // One inline label, so "Open in " keeps its own space inside the flex row.
    const label = make(doc, 'span');
    label.append(make(doc, 'span', 'long', 'Open in '), 'inspekt.gg');
    a.append(label, lineIcon(doc, ARROW));
    a.setAttribute('aria-label', 'Open this item in the inspekt.gg studio, in a new tab');
    a.hidden = !url;
    return a;
  }

  // The embed's frame for one item. It names the page's origin as its referrer
  // whatever the page's own Referrer-Policy: the key's websites list is checked
  // against it (server/gate.js originOf).
  function embedFrame(doc, title, url, onLoad) {
    const f = doc.createElement('iframe');
    f.setAttribute('title', `${title} in 3D`);
    f.setAttribute('allow', 'autoplay; fullscreen');
    f.setAttribute('referrerpolicy', 'strict-origin');
    f.setAttribute('loading', 'eager');
    f.addEventListener('load', onLoad);
    f.setAttribute('src', url);
    return f;
  }

  // What a message says when it comes from `frame` (its own window, from
  // https://inspekt.gg, or from `via`, the origin of the extension page the
  // frame was moved into), else null: 'escape' (content/embed-frame.js), 'loaded'
  // (the embed's ready, loaded or interactive, web/src/embed/bridge.ts), or
  // { code, message } for the embed's error, a key the server refused.
  function frameSays(e, frame, via = null) {
    if (!frame || e.source !== frame.contentWindow || (e.origin !== EMBED_ORIGIN && !(via && e.origin === via))) return null;
    const d = e.data;
    if (!d || typeof d !== 'object') return null;
    if (d.channel === KEYS_CHANNEL && d.type === 'escape') return 'escape';
    if (d.channel !== FRAME_CHANNEL) return null;
    if (d.type === 'ready' || d.type === 'loaded' || d.type === 'interactive') return 'loaded';
    return d.type === 'error' ? { code: String(d.code ?? ''), message: String(d.message ?? '') } : null;
  }

  /**
   * What every window of ours stands on (this one, content/hq.js and
   * content/compare-view.js): a host hung off <html> with a closed shadow root
   * that starts from the theme, and in it a <dialog> for the top layer holding
   * `box`, with `content` between two sentinels that wrap Tab and Shift+Tab
   * around focusables(). From show() to remove(), focus that lands anywhere
   * else in the page comes back, onKey sees every keydown first (a capture
   * listener on the document, so before a site's own handler), and the page
   * does not scroll. The events a site listens for stop at the host. The
   * browser's own close request (Escape while the page has focus, a back
   * gesture) is an Escape for onKey, and if anything else takes the dialog out
   * of the top layer, close() runs rather than leaving it half open.
   * -> { host, root, dialog, show() -> in the top layer?, remove(returnFocus) }
   */
  function buildWindow({ doc, win, tag, css, labelledBy, label, box, content, focusables, onKey, close }) {
    const host = doc.createElement(tag);
    host.setAttribute('style', 'all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block;');
    const root = host.attachShadow({ mode: 'closed' });
    const style = make(doc, 'style', null, L.theme.TOKENS_CSS + css);
    const dialog = make(doc, 'dialog', 'window');
    dialog.setAttribute('aria-labelledby', labelledBy);
    if (label) dialog.setAttribute('aria-label', label);
    const [start, end] = [0, 1].map(() => {
      const s = make(doc, 'div', 'sentinel');
      s.setAttribute('tabindex', '0');
      s.setAttribute('aria-hidden', 'true');
      return s;
    });
    box.append(start, ...content, end);
    dialog.append(box);
    root.append(style, dialog);
    const focusFirst = () => focusables()[0]?.focus?.();
    const focusLast = () => { const f = focusables(); f[f.length - 1]?.focus?.(); };
    start.addEventListener('focus', focusLast);
    end.addEventListener('focus', focusFirst);
    const onDocFocus = (e) => { if (e.target !== host) focusFirst(); };
    for (const t of STOP_EVENTS) host.addEventListener(t, (e) => e.stopPropagation());
    dialog.addEventListener('cancel', (e) => { e.preventDefault?.(); onKey({ key: 'Escape' }); });
    dialog.addEventListener('close', () => close());
    let unlock = null;
    return {
      host,
      root,
      dialog,
      show() {
        unlock = lockScroll(doc, win);
        doc.addEventListener('keydown', onKey, true);
        doc.addEventListener('focusin', onDocFocus, true);
        doc.documentElement.appendChild(host);
        return showDialog(dialog);
      },
      remove(returnFocus) {
        doc.removeEventListener('keydown', onKey, true);
        doc.removeEventListener('focusin', onDocFocus, true);
        dismiss({ dialog, host, unlock, returnFocus });
      },
    };
  }

  /**
   * An item's window (this one and content/hq.js): buildWindow() over the
   * backdrop, where a click that started there too closes it, and the panel.
   * Its head holds the brand mark, the item's name (`title`, which names the
   * dialog by `titleId`) and facts, `middle`, then `actions` and the close
   * button. `body` follows the head. -> buildWindow()'s parts and { closeBtn }
   */
  function buildItemWindow({ doc, titleId, title, facts, closeLabel, middle = [], actions = [], body, close, ...rest }) {
    const backdrop = make(doc, 'div', 'backdrop');
    const panel = make(doc, 'div', 'panel');
    panel.setAttribute('tabindex', '-1');
    const head = make(doc, 'div', 'head');
    const titles = make(doc, 'div', 'titles');
    const h = make(doc, 'h2', 'title', title);
    h.setAttribute('id', titleId);
    h.setAttribute('title', title);
    const list = make(doc, 'ul', 'facts');
    list.setAttribute('aria-label', 'About this item');
    for (const f of facts) {
      if (!f || typeof f.text !== 'string' || !f.text) continue;
      list.append(make(doc, 'li', f.kind === 'num' ? 'fact num' : 'fact', f.text));
    }
    titles.append(h, list);
    const closeBtn = make(doc, 'button', 'close');
    closeBtn.setAttribute('type', 'button');
    closeBtn.setAttribute('aria-label', closeLabel);
    closeBtn.setAttribute('title', 'Close (Esc)');
    closeBtn.setAttribute('autofocus', ''); // where showModal() puts focus
    closeBtn.append(lineIcon(doc, CROSS));
    closeBtn.addEventListener('click', close);
    const bar = make(doc, 'div', 'actions');
    bar.append(...actions, closeBtn);
    head.append(L.theme.mark(doc, 'mark'), titles, ...middle, bar);
    panel.append(head, ...body);
    let pressedOnBackdrop = false;
    backdrop.addEventListener('pointerdown', (e) => { pressedOnBackdrop = e.target === backdrop; });
    backdrop.addEventListener('click', (e) => {
      const outside = e.target === backdrop && pressedOnBackdrop;
      pressedOnBackdrop = false;
      if (outside) close();
    });
    return { ...buildWindow({ doc, box: backdrop, content: [panel], labelledBy: titleId, close, ...rest }), closeBtn };
  }

  /** Show the window. The frame comes with setSrc(), or setError() says why not. */
  function open(opts) {
    const { doc, win } = opts;
    const T = L.theme;
    const title = String(opts.title || 'This item');
    const facts = Array.isArray(opts.facts) ? opts.facts : [];
    const studioUrl = typeof opts.studioUrl === 'string' && opts.studioUrl.startsWith(STUDIO_PREFIX) ? opts.studioUrl : null;
    let closed = false;
    let loaded = false;
    let error = null;
    let frame = null;
    // ext-free: whether the frame carries a free pass, and which of the two
    // refusals above the window has already got past (each is asked once).
    let frameFree = false;
    let freed = false;
    let renewed = false;
    let keyRefusal = null; // the key's refusal that the free pass was asked after
    // ext-steam: the extension page a refused frame moves into, its origin,
    // whether the frame is in it now, the embed's URL, and the silence timer.
    const frameHost = typeof opts.frameHost === 'string' && opts.frameHost ? opts.frameHost : null;
    const hostOrigin = frameHost ? /^[a-z-]+:\/\/[^/]+/i.exec(frameHost)?.[0] ?? null : null;
    let viaHost = false;
    let embedUrl = null;
    let quiet = null;

    const el = (tag, cls, text) => make(doc, tag, cls, text);
    const openLink = studioLink(doc, 'open', studioUrl);

    const stage = el('div', 'stage');
    const veil = el('div', 'veil');
    veil.setAttribute('role', 'status');
    veil.append(T.mark(doc, 'mark'), el('span', null, 'Loading the 3D view'), el('div', 'bar'));
    const errBox = el('div', 'error');
    errBox.setAttribute('role', 'alert');
    errBox.hidden = true;
    const errText = el('p');
    const errCode = el('span', 'code');
    const errButtons = el('div', 'buttons');
    const errOpen = studioLink(doc, 'open', studioUrl);
    const errClose = el('button', 'ghost', 'Close');
    errClose.setAttribute('type', 'button');
    errButtons.append(errOpen, errClose);
    errBox.append(T.mark(doc, 'mark'), el('h3', null, '3D view unavailable'), errText, errCode, errButtons);
    stage.append(veil, errBox);

    const focusables = () => [openLink, w.closeBtn, ...(frame && !error ? [frame] : []), ...(error ? [errOpen, errClose] : [])]
      .filter((x) => x && !x.hidden);
    // Escape, wherever focus is in the page.
    const onDocKey = (e) => {
      if (closed || e.key !== 'Escape') return;
      e.preventDefault?.();
      e.stopPropagation?.();
      close();
    };

    // ---- the frame's messages -----------------------------------------------------
    const onMessage = (e) => {
      if (closed) return;
      // The frame is there: the embed's own message, or embed-frame.js's
      // 'alive', from our origin or, after the move, passed on by the
      // extension page.
      if (quiet !== null && frame && e.source === frame.contentWindow
        && (e.origin === EMBED_ORIGIN || (viaHost && e.origin === hostOrigin))
        && (e.data?.channel === FRAME_CHANNEL || (e.data?.channel === KEYS_CHANNEL && e.data?.type === 'alive'))) stopWaiting();
      const said = frameSays(e, frame, viaHost ? hostOrigin : null);
      if (said === 'escape') close();
      else if (said === 'loaded') markLoaded();
      // A free frame that came after a key's refusal and is refused too: the
      // key's reason is the one its owner can act on.
      else if (said && !askAgain(said)) setError(frameFree && keyRefusal ? keyRefusal : said);
    };

    // ext-steam: the page's own policy refused a frame to our origin.
    const onViolation = (e) => {
      const directive = String(e.effectiveDirective || e.violatedDirective || '');
      if (quiet !== null && /^(?:frame|child)-src/.test(directive) && String(e.blockedURI || '').startsWith(EMBED_ORIGIN)) useHost();
    };
    const stopWaiting = () => {
      if (quiet === null) return;
      win.clearTimeout(quiet);
      quiet = null;
    };

    // ext-steam: once, the frame goes and a new one is made in the extension
    // page (frameHost) with the same embed URL, behind the veil.
    function useHost() {
      // Already moved: the moved frame's own timer (HOST_MS) stays. A second
      // violation report for the first frame must not stop it.
      if (viaHost) return;
      stopWaiting();
      if (!frame || closed || error) return;
      viaHost = true;
      frame.remove();
      frame = null;
      loaded = false;
      veil.className = 'veil';
      veil.setAttribute('aria-busy', 'true');
      setSrc(embedUrl, frameFree);
    }

    function markLoaded() {
      if (loaded || closed) return;
      loaded = true;
      veil.className = 'veil gone';
      veil.setAttribute('aria-busy', 'false');
    }

    // ext-free: the frame refused. A key's own token that the server will not
    // show gets a free pass, and a token it will not take gets a fresh one,
    // once each; the frame goes, the veil comes back, and opts.retry answers
    // with the next URL or the reason. -> whether it was asked.
    function askAgain(err) {
      if (typeof opts.retry !== 'function' || !frame) return false;
      let how = null;
      let keep = null; // the refusal to show if the new answer is one too
      if (TOKEN_REFUSED.includes(err.code) && !renewed) {
        renewed = true;
        how = { mode: frameFree ? 'free' : 'window', fresh: true };
      } else if (KEY_REFUSED.includes(err.code) && !frameFree && !freed) {
        freed = true;
        how = { mode: 'free' };
        keep = err;
        keyRefusal = err;
      }
      if (!how) return false;
      frame.remove();
      frame = null;
      loaded = false;
      veil.className = 'veil';
      veil.setAttribute('aria-busy', 'true');
      const next = (r) => {
        if (closed || error || frame) return;
        if (r && typeof r.url === 'string') setSrc(r.url, r.free === true);
        else setError(keep ?? r?.error);
      };
      Promise.resolve(opts.retry(how)).then(next, () => next({ error: err }));
      return true;
    }

    // The one place the window's frame is made, and so where its src is set
    // (embedFrame, above), for the first frame and for any that replaces it.
    function setSrc(url, free = false) {
      if (closed || error || frame) return false;
      if (typeof url !== 'string' || !url.startsWith(EMBED_PREFIX)) { setError({ code: 'bad_url' }); return false; }
      frameFree = free === true;
      embedUrl = url;
      // In the extension page the frame's load event is that page's, which
      // says nothing of the viewer inside it: there the veil waits for the
      // embed's relayed ready or loaded. A direct frame the page's policy
      // refused can fire load too, so while the window still waits for the
      // frame's first word (quiet) a load does not lift the veil either.
      frame = viaHost ? embedFrame(doc, title, `${frameHost}#${encodeURIComponent(url)}`, () => {})
        : embedFrame(doc, title, url, () => { if (quiet === null) markLoaded(); });
      stage.prepend(frame);
      stopWaiting();
      if (frameHost) {
        quiet = viaHost ? win.setTimeout(() => { quiet = null; setError({ code: 'frame_blocked' }); }, HOST_MS)
          : win.setTimeout(useHost, FALLBACK_MS);
      }
      return true;
    }

    function setError(err) {
      if (closed) return;
      stopWaiting();
      error = { code: String(err?.code ?? ''), message: String(err?.message ?? '') };
      if (Number(err?.retryAfter) > 0) error.retryAfter = Number(err.retryAfter);
      if (frame) { frame.remove(); frame = null; } // a refused frame has nothing to keep drawing
      veil.hidden = true;
      errText.textContent = errorText(error, opts.site, frameFree);
      errCode.textContent = error.code;
      errBox.hidden = false;
    }

    function close() {
      if (closed) return;
      closed = true;
      stopWaiting();
      win.removeEventListener('message', onMessage);
      if (frameHost) doc.removeEventListener('securitypolicyviolation', onViolation);
      w.remove(opts.returnFocus);
      try { opts.onClose?.(); } catch { /* the caller's own trouble */ }
    }

    // A <dialog> for the top layer (see the note at the top); it is the
    // accessible dialog, named by the item's title.
    const w = buildItemWindow({
      doc, win, tag: TAG, css: windowCss(1120) + CSS, titleId: 'il-title', title, facts, closeLabel: 'Close the 3D view',
      actions: [openLink], body: [stage], focusables, onKey: onDocKey, close,
    });
    errClose.addEventListener('click', close);
    win.addEventListener('message', onMessage);
    if (frameHost) doc.addEventListener('securitypolicyviolation', onViolation);
    const modal = w.show();
    w.closeBtn.focus?.({ preventScroll: true });

    return {
      host: w.host,
      setSrc,
      setError,
      close,
      state: () => ({ open: !closed, modal, loaded, error: error ? { ...error } : null, src: frame ? frame.getAttribute('src') : null, free: Boolean(frame) && frameFree }),
    };
  }

  L.modal = {
    open, errorText, windowCss, buildWindow, buildItemWindow, studioLink, embedFrame, frameSays, lineIcon,
    STOP_EVENTS, TAG, KEYS_CHANNEL, FRAME_CHANNEL, EMBED_ORIGIN, KEY_REFUSED, TOKEN_REFUSED,
  };
})();
