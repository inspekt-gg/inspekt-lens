'use strict';

class FakeStyle {
  constructor(el) { this.el = el; }
  _read() {
    const out = new Map();
    for (const part of String(this.el.getAttribute('style') ?? '').split(';')) {
      const at = part.indexOf(':');
      if (at < 0) continue;
      const name = part.slice(0, at).trim();
      let value = part.slice(at + 1).trim();
      let priority = '';
      if (/!important$/.test(value)) { value = value.replace(/\s*!important$/, ''); priority = 'important'; }
      if (name) out.set(name, { value, priority });
    }
    return out;
  }
  _write(map) {
    const text = [...map].map(([k, { value, priority }]) => `${k}: ${value}${priority ? ' !important' : ''};`).join(' ');
    this.el.setAttribute('style', text);
  }
  getPropertyValue(n) { return this._read().get(n)?.value ?? ''; }
  getPropertyPriority(n) { return this._read().get(n)?.priority ?? ''; }
  setProperty(n, v, p = '') { const m = this._read(); m.set(n, { value: String(v), priority: p || '' }); this._write(m); }
  removeProperty(n) { const m = this._read(); m.delete(n); this._write(m); }
}

class FakeNode {
  constructor(doc) { this.ownerDocument = doc; this.parentNode = null; this.children = []; this.listeners = []; }
  get isConnected() {
    let n = this;
    while (n) {
      if (n === this.ownerDocument) return true;
      n = n.parentNode ?? n.host ?? null;
    }
    return false;
  }
  get firstChild() { return this.children[0] ?? null; }
  get parentElement() { return this.parentNode instanceof FakeEl ? this.parentNode : null; }
  _adopt(kid) {
    if (typeof kid === 'string') kid = this.ownerDocument.createTextNode(kid);
    if (kid.parentNode) kid.remove();
    kid.parentNode = this;
    return kid;
  }
  append(...kids) { for (const k of kids) this.children.push(this._adopt(k)); }
  appendChild(k) { this.append(k); return k; }
  prepend(...kids) { this.children.unshift(...kids.map((k) => this._adopt(k))); }
  remove() {
    const p = this.parentNode;
    if (!p) return;
    p.children = p.children.filter((c) => c !== this);
    this.parentNode = null;
    if (this.ownerDocument._focused && this.contains(this.ownerDocument._focused)) this.ownerDocument._focused = null;
  }
  contains(n) {
    for (let x = n; x; x = x.parentNode ?? x.host ?? null) if (x === this) return true;
    return false;
  }
  addEventListener(type, fn, capture = false) {
    const c = typeof capture === 'object' ? !!capture.capture : !!capture;
    this.listeners.push({ type, fn, capture: c });
  }
  removeEventListener(type, fn, capture = false) {
    const c = typeof capture === 'object' ? !!capture.capture : !!capture;
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === c));
  }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; if (v !== '' && v != null) this.append(String(v)); }
  findAll(cls) { return [...this.walk()].filter((n) => n instanceof FakeEl && n.className.split(/\s+/).includes(cls)); }
  find(cls) { return this.findAll(cls)[0] ?? null; }
  findTag(tag) { return [...this.walk()].filter((n) => n instanceof FakeEl && n.tagName === tag.toUpperCase()); }
  *walk() {
    for (const c of this.children) {
      yield c;
      if (c.shadow) { yield c.shadow; yield* c.shadow.walk(); }
      yield* c.walk();
    }
  }
}

class FakeText extends FakeNode {
  constructor(doc, text) { super(doc); this.text = text; this.nodeType = 3; }
  get textContent() { return this.text; }
  set textContent(v) { this.text = String(v); }
}

class FakeEl extends FakeNode {
  constructor(doc, tag) {
    super(doc);
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.style = new FakeStyle(this);
    this.shadow = null;
    if (this.tagName === 'IFRAME') this.contentWindow = { frame: this };
  }
  hasAttribute(n) { return this.attrs.has(n); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get id() { return this.getAttribute('id') ?? ''; }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get clientWidth() { return this._clientWidth ?? 0; }
  attachShadow({ mode }) {
    this.shadow = new FakeShadow(this.ownerDocument, this, mode);
    return this.shadow;
  }
  focus() { this.ownerDocument._focus(this); }
  click() { this.ownerDocument.dispatch(this, 'pointerdown'); this.ownerDocument.dispatch(this, 'click', { button: 0 }); }
}

class FakeDialog extends FakeEl {
  constructor(doc) {
    super(doc, 'dialog');
    this.open = false;
    if (doc.dialogs === false) this.showModal = undefined;
  }
  showModal() {
    if (!this.isConnected) throw new Error('InvalidStateError: not connected');
    this.open = true;
    this.ownerDocument.topLayer.push(this);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.ownerDocument.topLayer = this.ownerDocument.topLayer.filter((d) => d !== this);
    this.ownerDocument.dispatch(this, 'close', {}, false);
  }
}

class FakeShadow extends FakeNode {
  constructor(doc, host, mode) { super(doc); this.host = host; this.mode = mode; }
}

class FakeDocument extends FakeNode {
  constructor({ dialogs = true } = {}) {
    super(null);
    this.ownerDocument = this;
    this.dialogs = dialogs;
    this.topLayer = [];
    this.documentElement = new FakeEl(this, 'html');
    this.documentElement.parentNode = this;
    this.children = [this.documentElement];
    this.body = new FakeEl(this, 'body');
    this.documentElement.append(this.body);
    this._focused = null;
    this.log = [];
  }
  createElement(tag) { return String(tag).toLowerCase() === 'dialog' ? new FakeDialog(this) : new FakeEl(this, tag); }
  createElementNS(ns, tag) { const e = new FakeEl(this, tag); e.namespaceURI = ns; return e; }
  createTextNode(t) { return new FakeText(this, t); }
  get activeElement() { return this._focused ? this.retarget(this._focused) : this.body; }
  retarget(n) {
    let out = n;
    for (let x = n; x; x = x.parentNode ?? x.host ?? null) if (x instanceof FakeShadow) out = x.host;
    return out;
  }
  _focus(el) {
    if (!el.isConnected) return;
    this._focused = el;
    this.dispatch(el, 'focus', {}, false);
    this.dispatch(el, 'focusin');
  }
  dispatch(target, type, init = {}, bubbles = true) {
    const path = [];
    for (let n = target; n; n = n.parentNode ?? n.host ?? null) path.push(n);
    const ev = {
      type, button: 0, key: undefined, ...init,
      defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    const seen = (at) => {
      let t = target;
      for (let x = target; x && x !== at; x = x.parentNode ?? x.host ?? null) if (x instanceof FakeShadow && !x.contains(at)) t = x.host;
      return t;
    };
    const run = (node, capture) => {
      for (const l of [...node.listeners]) {
        if (l.type !== type) continue;
        if (node !== target && l.capture !== capture) continue;
        ev.target = seen(node);
        ev.currentTarget = node;
        l.fn.call(node, ev);
      }
    };
    for (const node of [...path].reverse()) {
      if (node === target) break;
      run(node, true);
      if (ev.stopped) return ev;
    }
    run(target, null);
    if (ev.stopped || !bubbles) return ev;
    for (const node of path.slice(1)) {
      run(node, false);
      if (ev.stopped) break;
    }
    return ev;
  }
}

class FakeWindow {
  constructor(doc) {
    this.document = doc;
    this.listeners = [];
    this.innerWidth = 1440;
  }
  addEventListener(type, fn) { this.listeners.push({ type, fn }); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn)); }
  getComputedStyle(el) { return { paddingRight: el.style.getPropertyValue('padding-right') || '0px' }; }
  message(data, { origin, source }) {
    for (const l of [...this.listeners]) if (l.type === 'message') l.fn({ data, origin, source });
  }
}

module.exports = { FakeDocument, FakeWindow, FakeEl };
