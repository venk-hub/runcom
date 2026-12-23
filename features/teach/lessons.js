// SPDX-License-Identifier: Apache-2.0
// Lessons in <project>/CLAUDE.md, AGENTS.md and RUNCOM.md, between Runcom's own two markers. No Electron here.
// Owner: the "write" engineer.
// These are the person's files. Nothing outside the markers is changed, and a section is edited line by line: it is
// never rebuilt, because something else (`runcom remember`, the person) may have written a line inside it.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const notes = require('../memory/notes');

const NAMES = ['CLAUDE.md', 'AGENTS.md', 'RUNCOM.md'];
const MAX_LESSON = 300;
const MAX_DOC = 1024 * 1024; // CLAUDE.md and AGENTS.md; RUNCOM.md has notes.MAX_FILE
const HOME_ERROR = 'This is your home folder or the top of the disk. Open a project folder first.';
const END = '<!-- runcom:lessons:end -->';
const START = /^<!-- runcom:lessons:start(?: sep=([0-2])(e)?)? -->$/;
const startLine = (sep, empty) => `<!-- runcom:lessons:start sep=${sep}${empty ? 'e' : ''} -->`;
const headingFor = (name) => (name === notes.FILE ? '## Lessons' : '## Lessons (from corrections the person made)');
const OUR_HEADING = /^## Lessons( \(from corrections the person made\))?\s*$/;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const idOf = (text) => sha(text).slice(0, 12);

// The text of a lesson as it will be written. Throws in plain words.
function lessonText(raw) {
  const t = notes.clean(raw);
  if (!t) throw new Error('Write the lesson first.');
  if (t.length > MAX_LESSON) throw new Error(`A lesson is at most ${MAX_LESSON} characters; this one has ${t.length}.`);
  if (notes.looksSecret(t)) throw new Error('This looks like it holds a password or key, so it is not written: every agent reads these files.');
  return t;
}

// ---- text only: no files here ---------------------------------------------------------------------------------

const split = (text) => text.match(/[^\n]*\n|[^\n]+$/g) || []; // every line keeps its own ending
const bare = (line, i) => (i === 0 ? line.replace(/^\uFEFF/, '') : line).replace(/\r?\n$/, '').replace(/\r$/, '');
const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');

// -> { lines, broken, block: null | { s, e, sep, empty } }
function parse(text) {
  const lines = split(text);
  const marks = [];
  lines.forEach((l, i) => { const t = bare(l, i).trim(); if (t.startsWith('<!-- runcom:lessons:')) marks.push({ i, t }); });
  if (!marks.length) return { lines, broken: false, block: null };
  const m = marks.length === 2 ? START.exec(marks[0].t) : null;
  if (!m || marks[1].t !== END) return { lines, broken: true, block: null };
  return { lines, broken: false, block: { s: marks[0].i, e: marks[1].i, sep: m[1] === undefined ? undefined : Number(m[1]), empty: !!m[2] } };
}

// The "- " lines after the Lessons heading, inside the markers. -> [{ i, id, text }]
function items({ lines, block }) {
  const out = [];
  if (!block) return out;
  let on = false;
  for (let i = block.s + 1; i < block.e; i++) {
    const l = bare(lines[i], i);
    if (/^#{1,6}\s/.test(l)) { on = OUR_HEADING.test(l); continue; }
    const m = on && /^[-*] (.*)$/.exec(l);
    const text = m ? notes.clean(m[1]) : '';
    if (text) out.push({ i, id: idOf(text), text });
  }
  return out;
}

const same = (text) => ({ next: text, added: [], removed: [] });

// text is null when there is no file. -> { next, added, removed }
function addTo(text, name, lesson) {
  if (text === null && name === notes.FILE) {
    const r = addTo(notes.template(), name, lesson);
    return { ...r, added: split(r.next).map(bare) };
  }
  const had = text === null ? '' : text;
  const eol = eolOf(had);
  const p = parse(had);
  const row = `- ${lesson}`;
  if (!p.block) {
    const empty = text !== null && had.replace(/^\uFEFF/, '') === '';
    const sep = text === null || empty ? 0 : had.endsWith(eol + eol) ? 0 : had.endsWith(eol) ? 1 : 2;
    const added = [startLine(sep, empty), headingFor(name), '', row, END];
    return { next: had + eol.repeat(sep) + added.join(eol) + eol, added, removed: [] };
  }
  const have = items(p);
  if (have.some((x) => x.id === idOf(lesson))) return same(had);
  const { lines, block } = p;
  let at; // insert before this line
  let added = [row];
  if (have.length) at = have[have.length - 1].i + 1;
  else {
    let h = block.s + 1;
    while (h < block.e && !OUR_HEADING.test(bare(lines[h], h))) h++;
    if (h === block.e) { at = block.e; added = [headingFor(name), '', row]; } else { at = h + 1; if (at < block.e && !bare(lines[at], at).trim()) at++; }
  }
  lines.splice(at, 0, ...added.map((l) => l + eol));
  return { next: lines.join(''), added, removed: [] };
}

// The section goes when its last lesson does: markers, heading and the separator recorded when it was added. Anything
// else found between the markers stays. next is null when the file held only what Runcom made it for.
function dropSection(text, p) {
  const { lines, block } = p;
  const eol = eolOf(text);
  let before = lines.slice(0, block.s).join('');
  const after = lines.slice(block.e + 1).join('');
  const inner = [];
  const gone = [bare(lines[block.s], block.s)];
  let afterHeading = false;
  for (let i = block.s + 1; i < block.e; i++) {
    const l = bare(lines[i], i);
    if (OUR_HEADING.test(l)) { gone.push(l); afterHeading = true; continue; }
    if (!(afterHeading && !l.trim())) inner.push(lines[i]);
    afterHeading = false;
  }
  gone.push(END);
  const kept = inner.some((l) => l.trim()) ? inner.join('') : '';
  // only at the end of the file: with text after it, the blank line is still separating two things
  if (block.sep !== 0 && !after && before.endsWith(eol + eol)) {
    before = before.slice(0, -eol.length);
    if (block.sep === 2 && !kept) before = before.slice(0, -eol.length);
  }
  if ((kept || after) && before && !before.endsWith('\n')) before += eol;
  const bom = block.s === 0 && text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const next = bom + before + kept + after;
  return { next: next === '' && block.sep === 0 && !block.empty ? null : next, removed: gone };
}

// Takes out the lines of one lesson; the section with it when it was the last.
function removeFrom(text, id) {
  if (text === null) return same(text);
  const p = parse(text);
  const hit = items(p).filter((x) => x.id === id);
  if (!hit.length) return same(text);
  const removed = hit.map((x) => bare(p.lines[x.i], x.i));
  for (const x of [...hit].reverse()) p.lines.splice(x.i, 1);
  const left = p.lines.join('');
  const q = parse(left);
  if (items(q).length) return { next: left, added: [], removed };
  const d = dropSection(left, q);
  return { next: d.next, added: [], removed: [d.removed[0], ...d.removed.slice(1, -1), ...removed, END] };
}

function editIn(text, id, lesson) {
  if (text === null) return same(text);
  const p = parse(text);
  const all = items(p);
  const hit = all.filter((x) => x.id === id);
  if (!hit.length || idOf(lesson) === id) return same(text);
  const there = all.some((x) => x.id === idOf(lesson)); // then the old line just goes: never two of one lesson
  const removed = hit.map((x) => bare(p.lines[x.i], x.i));
  for (const x of [...hit].reverse()) {
    if (x === hit[0] && !there) p.lines[x.i] = `- ${lesson}${/\r?\n$/.exec(p.lines[x.i])[0]}`;
    else p.lines.splice(x.i, 1);
  }
  return { next: p.lines.join(''), added: there ? [] : [`- ${lesson}`], removed };
}

// ---- files ----------------------------------------------------------------------------------------------------

function checkRoot(root) {
  if (!root || typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('There is no project folder here.');
  let r;
  try { r = fs.realpathSync.native(root); if (!fs.statSync(r).isDirectory()) throw new Error('not a folder'); } catch { throw new Error('That folder cannot be opened.'); }
  let home = os.homedir();
  try { home = fs.realpathSync.native(home); } catch {}
  if (r === home || r === path.parse(r).root) throw new Error(HOME_ERROR);
  return r;
}
const lstat = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

// Where a name really is, as bin/init.js target(): a link is followed only inside the folder.
function target(root, name) {
  const file = path.join(root, name);
  const st = lstat(file);
  if (!st) return { file };
  if (st.isFile()) return { file: fs.realpathSync.native(file) };
  if (!st.isSymbolicLink()) return { skip: `${name} is not a plain file, so it is left alone.` };
  if (name === notes.FILE) return { skip: `${name} is a link, so it is left alone.` };
  try {
    const to = fs.realpathSync.native(file);
    if (to.startsWith(root + path.sep) && !path.relative(root, to).split(path.sep).includes('.git') && fs.statSync(to).isFile()) return { file: to };
  } catch { /* dangling */ }
  return { skip: `${name} is a link to somewhere outside this folder (or to nothing), so it is left alone.` };
}

// null: no such file. Anything that cannot be read exactly throws, so it is never taken for absent.
function load(file, name) {
  const max = name === notes.FILE ? notes.MAX_FILE : MAX_DOC;
  const st = lstat(file);
  if (!st) return null;
  if (!st.isFile()) throw new Error(`${name} is not a plain file, so it is left alone.`);
  if (st.size > max) throw new Error(`${name} is over ${max / 1024} KB, so it is left alone.`);
  let raw;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { raw = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
  } catch { throw new Error(`${name} cannot be read, so it is left alone.`); }
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw); } catch { throw new Error(`${name} is not UTF-8 text, so it is left alone.`); }
}

// -> [{ name, file, had, skip }], one per name; a second name for the same file is skipped.
function files(root) {
  const seen = new Map();
  return NAMES.map((name) => {
    try {
      const t = target(root, name);
      if (t.skip) return { name, skip: t.skip };
      const st = lstat(t.file);
      const key = st ? `${st.dev}:${st.ino}` : t.file;
      if (seen.has(key)) return { name, skip: `${name} is the same file as ${seen.get(key)}, so it is written once.`, twin: true };
      seen.set(key, name);
      const had = load(t.file, name);
      if (had !== null && parse(had).broken) return { name, file: t.file, skip: `The lesson markers in ${name} are broken (one is missing or there are two), so it is left alone. Put them right by hand.` };
      return { name, file: t.file, had };
    } catch (e) { return { name, skip: e.code ? `${name} cannot be read, so it is left alone.` : e.message }; }
  });
}

function writable(root, file, had) {
  try {
    fs.accessSync(had === null ? root : path.dirname(file), fs.constants.W_OK); // the rename needs the folder
    if (had !== null) fs.accessSync(file, fs.constants.W_OK); // and would get round a read-only file
    return true;
  } catch { return false; }
}

function normalize(change) {
  const c = change || {};
  if (c.kind === 'add') return { kind: 'add', text: lessonText(c.text) };
  if (c.kind !== 'edit' && c.kind !== 'remove') throw new Error('Runcom did not understand that change.');
  const id = String(c.id || '');
  return c.kind === 'edit' ? { kind: 'edit', id, text: lessonText(c.text) } : { kind: 'remove', id };
}
const apply1 = (e, c) => (c.kind === 'add' ? addTo(e.had, e.name, c.text) : c.kind === 'edit' ? editIn(e.had, c.id, c.text) : removeFrom(e.had, c.id));

// What a change would do, with nothing written. -> { root, change, entries, token }
function plan(root, change) {
  root = checkRoot(root);
  const c = normalize(change);
  let found = false;
  const entries = files(root).map((e) => {
    const out = { name: e.name, file: e.file, had: e.had, next: e.had, action: 'skip', added: [], removed: [], note: e.skip || '' };
    if (e.skip) return out;
    if (c.kind !== 'add' && e.had !== null && items(parse(e.had)).some((x) => x.id === c.id)) found = true;
    const r = apply1(e, c);
    if (r.next === e.had) return { ...out, action: 'same' };
    if (!writable(root, e.file, e.had)) return { ...out, note: e.had === null ? `${e.name} cannot be made: this folder is read-only.` : `${e.name} is read-only, so it is left alone.` };
    if (e.name === notes.FILE && r.next !== null && Buffer.byteLength(r.next) > notes.MAX_FILE) return { ...out, note: `${e.name} would be over ${notes.MAX_FILE / 1024} KB, so it is left alone. Shorten it first.` };
    return {
      ...out, next: r.next, added: r.added, removed: r.removed,
      action: e.had === null ? 'create' : parse(e.had).block ? 'update' : 'add',
      note: r.next === null ? `${e.name} held only lessons, so the file is deleted.` : '',
    };
  });
  if (c.kind !== 'add' && !found) throw new Error('That lesson is no longer in the files. Open the list again.');
  const token = sha(JSON.stringify([root, c, entries.map((e) => [e.name, e.action, e.file || '', e.had === undefined ? '' : e.had, e.note])]));
  return { root, change: c, entries, token };
}

// The same lock as notes.js, so `runcom remember` and this never write RUNCOM.md at once.
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
function locked(root, fn) {
  const lock = path.join(root, `.${notes.FILE}.lock`);
  const until = Date.now() + 8000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); break; } catch (e) {
      if (e.code !== 'EEXIST') throw new Error('Runcom cannot write in this folder, so nothing was changed.');
      const st = lstat(lock);
      if (st && Date.now() - st.mtimeMs > 5000) { fs.rmSync(lock, { force: true }); continue; }
      if (Date.now() > until) throw new Error('These files are being written by something else. Try again.');
      pause();
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

const moved = (name) => Object.assign(new Error(`${name} changed just now, so it was not written. Look at the change again.`), { changed: true });
// `from` is what the file must still hold (null: not there), `to` what it gets (null: deleted).
function replace(file, name, from, to) {
  if (to === null) {
    if (load(file, name) !== from) throw moved(name);
    fs.unlinkSync(file);
    return;
  }
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    const st = lstat(file);
    fs.writeFileSync(tmp, to, { mode: 0o644, flag: 'wx' });
    if (st) fs.chmodSync(tmp, st.mode & 0o7777);
    if (load(file, name) !== from) throw moved(name);
    if (from !== null) fs.renameSync(tmp, file);
    else {
      // a new file must never land on one made meanwhile
      try { fs.linkSync(tmp, file); } catch (e) { if (e.code === 'EEXIST') throw moved(name); fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL); }
    }
  } finally { fs.rmSync(tmp, { force: true }); }
}

// All of them or none: a failure puts the earlier ones back, unless someone has written to them since.
function writeAll(list) {
  const done = [];
  try {
    for (const w of list) { replace(w.file, w.name, w.from, w.to); done.push(w); }
  } catch (err) {
    const stuck = [];
    for (const w of done.reverse()) { try { replace(w.file, w.name, w.to, w.from); } catch { stuck.push(w.name); } }
    if (stuck.length) throw new Error(`Writing failed part way, and ${stuck.join(', ')} kept the change: ${err.message}`);
    if (err.changed) throw err;
    throw new Error(`Nothing was changed, because a file could not be written: ${err.message}`);
  }
}

// -> { ok, error?, changed?, root, id, change, record }. record is what undo() needs.
function apply(root, change, token) {
  const r = checkRoot(root);
  return locked(r, () => {
    const p = plan(r, change);
    if (p.token !== token) return { ok: false, changed: true, error: 'The files changed since you looked. Check the change again.' };
    const todo = p.entries.filter((e) => e.next !== e.had);
    if (!todo.length) return { ok: false, error: p.entries.some((e) => e.action === 'same') ? 'That lesson is already in the files.' : p.entries.map((e) => e.note).join(' ') };
    try { writeAll(todo.map((e) => ({ file: e.file, name: e.name, from: e.had, to: e.next }))); } catch (e) { return { ok: false, changed: !!e.changed, error: e.message }; }
    const old = p.change.id && todo.map((e) => items(parse(e.had || '')).find((x) => x.id === p.change.id)).find(Boolean);
    return {
      ok: true, root: r, change: p.change, id: p.change.text ? idOf(p.change.text) : p.change.id,
      createdNotes: todo.some((e) => e.name === notes.FILE && e.had === null),
      record: { root: r, change: p.change, oldText: old ? old.text : '', files: todo.map((e) => ({ name: e.name, before: e.had, after: e.next, added: e.added.length > 0 })) },
    };
  });
}

// An untouched file goes back exactly. One edited since keeps the edits; only our lesson is put right.
function undo(record) {
  const r = checkRoot(record.root);
  const c = record.change;
  return locked(r, () => {
    const messages = [];
    const list = [];
    for (const f of record.files) {
      try {
        const t = target(r, f.name);
        if (t.skip) { messages.push(t.skip); continue; }
        const cur = load(t.file, f.name);
        let to = f.before;
        if (cur !== f.after) {
          if (cur === null) { messages.push(`${f.name} has been removed since, so it was not brought back.`); continue; }
          if (parse(cur).broken) { messages.push(`${f.name} was not changed: its lesson markers are broken.`); continue; }
          if (c.kind === 'add') to = removeFrom(cur, idOf(c.text)).next;
          else if (c.kind === 'remove') to = addTo(cur, f.name, record.oldText).next;
          else {
            const now = items(parse(cur)).some((x) => x.id === idOf(c.text));
            if (!f.added) to = addTo(cur, f.name, record.oldText).next; // the edit had only dropped the old line
            else to = now ? editIn(cur, idOf(c.text), record.oldText).next : cur;
          }
          if (to === cur) { messages.push(`${f.name} was left as it is: it has been edited since.`); continue; }
          messages.push(`${f.name} was edited since, so only the lesson was undone there.`);
        }
        if (to === cur) continue;
        if (!writable(r, t.file, cur)) { messages.push(`${f.name} is read-only, so it was not changed.`); continue; }
        list.push({ file: t.file, name: f.name, from: cur, to });
      } catch (e) { messages.push(`${f.name} was not changed: ${e.message}`); }
    }
    try { writeAll(list); } catch (e) { return { ok: false, messages: [...messages, e.message] }; }
    return { ok: list.length > 0, messages };
  });
}

// The lessons as the files have them now. -> { lessons: [{ id, text, files }], problems }
function list(root) {
  root = checkRoot(root);
  const all = new Map();
  const problems = [];
  for (const e of files(root)) {
    if (e.skip) { if (!e.twin) problems.push(e.skip); continue; }
    if (e.had === null) continue;
    for (const x of items(parse(e.had))) {
      const l = all.get(x.id) || { id: x.id, text: x.text, files: [] };
      if (!l.files.includes(e.name)) l.files.push(e.name);
      all.set(x.id, l);
    }
  }
  return { lessons: [...all.values()], problems };
}

module.exports = { NAMES, MAX_LESSON, HOME_ERROR, END, idOf, lessonText, parse, items, addTo, editIn, removeFrom, checkRoot, plan, apply, undo, list };
