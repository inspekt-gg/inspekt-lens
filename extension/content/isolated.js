// extension/content/isolated.js: starts the isolated-world half.
//
// Why a loader. content/adapter-api.js and the site's adapter run in both
// worlds, and Chrome injects a file into a frame once per extension, whatever
// world its manifest entry names: listed in the MAIN entry and the isolated
// entry, it ran in the MAIN world only (seen on csfloat.com, Chrome 154, 2
// October 2026; a "./" path is the same file to Chrome). The MAIN entry keeps
// its static scripts, because the tap has to wrap fetch and XHR before the
// page's own scripts run. This one script is the isolated entry, and it
// imports the rest in order. A module import is not a content-script
// injection, so the shared files run here too. They are listed in
// web_accessible_resources for every site we run on, which is what an import
// from a content script needs.
//
// The imports finish after document_start. Nothing is lost: the MAIN world
// keeps every item it has seen and replays them when content/runtime.js says
// hello.

(function () {
  'use strict';
  const SITES = { 'csfloat.com': 'csfloat', 'tradeit.gg': 'tradeit', 'dmarket.com': 'dmarket', 'market.csgo.com': 'marketcsgo', 'steamcommunity.com': 'steam' };
  const host = location.hostname.toLowerCase().replace(/^www\./, '');
  const steamMarket = host === 'steamcommunity.com' && location.pathname.startsWith('/market/');
  const name = steamMarket ? 'steam-market' : Object.hasOwn(SITES, host) ? SITES[host] : null;
  const site = name ? `sites/${name}.js` : null;
  if (!site) return;
  const files = ['content/adapter-api.js', 'content/swap.js', 'content/theme.js', 'content/modal.js', site, 'content/hq.js', 'content/compare.js', 'content/runtime.js'];
  (async () => {
    for (const f of files) await import(chrome.runtime.getURL(f));
  })().catch((err) => console.warn('inspekt-lens: the isolated half did not start:', err));
})();
