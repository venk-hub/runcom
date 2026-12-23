// SPDX-License-Identifier: Apache-2.0
// A small stand-in window for renderer.js: just enough DOM, api and timers to press keys and read the screen.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeWindow({ panes = [{ id: 1, name: 'lead', agent: 'claude', cmd: 'claude', projectRoot: '/p', driver: 0 }], saved = {} } = {}) {
  const doc = {};
  const simple = (el, sel) => {
    let s = sel.trim(); const nots = [];
    s = s.replace(/:not\(([^)]*)\)/g, (_, x) => { nots.push(x); return ''; });
    if (nots.some((x) => (x === ':disabled' ? el.disabled : simple(el, x)))) return false;
    const tag = /^[a-z0-9]+/i.exec(s); if (tag && el.tagName !== tag[0]) return false;
    for (const m of s.matchAll(/\.([\w-]+)/g)) if (!el.className.split(' ').includes(m[1])) return false;
    for (const m of s.matchAll(/\[data-([\w-]+)(?:="([^"]*)")?\]/g)) { const v = el.dataset[m[1]]; if (v === undefined || (m[2] !== undefined && String(v) !== m[2])) return false; }
    return true;
  };
  class El {
    constructor(tag) { Object.assign(this, { tagName: tag, className: '', dataset: {}, children: [], parent: null, own: '', value: '', disabled: false, attrs: {}, on: {} }); this.style = {}; }
    get classList() { const set = (f) => { const c = new Set(this.className.split(' ').filter(Boolean)); f(c); this.className = [...c].join(' '); }; return { add: (x) => set((c) => c.add(x)), remove: (x) => set((c) => c.delete(x)), toggle: (x, v) => set((c) => (v ? c.add(x) : c.delete(x))), contains: (x) => this.className.split(' ').includes(x) }; }
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.replaceChildren(); this.own = String(v); }
    get isConnected() { return this === doc.body || !!(this.parent && this.parent.isConnected); }
    adopt(c, at) { c.remove(); c.parent = this; this.children.splice(at, 0, c); }
    append(...cs) { for (const c of cs) this.adopt(c, this.children.filter((x) => x !== c).length); }
    prepend(...cs) { cs.forEach((c, i) => this.adopt(c, i)); }
    insertBefore(c, ref) { c.remove(); this.adopt(c, ref ? this.children.indexOf(ref) : this.children.length); }
    after(c) { c.remove(); this.parent.adopt(c, this.parent.children.indexOf(this) + 1); }
    remove() { if (!this.parent) return; if (this.contains(doc.activeElement)) doc.activeElement = doc.body; this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    replaceChildren(...cs) { for (const c of [...this.children]) c.remove(); this.own = ''; this.append(...cs); }
    contains(e) { for (let x = e; x; x = x.parent) if (x === this) return true; return false; }
    matches(sel) { return sel.split(',').some((s) => simple(this, s)); }
    closest(sel) { for (let x = this; x; x = x.parent) if (x.matches(sel)) return x; return null; }
    querySelectorAll(sel) { const out = []; const walk = (e) => { for (const c of e.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
    focus() { if (this.isConnected) doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    click() { if (this.disabled) return; const e = { target: this, preventDefault() {}, stopPropagation() {} }; return this.onclick && this.onclick(e); }
  }
  doc.body = new El('body'); doc.activeElement = doc.body;
  const h = (tag, cls, text) => { const e = new El(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const timers = new Map(); let nextTimer = 1;
  const w = { doc, h, panes, sent: [], invoked: [], commands: {}, went: [], saved, plan: null, planError: null, questions: [] };
  const body = h('div', 'ft-body'), el = h('div', 'ft-surface'); el.append(body);
  w.panel = { el, body, get isOpen() { return el.isConnected; }, open() { if (el.isConnected) return; doc.body.append(el); body.focus(); if (w.onOpen) w.onOpen(); }, close() { el.remove(); } };
  let paneFn = [];
  const api = {
    h,
    store: () => ({ get: async () => w.saved, set: async (d) => { w.saved = d; }, patch: async (d) => { w.saved = { ...w.saved, ...d }; } }),
    registerOverlay: (o) => { w.onOpen = o.onOpen; return w.panel; },
    addPill: () => { const p = { set: (o) => Object.assign(p, o) }; w.pill = p; return p; },
    registerCommand: (c) => { w.commands[c.id] = c.run; },
    getPanes: () => w.panes,
    onPaneState: (f) => paneFn.push(f),
    questions: async () => w.questions,
    goToPane: (id) => w.went.push(id),
    sendText: async (pane, text) => { w.sent.push({ pane, text }); return { result: 'working' }; },
    invoke: async (method, args) => {
      w.invoked.push({ method, args });
      if (method === 'plan:begin') { w.plan = null; return { requestId: `r${w.invoked.length}` }; }
      if (method === 'plan:read') return { plan: w.plan, error: w.planError };
      if (method === 'plan:verify') return true;
      return true;
    },
    artifacts: { read: async () => { if (!w.plan) throw new Error('ENOENT'); return { base64: Buffer.from(JSON.stringify(w.plan)).toString('base64') }; } },
  };
  const window = { features: { register: (_, f) => f(api) }, addEventListener() {}, dispatchEvent() {} };
  const context = { window, document: doc, atob, Date, Math, JSON, Event: class {}, cur: { focused: { id: 1 } },
    setInterval: (f) => { timers.set(nextTimer, f); return nextTimer++; }, clearInterval: (id) => timers.delete(id), setTimeout: () => 0, clearTimeout() {} };
  w.context = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8'), context);

  w.settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  w.tick = async () => { for (const f of [...timers.values()]) await f(); await w.settle(); };
  w.paneChange = async (p) => { for (const f of paneFn) f(p); await w.settle(); };
  w.q = (s) => doc.body.querySelector(s);
  w.all = (s) => doc.body.querySelectorAll(s);
  w.button = (text) => w.all('button').find((b) => b.textContent === text);
  // A key, as the focused element gets it: listeners bubble up; a button left alone clicks itself on Enter or space.
  w.key = async (key, mods = {}) => {
    const target = doc.activeElement; let stopped = false, prevented = false;
    const e = { key, target, ...mods, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = true; } };
    for (let x = target; x && !stopped; x = x.parent) { for (const f of x.on.keydown || []) f(e); if (x.onkeydown) x.onkeydown(e); }
    if (!prevented && target.tagName === 'button' && (key === 'Enter' || key === ' ') && !mods.metaKey) target.click();
    await w.settle();
  };
  w.fivePlan = () => ({ sentence: 'test it', requestId: w.saved.requestId, id: 'p1', jobs: ['Date check', 'Tester', 'Writer'].map((role, i) => ({ n: i + 1, role, agent: 'codex', folder: '.', result: 'r', after: [] })) });
  // open the box, ask, and have the lead answer
  w.ask = async () => { await w.settle(); w.commands.open(); await w.settle(); const t = w.q('[data-say="sentence"]'); t.value = 'test it'; w.button('Make the plan').click(); await w.settle(); };
  w.planned = async () => { await w.ask(); w.plan = w.fivePlan(); await w.tick(); w.context.Date = class extends Date { static now() { return Date.now() + 5000; } }; };
  w.starts = () => w.sent.filter((s) => /^Start /.test(s.text));
  return w;
}
module.exports = { makeWindow };
