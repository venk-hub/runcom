// SPDX-License-Identifier: Apache-2.0
// Module "rulings" (on screen: Saved answers): the only writer of <userData>/features/rulings.json.
// Nothing here presses a key or answers anything. It counts the answers the person gave, keeps the ones they chose to
// save, and says whether a waiting question matches one.
'use strict';
const fs = require('fs');
const path = require('path');
const { eligible, parse, hashOf, allowedCommand } = require('./logic');

const ASK_AT = 3;
const CAP = 200;
const STALE_MS = 30 * 24 * 3600 * 1000; // a saved answer switches itself off this long after it was last confirmed
const ANSWERS = { y: 'yes', esc: 'no' }; // "yes, always" (p) is never counted or saved

function register(api, { now = Date.now } = {}) {
  const store = api.store({ version: 1 });
  const pending = new Map(); // hash -> what was offered in this run: only these can be saved or silenced

  function load() {
    const data = store.get();
    if (!data && fs.existsSync(store.file)) throw new Error('Could not load saved answers.');
    const d = data || {};
    const list = (x) => (Array.isArray(x) ? x.filter((e) => e && typeof e === 'object') : []);
    return { answers: list(d.answers), never: list(d.never), counts: d.counts && typeof d.counts === 'object' ? d.counts : {}, allOff: d.allOff === true, seenBad: Array.isArray(d.seenBad) ? d.seenBad : [] };
  }
  function save(d) {
    const keys = Object.keys(d.counts);
    if (keys.length > CAP) for (const k of keys.sort((a, b) => d.counts[a].at - d.counts[b].at).slice(0, keys.length - CAP)) delete d.counts[k];
    d.answers = d.answers.slice(-CAP);
    d.never = d.never.slice(-CAP);
    store.set(d);
  }
  const changed = () => api.emit('changed', {});
  const stale = (a) => !(now() - a.confirmedAt <= STALE_MS); // no date counts as old
  // The file can be edited by any program running as the person: an entry is used only if it still holds together.
  const sound = (a) => (a.answer === 'yes' || a.answer === 'no') && a.hash === hashOf(a.agent, a.root, a.folder, a.excerpt) && allowedCommand(a.command) && (parse(a.excerpt) || {}).command === a.command;

  // files the store set aside as unreadable
  function badFiles() {
    try { return fs.readdirSync(path.dirname(store.file)).filter((n) => n.startsWith(`${path.basename(store.file)}.bad-`)); } catch { return []; }
  }
  const view = (a, allOff) => ({ id: a.hash, project: String(a.project || ''), folder: String(a.folder || ''), command: String(a.command || ''), answer: a.answer,
    used: Number(a.used) || 0, on: !allOff && a.on === true && !stale(a) && sound(a), expired: a.on === true && stale(a), changed: a.on !== true && a.changed === true, createdAt: a.createdAt });

  api.handle('state', () => {
    const d = load();
    return { allOff: d.allOff, setAside: badFiles().some((n) => !d.seenBad.includes(n)), answers: d.answers.map((a) => view(a, d.allOff)).sort((a, b) => b.createdAt - a.createdAt),
      never: d.never.map((n) => ({ id: n.hash, project: String(n.project || ''), folder: String(n.folder || ''), command: String(n.command || '') })) };
  });

  // The person answered `key` to this question (told by the Deck). -> { offer } when it is time to ask.
  api.handle('record', ({ question, key, cwd }) => {
    const e = eligible(question, cwd);
    if (!e) return {};
    const d = load();
    const answer = ANSWERS[key];
    const saved = d.answers.find((a) => a.hash === e.hash);
    const before = d.counts[e.hash];
    if (before && before.last === question.id) return {}; // the same asking, told twice
    // a different answer withdraws whatever was offered for this question
    const offered = pending.get(e.hash);
    const drop = offered && offered.answer !== answer ? { drop: e.hash } : {};
    if (drop.drop) pending.delete(e.hash);
    if (!answer) { // "yes, always": a different answer, so the run of the same one is over
      if (before) { delete d.counts[e.hash]; save(d); }
      changed();
      return drop;
    }
    const n = before && before.answer === answer ? before.n + 1 : 1;
    d.counts[e.hash] = { answer, n, at: now(), last: question.id };
    if (saved && saved.answer === answer && saved.on && !d.allOff) { saved.used = (Number(saved.used) || 0) + 1; saved.confirmedAt = now(); }
    else if (saved && saved.answer !== answer && saved.on) { saved.on = false; saved.changed = true; } // they changed their mind
    save(d);
    changed();
    const current = saved && saved.answer === answer && saved.on && !stale(saved);
    const turnedOff = saved && saved.answer === answer && !saved.on; // off stays off: only the panel turns it on
    if (n < ASK_AT || current || turnedOff || d.allOff || d.never.some((x) => x.hash === e.hash)) return drop;
    pending.set(e.hash, { ...e, answer });
    return { offer: { id: e.hash, project: e.project, folder: e.folder, command: e.command, answer, count: n } };
  });

  // Does this waiting question match a saved answer? Every check runs again here.
  api.handle('match', ({ question, cwd }) => {
    const e = eligible(question, cwd);
    if (!e) return null;
    const d = load();
    const a = !d.allOff && d.answers.find((x) => x.hash === e.hash);
    if (!a || a.on !== true || stale(a) || !sound(a)) return null;
    return { answer: a.answer, key: a.answer === 'yes' ? 'y' : 'esc' };
  });

  // Which of the offers a window is showing still stand (another window may have heard a different answer).
  api.handle('offered', ({ offers }) => (Array.isArray(offers) ? offers : [])
    .filter((o) => o && (pending.get(o.id) || {}).answer === o.answer).map((o) => o.id));
  api.handle('save', ({ id }) => {
    const e = pending.get(id);
    if (!e) throw new Error('That question is no longer waiting.');
    const d = load();
    d.answers = d.answers.filter((a) => a.hash !== id);
    d.answers.push({ ...e, on: true, used: 0, createdAt: now(), confirmedAt: now() });
    save(d);
    pending.delete(id);
    changed();
    return true;
  });
  // Not now (or Esc on the card): nothing is saved, and it takes three more of the same answer to ask again.
  api.handle('notNow', ({ id }) => {
    if (!pending.delete(id)) return false;
    const d = load();
    delete d.counts[id];
    save(d);
    return true;
  });
  api.handle('never', ({ id }) => {
    const e = pending.get(id);
    if (!e) return false;
    const d = load();
    if (!d.never.some((x) => x.hash === id)) d.never.push({ hash: id, project: e.project, folder: e.folder, command: e.command });
    save(d);
    pending.delete(id);
    changed();
    return true;
  });
  // The person's own edits from the panel. Only on/off and yes/no can change: never the command.
  const edit = (fn) => { const d = load(); fn(d); save(d); changed(); return true; };
  const one = (d, id) => { const a = d.answers.find((x) => x.hash === id); if (!a) throw new Error('that saved answer is gone'); return a; };
  api.handle('toggle', ({ id, on }) => edit((d) => { const a = one(d, id); a.on = on === true; delete a.changed; if (a.on) a.confirmedAt = now(); }));
  api.handle('edit', ({ id, answer }) => edit((d) => {
    if (answer !== 'yes' && answer !== 'no') throw new Error('the answer is Yes or No');
    Object.assign(one(d, id), { answer, confirmedAt: now(), changed: false });
  }));
  api.handle('delete', ({ id }) => edit((d) => { d.answers = d.answers.filter((a) => a.hash !== id); delete d.counts[id]; }));
  api.handle('dismissWarning', () => edit((d) => { d.seenBad = badFiles(); }));
  api.handle('offerAgain', ({ id }) => edit((d) => { d.never = d.never.filter((x) => x.hash !== id); }));
  api.handle('allOff', ({ off }) => { if (off === true) pending.clear(); return edit((d) => { d.allOff = off === true; }); });
}

module.exports = { register, ASK_AT };
