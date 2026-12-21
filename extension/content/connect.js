// extension/content/connect.js: runs in the top frame of the inspekt.gg
// dashboard and passes the secret key the dashboard makes on Connect Lens to
// the background, which stores it as if it were pasted in the popup (1.0.4).
//
// The dashboard (web/public/dashboard.js) and this script talk with
// window.postMessage on the channel 'inspekt-lens/connect', each message
// marked from 'page' or 'lens':
//
//   page ping                -> lens present { version, holds }
//   page begin               -> lens ready { nonce }   (posted inside a click)
//   page key { nonce, key }  -> lens done { ok: true, holds } or { ok: false, reason }
//
// holds is the first 14 characters of the key Lens has, the same string as
// /api/account/me's secret.prefix, or null. present is also posted once on
// load, so it does not matter which script runs first.
//
// Only this window, on https://inspekt.gg, is heard and posted to. A begin
// needs the user's click (navigator.userActivation, where the browser has it).
// A nonce is good for one key within 60 seconds. No message this script posts
// carries the key.

(function () {
  'use strict';
  const ORIGIN = 'https://inspekt.gg';
  const CHANNEL = 'inspekt-lens/connect';
  const SECRET = /^cs2sk_[0-9a-f]{48}$/;
  const NONCE_MS = 60 * 1000;
  if (location.origin !== ORIGIN || window.top !== window) return;

  let pending = null; // { nonce, at } from the last begin

  const post = (msg) => window.postMessage({ channel: CHANNEL, from: 'lens', ...msg }, ORIGIN);
  // A content script left over from before the extension reloaded throws here.
  const ask = async (msg) => {
    try { return await chrome.runtime.sendMessage(msg); } catch { return null; }
  };

  async function present() {
    const state = await ask({ type: 'connect-state' });
    post({ type: 'present', version: chrome.runtime.getManifest().version, holds: state?.holds ?? null });
  }

  async function handOver(nonce, key) {
    const fresh = pending !== null && nonce === pending.nonce && Date.now() - pending.at <= NONCE_MS;
    if (!fresh) { post({ type: 'done', ok: false, reason: 'nonce' }); return; }
    pending = null;
    if (typeof key !== 'string' || !SECRET.test(key)) { post({ type: 'done', ok: false, reason: 'bad_key' }); return; }
    const r = await ask({ type: 'connect', key });
    post(r?.ok ? { type: 'done', ok: true, holds: r.holds ?? null } : { type: 'done', ok: false, reason: String(r?.reason ?? 'no_answer') });
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || e.origin !== ORIGIN || !d || d.channel !== CHANNEL || d.from !== 'page') return;
    if (d.type === 'ping') {
      present();
    } else if (d.type === 'begin') {
      if (navigator.userActivation && !navigator.userActivation.isActive) return;
      pending = { nonce: crypto.randomUUID(), at: Date.now() };
      post({ type: 'ready', nonce: pending.nonce });
    } else if (d.type === 'key') {
      handOver(d.nonce, d.key);
    }
  });

  present();
})();
