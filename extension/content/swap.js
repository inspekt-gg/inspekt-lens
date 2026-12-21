// extension/content/swap.js: putting our render in place of a card's picture
// and putting the site's picture back exactly as it was.
//
// Two kinds of picture:
//   an <img>      src, srcset and sizes are saved and replaced, and so is the
//                 srcset of every <source> in a <picture> around it, since a
//                 matching <source> wins over the <img>'s own src
//   anything else its inline style is saved and a background-image added
// The style attribute of an <img> is saved too, because object-fit: contain is
// added so a 4:3 render fits a box of another shape without cropping (and, for
// an adapter whose pictureFit is below 1, an object-view-box; for one that
// holds the box, pictureHold, the width and height the site's picture had). Its
// referrerpolicy is saved and put back with the rest.
//
// Saved values are attribute strings, or null for an attribute that was
// absent, and restore() writes back exactly those: an attribute that was not
// there is removed, not set to ''.
//
// A site that re-renders a card may write its own src back over ours.
// intact() notices; adopt() takes the site's new values as the new originals,
// so a later restore() gives back what the site last wanted, and apply()
// writes ours again. A site that keeps doing it is fighting us, and after
// MAX_FIGHTS the runtime gives the card back.
//
// Uses only getAttribute/setAttribute/removeAttribute, tagName, parentElement
// and children, so tests/extension can drive it with fake elements.

(function () {
  'use strict';
  const L = globalThis.__inspektLens || (globalThis.__inspektLens = {});
  if (L.swap) return;

  const MARK = 'data-inspekt-lens-swapped';
  const IMG_ATTRS = ['src', 'srcset', 'sizes', 'style', 'referrerpolicy'];
  const MAX_FIGHTS = 8;

  const read = (el, name) => (el.hasAttribute(name) ? el.getAttribute(name) : null);
  const write = (el, name, value) => {
    if (value === null || value === undefined) el.removeAttribute(name);
    else el.setAttribute(name, value);
  };
  const isImg = (el) => String(el.tagName).toUpperCase() === 'IMG';
  const sourcesOf = (el) => {
    const parent = el.parentElement;
    if (!parent || String(parent.tagName).toUpperCase() !== 'PICTURE') return [];
    return [...parent.children].filter((c) => String(c.tagName).toUpperCase() === 'SOURCE');
  };
  const cssUrl = (dataUrl) => `url("${String(dataUrl).replace(/["\\\n]/g, '')}")`;
  // The adapter's pictureFit, below 1, draws the render smaller inside the
  // same box: object-view-box widens the picture's view by the same share on
  // every side, so the item shrinks about the centre and the <img> keeps its
  // size, its place and the site's own transform. Nothing for a fit of 1.
  const fitStyle = (fit) => {
    const f = Number(fit);
    if (!(f > 0 && f < 1)) return '';
    return ` object-view-box: inset(${Number((-(1 / f - 1) / 2 * 100).toFixed(3))}%);`;
  };
  // The box the site's picture had, for an <img> whose size is only its
  // picture's own: a render of another shape would resize it (a Steam
  // inventory tile). Nothing without a box.
  const boxStyle = (box) => (box && box.w > 0 && box.h > 0 ? ` width: ${Math.round(box.w)}px; height: ${Math.round(box.h)}px;` : '');
  const appendStyle = (style, extra) => {
    const base = (style ?? '').trim();
    return base ? `${base.replace(/;?\s*$/, ';')} ${extra}` : extra;
  };

  /** Take the element's current attributes as the originals to restore. */
  function capture(el) {
    const state = { el, kind: isImg(el) ? 'img' : 'bg', saved: {}, sources: [], fights: 0, ours: null, box: null, mark: read(el, MARK) };
    if (state.kind === 'img') {
      for (const a of IMG_ATTRS) state.saved[a] = read(el, a);
      state.sources = sourcesOf(el).map((s) => ({ el: s, srcset: read(s, 'srcset'), sizes: read(s, 'sizes') }));
    } else {
      state.saved.style = read(el, 'style');
    }
    return state;
  }

  /** Our render, a data: URL, in place of the picture. Returns the state restore() needs. */
  function apply(el, dataUrl, prior, opts = {}) {
    const state = prior && prior.el === el ? prior : capture(el);
    if (state.kind === 'img') {
      for (const s of state.sources) { s.el.removeAttribute('srcset'); s.el.removeAttribute('sizes'); }
      el.removeAttribute('srcset');
      el.removeAttribute('sizes');
      el.setAttribute('src', dataUrl);
      // The box is read once, before the first render goes in, and kept for
      // every render after it: by then the element's size is ours.
      if (opts.box && !state.box) state.box = opts.box;
      el.setAttribute('style', appendStyle(state.saved.style, `object-fit: contain;${fitStyle(opts.fit)}${boxStyle(state.box)}`));
    } else {
      el.setAttribute('style', appendStyle(state.saved.style,
        `background-image: ${cssUrl(dataUrl)}; background-size: contain; background-repeat: no-repeat; background-position: center;`));
    }
    el.setAttribute(MARK, '');
    state.ours = { src: read(el, 'src'), style: read(el, 'style') };
    return state;
  }

  /** Is our render still what the element shows? */
  function intact(state) {
    const el = state?.el;
    if (!el || !state.ours) return false;
    if (state.kind === 'img') {
      if (read(el, 'src') !== state.ours.src || el.hasAttribute('srcset')) return false;
      return state.sources.every((s) => !s.el.hasAttribute('srcset'));
    }
    return read(el, 'style') === state.ours.style;
  }

  /**
   * The site wrote over our render: keep what it wrote as the new originals.
   * Returns false once the site has done it MAX_FIGHTS times.
   */
  function adopt(state) {
    const el = state.el;
    state.fights++;
    if (state.kind === 'img') {
      const src = read(el, 'src');
      if (src !== state.ours.src) state.saved.src = src;
      if (el.hasAttribute('srcset')) { state.saved.srcset = read(el, 'srcset'); state.saved.sizes = read(el, 'sizes'); }
      const style = read(el, 'style');
      if (style !== state.ours.style) state.saved.style = style;
      for (const s of state.sources) {
        if (s.el.hasAttribute('srcset')) { s.srcset = read(s.el, 'srcset'); s.sizes = read(s.el, 'sizes'); }
      }
    } else {
      const style = read(el, 'style');
      if (style !== state.ours.style) state.saved.style = style;
    }
    return state.fights <= MAX_FIGHTS;
  }

  /** The site's picture back, attribute for attribute. */
  function restore(state) {
    if (!state?.el) return;
    const el = state.el;
    if (state.kind === 'img') {
      for (const a of IMG_ATTRS) write(el, a, state.saved[a]);
      for (const s of state.sources) { write(s.el, 'srcset', s.srcset); write(s.el, 'sizes', s.sizes); }
    } else {
      write(el, 'style', state.saved.style);
    }
    write(el, MARK, state.mark);
    state.ours = null;
  }

  L.swap = { apply, intact, adopt, restore, MARK, MAX_FIGHTS };
})();
