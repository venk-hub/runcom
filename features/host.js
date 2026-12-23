// SPDX-License-Identifier: Apache-2.0
// The main-process side of the module API (documented in BUILD-PLAN.md). A module's features/<name>/main.js exports
// register(api). A module that fails to load or throws is logged and left out; Runcom runs on without it.
'use strict';
const fs = require('fs');
const path = require('path');
const NAMES = require('./names');
const questions = require('./questions');
const { makeStore } = require('./store');
const { makeArtifacts } = require('./artifacts');

function makeHost({ userData, windows = () => [], control = () => null, askRenderer, panes = new Map(), previousJournal = () => null, names = NAMES, dir = __dirname } = {}) {
  const handlers = new Map(); // "<module>.<method>" -> fn(args)
  const ops = new Map(); // "feature:<module>.<verb>" -> { run(args, from, alive), free }
  const reportListeners = new Set();
  const listDecorators = new Set();
  const artifacts = makeArtifacts();
  let parked = null; // api.parkedCheck
  const stores = new Map();
  const store = (name, opts) => { if (!stores.has(name)) stores.set(name, makeStore(path.join(userData(), 'features'), name, opts)); return stores.get(name); };
  const send = (module, event, data) => { for (const w of windows()) if (!w.isDestroyed()) w.webContents.send('features:event', module, event, data); };
  const ctl = () => { const c = control(); if (!c) throw new Error('Runcom\'s control server is not running'); return c; };
  const windowOf = (id) => { const r = panes.get(Number(id)); if (!r) throw new Error(`no pane ${id}`); return r; };
  // What is waiting, in every window: each window says which of its panes are, and questions.build reads them.
  async function allQuestions() {
    const rows = [];
    for (const wc of new Set([...panes.values()].map((r) => r.wc))) if (!wc.isDestroyed()) {
      // all panes at once: one after another took seconds with many waiting
      rows.push(...await Promise.all(((await askRenderer(wc, 'featureWaiting')) || []).map(async (row) => {
        const r = panes.get(row.pane);
        let proc = '';
        try { proc = r.p.process || ''; } catch {} // gone meanwhile: the command line has to do
        let { run } = row;
        try { if (row.blocked) run = (await control().person.running(row.pane)).run; } catch {} // the window's is seconds old
        return { ...row, proc, run };
      })));
    }
    return questions.build(rows);
  }
  // Which choice of the question on this screen the typed bytes were, or null. Codex's trust screen is left out: its
  // "enter" is not read from the highlight, so it could be either answer.
  function typed(row, data) {
    const r = panes.get(row.pane);
    let proc = '';
    try { proc = r.p.process || ''; } catch {}
    const [question] = questions.build([{ ...row, proc }]);
    if (!question || (question.agent === 'codex' && question.promptId === 'trust')) return null;
    const bytes = { enter: '\r', esc: '\x1b' };
    let choice = question.choices.find((c) => !c.key.includes(' ') && (bytes[c.key] || c.key) === data);
    // Enter on Claude's approval takes the highlighted line: that is "yes" only when the highlight is on it
    if (!choice && data === '\r' && question.agent === 'claude' && /^\s*\u276f\s*1\.\s*Yes\b/m.test(question.excerpt)) choice = question.choices.find((c) => c.label === 'yes');
    return choice ? { question, key: choice.key } : null;
  }
  artifacts.onAdd((a) => send('core', 'artifact', a));

  for (const name of names) {
    const file = path.join(dir, name, 'main.js');
    if (!fs.existsSync(file)) continue;
    try {
      require(file).register({
        name,
        handle: (method, fn) => handlers.set(`${name}.${method}`, fn), // called from the window: api.invoke(method, args)
        // called from the CLI: ctx.call('<verb>', args) -> fn(args, fromPane, alive). { free: true }: needs no first-launch notice
        op: (verb, fn, { free = false } = {}) => ops.set(`feature:${name}.${verb}`, { run: fn, free }),
        emit: (event, data) => send(name, event, data),
        store: (opts) => store(name, opts),
        artifacts, questions: allQuestions,
        person: () => ctl().person, // control.js: what a module does for the person
        parkedCheck: (fn) => { parked = fn; }, // fn(jid) -> record|null: control.js types nothing into such a pane
        onReport: (fn) => reportListeners.add(fn),
        // What is known about every pane (control.js person.facts), and extra fields for `runcom list`.
        facts: () => ctl().person.facts(),
        decorateList: (fn) => listDecorators.add(fn),
        // For CLI ops acting for a pane: the CLI's own guarded operations, so the permission questions apply.
        drive: (op, args, from, alive) => ctl().drive(op, args, from, alive),
        userData,
      });
    } catch (err) { console.error(`features/${name}: ${err.message}`); }
  }

  // Calls from the window that are not a module's own.
  const core = {
    send: (a) => ctl().person.send(a.pane, a.text, a.opts),
    running: (a) => ctl().person.running(a.pane),
    brief: (a) => ctl().person.brief(a.pane),
    typed: (a) => typed(a.row, a.data),
    keys: (a) => ctl().person.keys(a.pane, a.keys, a.opts),
    answer: (a) => ctl().person.answer(a.pane, a.opts),
    questions: allQuestions,
    'artifacts.list': (a) => {
      seed();
      return artifacts.list(a);
    },
    'artifacts.scan': (a) => artifacts.scan(a.projectRoot, a),
    'artifacts.add': (a) => artifacts.add({ ...a, source: 'submitted' }),
    'store.get': (a) => store(a.module).get(),
    'store.set': (a) => store(a.module).set(a.data),
    'store.patch': (a) => store(a.module).update((d) => ({ ...(d || {}), ...a.data })),
    'file.read': (a) => { // for previews: only under the project folder, at most 2 MB
      const { inside } = require('./artifacts');
      if (!inside(a.projectRoot, a.path)) throw new Error('that file is not in the project folder');
      const st = fs.statSync(a.path);
      if (st.size > 2 << 20) throw new Error('that file is too big to preview (over 2 MB)');
      return { size: st.size, mtime: st.mtimeMs, base64: fs.readFileSync(a.path).toString('base64') };
    },
  };
  // The last reports of the run before, once: all the journal keeps.
  let seeded = false;
  function seed() {
    const prev = previousJournal();
    if (seeded || !prev) return;
    seeded = true;
    for (const e of Object.values(prev.panes || {})) {
      if (e.reportSent && e.reportSent.text) artifacts.add({ pane: e.id, paneName: e.name, project: e.project, cwd: e.cwd, agent: e.agent, verified: e.reportSent.verified, text: e.reportSent.text, at: e.reportSent.at, source: 'journal' });
    }
  }

  return {
    store, artifacts, questions: allQuestions,
    op: (name) => ops.get(name) || null,
    // control.js calls this for `list`: every module's extra fields go into the rows.
    decorateRows(rows, facts) {
      const byId = new Map(facts.map((f) => [f.id, f]));
      for (const row of rows) for (const fn of listDecorators) {
        try { if (byId.has(row.id)) Object.assign(row, fn(row, byId.get(row.id))); } catch (err) { console.error('features list:', err.message); }
      }
    },
    parked: (jid) => (parked ? parked(jid) : null),
    // control.js calls this for every `runcom msg`.
    report(r) {
      const rec = panes.get(r.from);
      const info = { ...r, agent: rec ? questions.agentIn(rec.p && rec.p.process, rec.cmd) : '', verified: r.verified };
      Promise.resolve(rec && askRenderer ? askRenderer(rec.wc, 'featurePane', { id: r.from }).catch(() => null) : null).then((p) => {
        const full = { ...info, paneName: p ? p.name : '', project: p ? p.project : '', projectRoot: p ? p.projectRoot : '', cwd: p ? p.cwd : '' };
        artifacts.add({ ...full, pane: r.from });
        for (const f of reportListeners) { try { f(full); } catch (err) { console.error('features report:', err.message); } }
      });
    },
    async invoke(module, method, args) {
      const fn = module === 'core' ? Object.prototype.hasOwnProperty.call(core, method) && core[method] : handlers.get(`${module}.${method}`);
      if (!fn) throw new Error(`no handler ${module}.${method}`);
      return fn(args || {});
    },
    windowOf,
  };
}

// main.js calls this once.
function init({ ipcMain, ...ctx }) {
  const host = makeHost(ctx);
  ipcMain.handle('features:invoke', async (_e, module, method, args) => {
    try { return { ok: true, value: await host.invoke(String(module), String(method), args) }; } catch (err) { return { ok: false, error: err.message || String(err) }; }
  });
  return host;
}

module.exports = { init, makeHost };
