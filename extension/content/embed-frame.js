// extension/content/embed-frame.js: runs inside the inspekt.gg/embed frame of
// the "View in 3D" window (content/modal.js), and does two things: it tells the
// window that the frame's document has started ('alive', which ends the
// window's wait before it tries Steam's fallback; ext-steam, 10 December 2026)
// and that Escape was pressed.
//
// Once the viewer has focus (a click to turn the item gives it focus), a key
// press goes to the frame's document and never reaches the marketplace page,
// so the window's own Escape listener cannot see it. The embed's messages
// (web/src/embed/bridge.ts) carry no keys, and this needs no server change:
// the extension's host access to inspekt.gg lets it run a script in the frame.
//
// It posts only when it is a frame on one of the four markets the extension runs
// on or a Steam inventory, or in this extension's own content/frame-host.html
// (ext-steam, 10 December 2026: the page the window moves its frame into where
// Steam's policy refuses it, which passes the message on to the Steam page),
// and only to that parent's origin. The page sees the message too; the most a
// page could do with one it forged is close our window.

(function () {
  'use strict';
  if (window.top === window) return;
  // Firefox has no location.ancestorOrigins; the window sets the frame's
  // referrerpolicy to strict-origin (content/modal.js), so document.referrer
  // is the embedding page's origin there.
  let parent = location.ancestorOrigins?.[0] ?? '';
  if (!parent) { try { parent = new URL(document.referrer).origin; } catch { /* none */ } }
  let own = '';
  try { own = chrome.runtime.getURL('').replace(/\/$/, ''); } catch { /* no runtime */ }
  // Firefox inside content/frame-host.html: no ancestorOrigins, and an
  // extension page sends no Referer (measured 10 December 2026). The message
  // is addressed to this extension's own origin, which the browser delivers
  // to a page of ours and to no other parent.
  if (!parent && own) parent = own;
  if (!/^https:\/\/(?:www\.)?(?:csfloat\.com|tradeit\.gg|dmarket\.com|market\.csgo\.com|steamcommunity\.com)$/.test(parent) && !(own && parent === own)) return;
  try { window.parent.postMessage({ channel: 'inspekt-lens/embed-keys', type: 'alive' }, parent); } catch { /* the window is gone */ }
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    try { window.parent.postMessage({ channel: 'inspekt-lens/embed-keys', type: 'escape' }, parent); } catch { /* the window is gone */ }
  }, true);
})();
