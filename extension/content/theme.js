// extension/content/theme.js: the inspekt.gg look for everything the extension
// draws inside a marketplace page (the 3D link on each card, the "View in 3D"
// window), in one place.
//
// The values are the website's own: web/src/theme/tokens.css (the studio) and
// web/public/site.css (the docs and account pages), which are the same palette.
// Near-black surfaces, one orange accent, hairline borders, near-square radii,
// the system UI face for text (site.css: the site's CSP admits no font host, so
// its own pages set no webfont either) and the brand mark drawn from the path
// data in web/public/brand/, so nothing here loads a file. tests/extension
// holds every value below to those two files.
//
// Each piece of injected UI lives in a closed shadow root that starts with
// TOKENS_CSS. ':host { all: initial }' cuts it off from whatever the page's
// own stylesheets would pass down, and the custom properties are declared on
// the host, so a page that happens to define --il-accent cannot reach in
// either. Nothing here touches the page's own styles.
//
// Imported by content/isolated.js before content/modal.js and
// content/runtime.js, and by tests/extension. Classic script, like swap.js:
// everything lands on globalThis.__inspektLens.theme. Uses only createElementNS
// and setAttribute, so the tests can drive it with fake elements.

(function () {
  'use strict';
  const L = globalThis.__inspektLens || (globalThis.__inspektLens = {});
  if (L.theme) return;

  // name -> value. The left column is the website's token name, which the
  // test looks up in tokens.css or site.css.
  const TOKENS = {
    'bg-0': '#0a0b0e',
    'bg-1': '#0e1014',
    'surface-glass-strong': 'rgba(13, 15, 20, 0.92)',
    'surface-raise': 'rgba(255, 255, 255, 0.045)',
    'surface-raise-hover': 'rgba(255, 255, 255, 0.09)',
    hairline: 'rgba(255, 255, 255, 0.08)',
    'hairline-strong': 'rgba(255, 255, 255, 0.16)',
    veil: 'rgba(6, 7, 9, 0.78)',
    'text-hi': '#f3f5f9',
    'text-mid': '#b9bfcb',
    // site.css's dim, raised from tokens.css's #7e8595 to pass AA on --bg-1
    'text-dim': '#8a91a1',
    accent: '#ff6b2c',
    'accent-hot': '#ff8f55',
    'accent-press': '#e5551a',
    'accent-dim': 'rgba(255, 107, 44, 0.14)',
    'accent-ring': 'rgba(255, 107, 44, 0.45)',
    'on-accent': '#140a04',
    danger: '#f2766b',
    'danger-dim': 'rgba(242, 118, 107, 0.14)',
    ok: '#7fce96',
    'r-1': '3px',
    'r-2': '4px',
    'r-3': '6px',
    'r-pill': '999px',
    'font-ui': '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    'font-mono': 'ui-monospace, "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace',
    'ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)',
    't-fast': '140ms',
    't-med': '260ms',
  };

  const TOKENS_CSS = `:host {
    all: initial;
    ${Object.entries(TOKENS).map(([k, v]) => `--il-${k}: ${v};`).join('\n    ')}
    color-scheme: dark;
  }
  *, *::before, *::after { box-sizing: border-box; }
  /* The brand mark's three parts (web/public/brand/icon.svg). */
  .mark-bracket, .mark-item { fill: var(--il-accent); }
  .mark-lit { fill: var(--il-accent-hot); }
  `;

  // web/public/brand/icon.svg, path for path.
  const MARK = {
    viewBox: '0 0 32 32',
    paths: [
      ['mark-bracket', 'M2 4L10 4L10 8L6 8L6 24L10 24L10 28L2 28ZM30 4L22 4L22 8L26 8L26 24L22 24L22 28L30 28Z'],
      ['mark-item', 'M16 9L23 16L16 23L9 16Z'],
      ['mark-lit', 'M16 9L16 23L9 16Z'],
    ],
  };
  const NS = 'http://www.w3.org/2000/svg';

  /** An inline <svg> of the shape above, decorative (aria-hidden). */
  function svg(doc, shape, className) {
    const s = doc.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', shape.viewBox);
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    if (className) s.setAttribute('class', className);
    for (const [cls, d] of shape.paths) {
      const p = doc.createElementNS(NS, 'path');
      p.setAttribute('class', cls);
      p.setAttribute('fill-rule', 'evenodd');
      p.setAttribute('d', d);
      s.appendChild(p);
    }
    return s;
  }

  L.theme = {
    TOKENS,
    TOKENS_CSS,
    MARK,
    mark: (doc, className) => svg(doc, MARK, className),
  };
})();
