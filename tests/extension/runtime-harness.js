'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.resolve(__dirname, '..', '..');

class El {
  constructor(tagName, attrs, parent) {
    this.tagName = tagName;
    this.attrs = attrs;
    this.parentElement = parent;
    this.children = [];
    this.rect = { width: 0, height: 0 };
    parent?.children.push(this);
  }
  get parentNode() { return this.parentElement; }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n.tagName === '#document'; }
  get classList() { return String(this.attrs.class ?? '').split(/\s+/).filter(Boolean); }
  hasAttribute(n) { return n in this.attrs; }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  removeAttribute(n) { delete this.attrs[n]; }
  getBoundingClientRect() {
    if (this.box) return { ...this.box, width: this.box.right - this.box.left, height: this.box.bottom - this.box.top };
    return { ...this.rect, left: 0, top: 0, right: this.rect.width, bottom: this.rect.height };
  }
  addEventListener(type, fn) { if (!this.on) this.on = {}; (this.on[type] = this.on[type] || []).push(fn); }
  removeEventListener(type, fn) { if (this.on?.[type]) this.on[type] = this.on[type].filter((f) => f !== fn); }
  fire(type, init = {}) {
    const ev = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...init };
    for (const fn of [...(this.on?.[type] ?? [])]) fn(ev);
    return ev;
  }
  querySelectorAll(sel) { return selectAll(this, sel); }
  querySelector(sel) { return selectAll(this, sel)[0] ?? null; }
  closest(sel) { for (let n = this; n && n.tagName !== '#document'; n = n.parentElement) if (matchesAny(n, sel)) return n; return null; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); this.parentElement = null; }
  append(...kids) { for (const k of kids) { k.remove(); k.parentElement = this; this.children.push(k); } }
  appendChild(k) { this.append(k); return k; }
  after(...kids) {
    const p = this.parentElement;
    if (!p) return;
    for (const k of kids) { k.remove(); k.parentElement = p; }
    const at = p.children.indexOf(this) + 1;
    p.children.splice(at, 0, ...kids);
  }
  attachShadow() { this.shadow = new El('#shadow-root', {}, null); return this.shadow; }
  get style() { if (!this._style) this._style = { setProperty(n, v) { this[n] = String(v); } }; return this._style; }
}

const classes = (el) => String(el.attrs.class ?? '').split(/\s+/).filter(Boolean);

function compound(el, part) {
  const m = /^([a-z0-9-]*)/i.exec(part);
  if (m[1] && el.tagName !== m[1].toLowerCase()) return false;
  const rest = part.slice(m[0].length);
  for (const t of rest.matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([*]?=)"([^"]*)")?\]/g)) {
    if (t[1] !== undefined) { if (el.attrs.id !== t[1]) return false; }
    else if (t[2] !== undefined) { if (!classes(el).includes(t[2])) return false; }
    else if (t[4] === undefined) { if (!(t[3] in el.attrs)) return false; }
    else {
      const v = el.attrs[t[3]];
      if (v === undefined) return false;
      if (t[4] === '=' ? v !== t[5] : !v.includes(t[5])) return false;
    }
  }
  return true;
}

function parseSelector(sel) {
  return sel.split(/,(?![^\[]*\])/).map((c) => c.trim().split(/\s+(?![^\[]*\])/));
}

function chainMatches(el, parts) {
  if (!compound(el, parts[parts.length - 1])) return false;
  let i = parts.length - 2;
  for (let n = el.parentElement; n && i >= 0; n = n.parentElement) if (compound(n, parts[i])) i--;
  return i < 0;
}

const matchesAny = (el, sel) => parseSelector(sel).some((c) => chainMatches(el, c));

function selectAll(scope, sel) {
  const chains = parseSelector(sel);
  const out = [];
  const walk = (el) => {
    for (const k of el.children) {
      if (chains.some((c) => chainMatches(k, c))) out.push(k);
      walk(k);
    }
  };
  walk(scope);
  return out;
}

function makeDocument() {
  const doc = new El('#document', {}, null);
  const body = new El('body', {}, doc);
  doc.body = body;
  doc.documentElement = body;
  doc.createElement = (tag) => new El(tag, {}, null);
  doc.createElementNS = (ns, tag) => new El(tag, {}, null);
  doc.addEventListener = () => {};
  doc.readyState = 'complete';
  return doc;
}

const VOID = new Set(['img', 'input', 'br', 'hr', 'meta', 'link']);

function parseHtml(html) {
  const root = new El('#root', {}, null);
  let at = root;
  const body = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of body.matchAll(/<(\/?)([a-z][a-z0-9-]*)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>/gi)) {
    const [, close, tag, rest] = m;
    if (close) { at = at.parentElement ?? root; continue; }
    const attrs = {};
    for (const a of rest.matchAll(/([^\s=>]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    const el = new El(tag.toLowerCase(), attrs, at);
    if (!VOID.has(el.tagName)) at = el;
  }
  return root;
}

async function startRuntime({ doc, settings, dpr = 1, href = 'https://tradeit.gg/csgo/store', modal = null, site = null }) {
  const sent = [];
  let onPort = null;
  let onChanged = null;
  let onWindowMessage = null;
  let onMutation = null;
  let onSeen = null;
  const timers = new Map();
  let timerSeq = 0;
  const stored = { ...settings };
  const url = new URL(href);
  const win = {
    location: url,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: dpr,
    addEventListener: (type, fn) => { if (type === 'message') onWindowMessage = fn; },
    postMessage: () => {},
    removeEventListener: () => {},
  };
  const chrome = {
    runtime: {
      id: 'test',
      getURL: (p) => `chrome-extension://test/${p}`,
      connect: () => ({
        postMessage: (m) => { sent.push(JSON.parse(JSON.stringify(m))); },
        onMessage: { addListener: (fn) => { onPort = fn; } },
        onDisconnect: { addListener: () => {} },
      }),
      onMessage: { addListener: () => {} },
    },
    storage: {
      local: { get: async () => ({ ...stored }) },
      onChanged: { addListener: (fn) => { onChanged = fn; } },
    },
  };
  const ctx = vm.createContext({
    console, URL, URLSearchParams, Promise, Map, Set, WeakMap, WeakSet, JSON, Math, Date, Number, String, Object, Array, Error, RegExp, Symbol,
    Uint8Array, TextEncoder, TextDecoder, parseInt, parseFloat, isFinite, isNaN,
    document: doc, Element: El, location: url, chrome, performance: { now: () => Date.now() },
    IntersectionObserver: class { constructor(fn) { onSeen = fn; } observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { constructor(fn) { onMutation = fn; } observe() {} disconnect() {} takeRecords() { return []; } },
    NodeFilter: { SHOW_TEXT: 4 },
    CustomEvent: class { constructor(type) { this.type = type; } },
    getComputedStyle: (el) => ({ position: el?.position ?? 'static', marginRight: '0px' }),
    setTimeout: (fn, ms = 0) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
  });
  ctx.window = win;
  const run = (file) => vm.runInContext(fs.readFileSync(path.join(REPO, 'extension', file), 'utf8'), ctx, { filename: file });
  run('content/adapter-api.js');
  run('content/swap.js');
  run('sites/tradeit.js');
  if (site) run(site);
  const L = ctx.__inspektLens;
  L.theme = { TOKENS_CSS: '', mark: (d) => d.createElement('svg') };
  L.modal = modal ?? { open: () => ({ close() {} }) };
  run('content/runtime.js');
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const LONG_MS = 10 * 60 * 1000;
  const run1 = async (id) => { const { fn } = timers.get(id); timers.delete(id); fn(); await settle(); };
  const flush = async () => {
    await settle();
    for (let n = 0; n < 20; n++) {
      const due = [...timers].find(([, t]) => t.ms < LONG_MS);
      if (!due) return;
      await run1(due[0]);
    }
  };
  const long = () => [...timers].filter(([, t]) => t.ms >= LONG_MS);
  return {
    L,
    sent,
    take: (type) => { const out = sent.filter((m) => m.type === type); for (const m of out) sent.splice(sent.indexOf(m), 1); return out; },
    flush,
    longTimers: () => long().map(([, t]) => t.ms),
    async runLongTimers() { for (const [id] of long()) await run1(id); await flush(); },
    items(raw) {
      onWindowMessage({ source: win, origin: url.origin, data: { channel: L.CHANNEL, kind: 'items', items: raw } });
    },
    async mutated() {
      onMutation([{ type: 'childList', addedNodes: [], removedNodes: [{ nodeType: 1, localName: 'div' }] }]);
      await flush();
    },
    seen(el, on = true) { onSeen([{ target: el, isIntersecting: on }]); },
    say(msg) { onPort(msg); },
    async change(next) {
      Object.assign(stored, next);
      onChanged(Object.fromEntries(Object.keys(next).map((k) => [k, { newValue: next[k] }])), 'local');
      await flush();
    },
  };
}

module.exports = { El, parseHtml, makeDocument, startRuntime };
