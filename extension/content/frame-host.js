// extension/content/frame-host.js: the script of content/frame-host.html, the
// extension page the "View in 3D" window (content/modal.js) moves its frame
// into on a Steam inventory when the page's own policy refuses a frame to
// inspekt.gg (ext-steam, 10 December 2026).
//
// It reads the embed's URL from its own hash and frames it at full size, with
// the window's own frame attributes, only when the URL is an inspekt.gg/embed
// URL; anything else gets no frame. The embed's `origin` parameter is taken
// off: the embed addresses its messages to that origin (web/src/embed/
// bridge.ts), and its parent here is this page. Without it, and with no
// referrer in this frame (Chrome 148 sends none), the embed posts to '*'.
//
// What the embed posts on 'cs2embed', and the Escape content/embed-frame.js
// posts on 'inspekt-lens/embed-keys', goes on unchanged to the Steam page, the
// only site this page is web accessible to. An Escape pressed in this page
// itself goes the same way.

(function () {
  'use strict';
  const EMBED_ORIGIN = 'https://inspekt.gg';
  const EMBED_PREFIX = `${EMBED_ORIGIN}/embed?`;
  const PAGE_ORIGIN = 'https://steamcommunity.com';
  const FRAME_CHANNEL = 'cs2embed';
  const KEYS_CHANNEL = 'inspekt-lens/embed-keys';

  let url = '';
  try { url = decodeURIComponent(location.hash.slice(1)); } catch { /* not a URL of ours */ }
  if (!url.startsWith(EMBED_PREFIX)) return;
  const u = new URL(url);
  u.searchParams.delete('origin');

  const frame = document.createElement('iframe');
  frame.setAttribute('title', 'inspekt.gg 3D view');
  frame.setAttribute('allow', 'autoplay; fullscreen');
  frame.setAttribute('referrerpolicy', 'strict-origin');
  frame.setAttribute('src', u.href);
  document.body.append(frame);

  const up = (msg) => {
    try { window.parent.postMessage(msg, PAGE_ORIGIN); } catch { /* the window is gone */ }
  };
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || e.origin !== EMBED_ORIGIN) return;
    const d = e.data;
    if (!d || typeof d !== 'object' || (d.channel !== FRAME_CHANNEL && d.channel !== KEYS_CHANNEL)) return;
    up(d);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') up({ channel: KEYS_CHANNEL, type: 'escape' });
  }, true);
})();
