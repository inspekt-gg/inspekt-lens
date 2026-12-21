// extension/content/main-tap.js: the MAIN-world half. Runs at document_start,
// before the site's own scripts, after content/adapter-api.js and the site's
// adapter file.
//
// It wraps window.fetch and XMLHttpRequest once. A response whose URL the
// adapter's tap.match() claims is read a second time (a Response clone, or the
// XHR's text once it has loaded), handed to tap.parse(), and the normalized
// items are posted to the isolated world on the private channel
// (adapter-api.js "THE CHANNEL"). The page gets its own response untouched; a
// fetch the tap claims reaches it once our copy of the body is read (below
// says why), and every error of ours is caught so it can never break the site.
//
// It sends no request of its own. The extension only ever reads what the page
// already asked the site for.

(function () {
  'use strict';
  const L = globalThis.__inspektLens;
  if (!L || !L.adapterFor || L.tapInstalled) return;
  const adapter = L.adapterFor(location);
  if (!adapter) return;
  L.tapInstalled = true;

  const tap = adapter.tap;
  const post = window.postMessage.bind(window);
  const origin = location.origin;
  // The items seen so far, replayed when the isolated side says hello, so the
  // order the two worlds' scripts start in does not matter. Bounded: an
  // endless-scroll page can list thousands.
  const seen = new Map();
  const SEEN_MAX = 3000;

  // Items to the isolated world, MAX_ITEMS_PER_MESSAGE to a message.
  function postItems(items) {
    for (let i = 0; i < items.length; i += L.MAX_ITEMS_PER_MESSAGE) {
      try {
        post({ channel: L.CHANNEL, kind: 'items', items: items.slice(i, i + L.MAX_ITEMS_PER_MESSAGE) }, origin);
      } catch { /* an item that does not clone: dropped */ }
    }
  }

  function publish(rawItems) {
    const items = L.collectItems(rawItems);
    if (!items.length) return;
    for (const it of items) {
      seen.delete(it.listingId);
      seen.set(it.listingId, it);
    }
    while (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value);
    postItems(items);
  }

  function claims(url, method) {
    try { return !!url && tap.match(url, String(method || 'GET').toUpperCase()); } catch { return false; }
  }

  function handle(json, url) {
    try { publish(tap.parse(json, url)); } catch { /* the adapter's bug, not the page's */ }
  }

  const readBody = typeof tap.read === 'function' ? (res) => tap.read(res) : (res) => res.json();

  const toUrl = (input) => {
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
      return raw ? new URL(raw, location.href) : null;
    } catch { return null; }
  };

  // ---- fetch ----------------------------------------------------------------
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function fetch(input, init) {
      const p = nativeFetch.apply(this ?? window, arguments);
      try {
        const url = toUrl(input);
        const method = init?.method || (input && typeof input === 'object' && input.method) || 'GET';
        // A claimed response reaches the page once our copy of its body is
        // read. DMarket's app aborts its request as soon as it has read its own
        // copy, and an abort errors a clone still being read: on 17 October
        // 2026 every offers list failed that way (AbortError) and DMarket got
        // no buttons. The page's own read of the body is left untouched.
        if (claims(url, method)) {
          return p.then((res) => (!res || !res.ok ? res : readBody(res.clone()).then(
            (json) => { handle(json, url); return res; },
            (err) => { console.debug('inspekt-lens: could not read', url.pathname, err); return res; },
          )));
        }
      } catch { /* never in the page's way */ }
      return p;
    };
  }

  // ---- XMLHttpRequest ---------------------------------------------------------
  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    const meta = new WeakMap();
    XHR.prototype.open = function (method, url) {
      try { meta.set(this, { method, url: toUrl(url) }); } catch { /* ignore */ }
      return open.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      try {
        const m = meta.get(this);
        if (m && claims(m.url, m.method)) {
          this.addEventListener('load', function () {
            try {
              if (this.status < 200 || this.status >= 300) return;
              let json = null;
              if (this.responseType === 'json') json = this.response;
              else if (this.responseType === '' || this.responseType === 'text') json = JSON.parse(this.responseText);
              if (json) handle(json, m.url);
            } catch { /* not JSON */ }
          });
        }
      } catch { /* ignore */ }
      return send.apply(this, arguments);
    };
  }

  // ---- the adapter's own MAIN-world machinery ------------------------------------------
  if (typeof tap.setup === 'function') {
    try { tap.setup(window, { publish }); } catch { /* the adapter's bug, not the page's */ }
  }

  // ---- what the page shipped inline -----------------------------------------------
  if (typeof tap.fromPage === 'function') {
    const readPage = () => { try { publish(tap.fromPage(window)); } catch { /* ignore */ } };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', readPage, { once: true });
    else readPage();
  }

  // ---- hello from the isolated world --------------------------------------------------
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== origin) return;
    const d = event.data;
    if (!d || d.channel !== L.CHANNEL || d.kind !== 'hello') return;
    postItems([...seen.values()]);
  });
})();
