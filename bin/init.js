// SPDX-License-Identifier: Apache-2.0
// What `runcom init` writes, and how `runcom init --remove` takes exactly that out again.
// Plain Node, no Runcom connection: bin/gridterm.js calls run(); scripts/test-init.js tests it in temporary folders.
//
// Three kinds of thing are written, all small, none ever overwriting anything of the person's:
//   0. RUNCOM.md, the project's shared notes (features/memory owns its format), made from the empty template if absent.
//      The app's "Set up" card calls setUp() here: the same plan as `runcom init`, minimal form.
//   1. a marked block in AGENTS.md and CLAUDE.md (and GEMINI.md with --gemini): the working agreement, short enough to
//      be read in full. A block is added at the end of an existing file, or makes a new file; nothing else in the file
//      is touched. Its start line records how many separator characters were added before it, so --remove can give
//      the file back byte for byte.
//   2. with --structure: a .runcom/ folder (README.md, board.md, briefs/, reports/). A file that already exists is
//      never replaced. What was created is written down in .runcom/.init-manifest.json with a checksum of each file;
//      --remove deletes only files still identical to what was written, and keeps any the person has since edited.
//   3. with --structure --gitignore (or "yes" at the question asked in a terminal): a marked block in .gitignore.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// ---------------------------------------------------------------------------------------------------------------
// The working agreement. ONE list: the note in AGENTS.md / CLAUDE.md / GEMINI.md, .runcom/README.md, `runcom brief`
// and `runcom init <pane>` all draw on it, so they cannot drift apart.
const REPORT_LINE = 'When you finish, run: runcom msg {driver} --from {pane} --token {token} "<your result>"';
const AGREEMENT = [
  ['Driver', 'The driver (the agent the person talks to) stays in its own pane. It opens workers with `runcom new` in its OWN project, in a tab named for the job (`runcom new --tab <job> --count <n>`), and starts the agent in each with `runcom start <pane> <codex|claude> --task <file>`. It does not open or move panes in another project unless the person asks.'],
  ['One job, one folder', 'Each worker gets one job and one folder it may write to: a subfolder, or its own git worktree and branch when several workers change the same code (`git worktree add ../<name> -b <name>`). Workers never write in each other\'s folders and never touch the driver\'s pane.'],
  ['Briefs', `Every brief is written out in full (a worker cannot see your chat): goal, files to read, the one folder it may write to, what is off limits, and it ends with the report line, exactly as written (\`runcom start\` adds it if the task lacks it; \`runcom send\` fills in the three {values}):  ${REPORT_LINE}`],
  ['Results', 'Results come back by message (`runcom inbox`), not by reading screens. A message is a claim: check it before you build on it.'],
  ['Review', 'A worker that did not write the code reviews it: it reads the diff and runs the tests, and does not edit it.'],
  ['Shared facts', 'When you learn something the other agents need (a decision, where something lives, a trap), run `runcom remember "<one sentence>"`.'],
  ['Running state', 'Write the state down so a restarted driver can pick up: `runcom journal` says where every pane and agent was; the board file says what is open, who owns it and what is done.'],
];
// The shared notes. The format and the line are features/memory's (qa/setup-contract.md); a test compares them.
const NOTES_FILE = 'RUNCOM.md';
const LINE = 'Read RUNCOM.md in this folder first: the project\'s shared notes';
const NOTES_TEMPLATE = ['Shared notes for the agents working in this project. Runcom shows this file to every agent it starts here.',
  'Edit it freely. Agents add a fact the others need with: runcom remember "one sentence"', '',
  '## Decided', '', '## Useful now', '', '## Still open', ''].join('\n');
const BOARD_HOME = '.runcom/board.md';
// The project folder `init --structure` makes is named after the product (DIR). The rename tool changes DIR's literal with the
// product; LEGACY_DIR is the name older versions used, kept so a project that has one is recognised and its folder moved.
const DIR = '.runcom';
const LEGACY_DIR = '.gridterm'; // rename:keep


function agreementLines(structure, { indent = '', wrap = false } = {}) {
  const out = AGREEMENT.map(([k, v]) => `${indent}- **${k}.** ${v}`);
  out[out.length - 1] = out[out.length - 1].replace(/the board file says/, structure ? `\`${BOARD_HOME}\` says` : 'a plain board file (say which: BOARD.md, for example) says');
  if (structure) out.push(`${indent}- **Files.** \`.runcom/board.md\` (task, owner pane, folder, status), \`.runcom/briefs/\` (the briefs sent), \`.runcom/reports/\` (what came back). Details: \`.runcom/README.md\`.`);
  return out;
}

// The block written into AGENTS.md, CLAUDE.md and GEMINI.md.
function projectNote(structure, line = false) {
  return [
    '## Runcom: how agents work together here',
    '',
    ...(line ? [LINE, ''] : []),
    'This project is worked on in Runcom, a terminal with several panes that agents can use together. If the `runcom` command',
    'is available (try `runcom list`), run `runcom brief` before you start. The working agreement for this project:',
    '',
    ...agreementLines(structure),
  ].join('\n');
}

// "How to organise a multi-agent job", for `runcom brief` (the same agreement, indented to sit in the page).
function briefSection() {
  return [
    'How to organise a multi-agent job (the working agreement; a project\'s AGENTS.md may repeat it)',
    ...AGREEMENT.map(([k, v]) => `  ${k}: ${v}`),
    '  Before any round that changes code, make a copy or a branch you can go back to. The first round of a new job can be read-only.',
  ].join('\n') + '\n';
}

// What `runcom init <pane>` types into a running agent: one line (a newline would submit it early).
const DRIVER_PROMPT = 'You are running inside Runcom, a terminal with several panes, and you are the driver for this tab: you can use the other panes to run commands, start other agents, give them tasks and collect their results. Run `runcom brief` now and read it, especially "How to organise a multi-agent job". Work that way: stay in your own pane; open workers in your own project (runcom new --tab <job>) and start each agent with runcom start <pane> <codex|claude> --task <file>; one job and one folder each (a git worktree and branch if several change the same code); end every brief with the report line; take results by message, not by reading screens; have a worker that did not write the code review it; keep the running state in runcom journal and a board file. Then run `runcom list` and tell me in two or three lines what panes you have to work with. Do not start anything else yet.';

// ---------------------------------------------------------------------------------------------------------------
// Files that init may only add to: a block between two marker lines.
// START carries " sep=N": N characters of separator written in front of it (so removing gives the file back exactly).
const mk = (style) => {
  const [a, z] = style === 'html' ? ['<!-- ', ' -->'] : ['# ', ''];
  return {
    start: (sep, empty) => `${a}gridterm:start${sep === undefined ? '' : ` sep=${sep}${empty ? 'e' : ''}`}${z}`,
    startRe: new RegExp(`${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}gridterm:start(?: sep=(\\d)(e)?)?${z.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    end: `${a}gridterm:end${z}`,
  };
};
const HTML = mk('html');
const HASH = mk('hash');

// Returns { text, what }: what: 'created' | 'added' | 'updated' | 'same'.
function withBlock(had, body, M) {
  const END = M.end;
  if (had !== null) {
    const m = M.startRe.exec(had);
    const j = m ? had.indexOf(END, m.index) : -1;
    if (m && j > m.index) { // refresh in place, keeping its recorded separator
      const sep = m[1] === undefined ? undefined : Number(m[1]);
      const next = had.slice(0, m.index) + `${M.start(sep, !!m[2])}\n${body}\n${END}` + had.slice(j + END.length);
      return { text: next, what: next === had ? 'same' : 'updated' };
    }
  }
  if (had === null) return { text: `${M.start(0)}\n${body}\n${END}\n`, what: 'created' };
  if (had === '') return { text: `${M.start(0, true)}\n${body}\n${END}\n`, what: 'added' }; // an empty file that was there: --remove must not delete it
  const sep = had.endsWith('\n\n') ? 0 : had.endsWith('\n') ? 1 : 2;
  return { text: had + '\n'.repeat(sep) + `${M.start(sep)}\n${body}\n${END}\n`, what: 'added' };
}
// Returns { text } with the block gone (null: nothing to remove), and text '' when only the block was there.
function withoutBlock(had, M) {
  const m = M.startRe.exec(had);
  const j = m ? had.indexOf(M.end, m.index) : -1;
  if (!m || j < m.index) return null;
  let before = had.slice(0, m.index);
  let after = had.slice(j + M.end.length);
  if (m[1] === undefined) { // written by GridTerm 1.2 (no recorded separator): tidy the gap it left
    const t = (before + after).replace(/\n{3,}/g, '\n\n').trim();
    return { text: t ? t + '\n' : '' };
  }
  const sep = Number(m[1]);
  before = before.slice(0, before.length - sep);
  if (after.startsWith('\n')) after = after.slice(1); // the newline written after the end line
  return { text: before + after, existed: !!m[2] };
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------------------------------------------------------
// The scaffold. Short on purpose: an agent reads it in full.
const SCAFFOLD_README = (project) => `# .runcom: how agents work together on ${project}

Written by \`runcom init --structure\`. Edit it: it is yours. Everything here is plain text.

## Working agreement

${agreementLines(true).join('\n')}

## Where things go

| Path | What | Who writes it |
| --- | --- | --- |
| \`board.md\` | one line per task: owner pane, folder, status | the driver (a worker may set its own status) |
| \`briefs/<task>.md\` | the brief sent to a worker, as sent | the driver |
| \`reports/<task>.md\` | what came back: the worker's full write-up (the message is one line) | the worker, in its own folder first, copied here by the driver |

## Rules that came from running a real project this way

1. One editor per folder, or per copy. Never two agents in the same files; use a subfolder or a git worktree and branch each.
2. Make a backup or a branch before anyone writes code. The first round of a new job can be read-only.
3. Every brief is complete: a worker cannot see your chat. Name the files, the one folder it writes to, what is off limits, and the report line.
4. The author is not the reviewer.
5. Merge by a written list of what changed, then run a scripted check on the merged result.
6. Test instances must not disturb the person: run them hidden, with temporary data folders.
7. Mark claims as checked, estimated or assumed, and re-check any number before it is used.
8. Put workers on a cheaper model than the driver, and have a fallback for when one hits its limit.
`;
const SCAFFOLD_BOARD = `# Board

The driver keeps this current. One line per task; a worker may update its own status. Status: todo, running, review, done, blocked.

| id | task | owner pane | folder (the one place it writes) | depends on | status | brief | report |
| --- | --- | --- | --- | --- | --- | --- | --- |
`;
const SCAFFOLD = (project) => [
  ['.runcom/README.md', SCAFFOLD_README(project)],
  ['.runcom/board.md', SCAFFOLD_BOARD],
  ['.runcom/briefs/.gitkeep', ''],
  ['.runcom/reports/.gitkeep', ''],
];
const MANIFEST = '.runcom/.init-manifest.json';

// ---------------------------------------------------------------------------------------------------------------
// Setting a folder up: one plan, used by the card's preview, its click and `runcom init`, so they cannot differ.
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const isHome = (root) => { const r = real(root); return r === real(os.homedir()) || r === path.parse(r).root; };
// null only when there is no such file: one that cannot be read must never look absent (it would be overwritten).
function readText(file) {
  let raw;
  try { raw = fs.readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) throw new Error(`${path.basename(file)} is not UTF-8 text`);
  return text;
}
// Where a name really is. A link is followed only inside the folder (CLAUDE.md -> AGENTS.md is common).
function target(root, name) {
  const file = path.join(root, name);
  let st;
  try { st = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return { file }; return { skip: `${name} cannot be read` }; }
  if (st.isFile()) return { file: real(file) };
  if (!st.isSymbolicLink()) return { skip: `${name} is not a file, so it is left alone` };
  try {
    const to = fs.realpathSync(file);
    if (to.startsWith(real(root) + path.sep) && fs.statSync(to).isFile()) return { file: to };
  } catch { /* dangling */ }
  return { skip: `${name} is a link to somewhere outside this folder (or to nothing), so it is left alone` };
}
const blockOf = (text) => {
  const m = text === null ? null : HTML.startRe.exec(text);
  const j = m ? text.indexOf(HTML.end, m.index) : -1;
  return j > 0 ? text.slice(m.index, j + HTML.end.length) : '';
};
// The Runcom section itself: a block that holds only the notes line (features/memory's offer) is not one.
const hasSection = (text) => /^## (Runcom|GridTerm)\b/m.test(blockOf(text));

// -> [{ name, file, action: 'create'|'append'|'update'|'keep'|'skip', had, next, note }], and .line: agents are told to
// read RUNCOM.md. They are only when it is new or still the empty template: notes that came with the folder are someone
// else's text until the person has looked (features/memory asks).
function plan(root, { names = ['AGENTS.md', 'CLAUDE.md'], structure = fs.existsSync(path.join(root, BOARD_HOME)), trusted = false } = {}) {
  const out = [];
  let line = false;
  let notes = null;
  if (!isHome(root)) {
    const file = path.join(root, NOTES_FILE);
    notes = { name: NOTES_FILE, file, action: 'skip', had: null, next: null, note: `${NOTES_FILE} is a link or cannot be read, so it is left alone` };
    try {
      let st = null;
      try { st = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (!st) { line = true; Object.assign(notes, { action: 'create', next: NOTES_TEMPLATE, note: '' }); }
      else if (st.isFile()) {
        const had = readText(file);
        line = trusted || had.replace(/\r/g, '') === NOTES_TEMPLATE;
        Object.assign(notes, { action: 'keep', had, note: line ? '' : `your ${NOTES_FILE} is left as it is; agents are not told to read it until you have looked at it and accepted it in Notes` });
      }
    } catch { /* stays a skip */ }
  }
  const seen = new Map();
  for (const name of names) {
    const t = target(root, name);
    if (t.skip) { out.push({ name, action: 'skip', note: t.skip }); continue; }
    if (seen.has(t.file)) { out.push({ name, action: 'skip', note: `${name} is the same file as ${seen.get(t.file)}` }); continue; }
    seen.set(t.file, name);
    let had;
    try { had = readText(t.file); } catch (e) { out.push({ name, action: 'skip', note: `${name} was left alone: ${e.message}` }); continue; }
    const r = withBlock(had, projectNote(structure, line || blockOf(had).includes(LINE)).trim(), HTML);
    const action = { created: 'create', added: 'append', updated: 'update', same: 'keep' }[r.what];
    out.push({ name, file: t.file, action, had, next: r.text, note: '' });
  }
  if (notes) out.push(notes);
  out.line = line;
  return out;
}
const changes = (entries) => entries.filter((e) => e.action === 'create' || e.action === 'append' || e.action === 'update');
// Everything is checked before the first write, so a folder is never left half set up.
function checkWritable(root, entries) {
  for (const e of changes(entries)) {
    try { fs.accessSync(e.action === 'create' ? root : e.file, fs.constants.W_OK); }
    catch { throw new Error(e.action === 'create' ? 'Runcom can\'t write in this folder, so nothing was changed.' : `${e.name} cannot be written (it is read-only), so nothing was changed.`); }
  }
}
function write(root, entries) {
  checkWritable(root, entries);
  const done = [];
  try {
    for (const e of changes(entries)) {
      fs.writeFileSync(e.file, e.next, e.action === 'create' ? { flag: 'wx' } : {});
      done.push(e);
    }
  } catch (err) {
    for (const e of done) { try { if (e.had === null) fs.unlinkSync(e.file); else fs.writeFileSync(e.file, e.had); } catch { /* reported below */ } }
    throw new Error(`Could not set up this folder: ${err.message}`);
  }
}

// Has the person looked at this folder's notes and accepted them? (features/memory records it in Runcom's own folder.)
function trustedIn(userData, root) {
  try { return !!JSON.parse(fs.readFileSync(path.join(userData, 'features', 'memory.json'), 'utf8')).data.trusted[real(root)]; } catch { return false; }
}

// -> { setUp, offerable, writable, reason }
function status(root) {
  const no = { setUp: false, offerable: false, writable: false, reason: '' };
  try {
    if (!root || !path.isAbsolute(root) || !fs.statSync(root).isDirectory()) return no;
  } catch { return no; }
  const setUp = ['AGENTS.md', 'CLAUDE.md'].some((n) => { try { const t = target(root, n); return !t.skip && hasSection(readText(t.file)); } catch { return false; } });
  if (setUp) return { setUp, offerable: false, writable: true, reason: '' };
  if (isHome(root)) return { ...no, reason: 'Open a project folder to set it up: this is your home folder.' };
  try {
    const entries = plan(root);
    checkWritable(root, entries);
    if (!entries.some((e) => e.name !== NOTES_FILE && e.action !== 'skip')) return { ...no, offerable: true, reason: entries.map((e) => e.note).filter(Boolean).join('. ') };
    return { setUp, offerable: true, writable: true, reason: '' };
  } catch (e) { return { ...no, offerable: true, reason: e.message }; }
}
// What the click would do, with the exact text it would add. Writes nothing.
function preview(root, opts) {
  const entries = plan(root, opts);
  return entries.map((e) => ({ unread: e.name === NOTES_FILE && e.action === 'keep' && !entries.line, name: e.name, action: e.action, note: e.note, text: e.action === 'create' ? e.next : e.action === 'append' ? e.next.slice(e.had.length) : e.action === 'update' ? blockOf(e.next) : '' }));
}
// What `runcom init` does, minimal form. -> { ok, error?, messages, line, record }; record is what undo() needs.
function setUp(root, opts) {
  try {
    const s = status(root);
    if (s.setUp) return { ok: true, already: true, messages: [], line: false, record: { files: [] } };
    if (!s.writable) return { ok: false, error: s.reason || 'This folder cannot be set up.' };
    const entries = plan(root, opts);
    write(root, entries);
    return { ok: true, line: entries.line, messages: entries.map((e) => e.note).filter(Boolean), record: { files: changes(entries).map((e) => ({ name: e.name, had: e.had, wrote: e.next })) } };
  } catch (e) { return { ok: false, error: e.message }; }
}
// Takes out exactly what setUp added. Anything edited since is kept, and said.
function undo(root, record) {
  const messages = [];
  let ok = true;
  let kept = false; // something written since is still there
  for (const f of (record && record.files) || []) {
    try {
      const t = target(root, f.name);
      if (t.skip) { ok = false; messages.push(t.skip); continue; }
      const cur = readText(t.file);
      if (cur === null) { kept = true; continue; } // the person removed it
      if (cur === f.wrote) { if (f.had === null) fs.unlinkSync(t.file); else fs.writeFileSync(t.file, f.had); continue; }
      const added = blockOf(f.wrote);
      if (f.name === NOTES_FILE || !added || !cur.includes(added)) { ok = false; messages.push(`${f.name} was kept, because it has been edited since`); continue; }
      kept = true;
      const before = blockOf(f.had);
      if (before) { fs.writeFileSync(t.file, cur.replace(added, () => before)); continue; }
      const r = withoutBlock(cur, HTML);
      if (r.text === '' && f.had === null) fs.unlinkSync(t.file); else fs.writeFileSync(t.file, r.text);
    } catch (e) { ok = false; messages.push(`${f.name} was not changed: ${e.message}`); }
  }
  return { ok, kept: kept || !ok, messages };
}

// ---------------------------------------------------------------------------------------------------------------
// run(): the whole of `runcom init` for a folder. io.say(text), io.ask(question) -> Promise<boolean> (only when a
// person can be asked; absent: the answer is no). Returns nothing; throws on a real error.
async function run({ cwd, flags, io }) {
  const say = io.say;
  const abs = (rel) => path.join(cwd, rel);
  const read = (rel) => { try { return fs.readFileSync(abs(rel), 'utf8'); } catch { return null; } };
  // GEMINI.md: only with --gemini (Gemini CLI reads it; the others read AGENTS.md or CLAUDE.md). --remove always looks.
  const names = ['AGENTS.md', 'CLAUDE.md', ...(flags.gemini || flags.remove ? ['GEMINI.md'] : [])];

  if (flags.remove) {
    for (const name of names) {
      const had = read(name);
      if (had === null) { if (name !== 'GEMINI.md') say(`${name}: no Runcom section`); continue; }
      const r = withoutBlock(had, HTML);
      if (!r) { if (name !== 'GEMINI.md') say(`${name}: no Runcom section`); continue; }
      if (r.text === '' && !r.existed) { fs.unlinkSync(abs(name)); say(`${name}: Runcom section removed (the file was only that, so it was deleted)`); } else { fs.writeFileSync(abs(name), r.text); say(`${name}: Runcom section removed`); }
    }
    const notes = read(NOTES_FILE);
    if (notes !== null) {
      if (notes.replace(/\r/g, '') === NOTES_TEMPLATE && fs.lstatSync(abs(NOTES_FILE)).isFile()) { fs.unlinkSync(abs(NOTES_FILE)); say(`${NOTES_FILE}: removed (nothing had been written in it)`); }
      else say(`${NOTES_FILE}: kept, because it holds notes`);
    }
    const gi = read('.gitignore');
    const g = gi === null ? null : withoutBlock(gi, HASH);
    if (g) { if (g.text === '' && !g.existed) fs.unlinkSync(abs('.gitignore')); else fs.writeFileSync(abs('.gitignore'), g.text); say('.gitignore: Runcom lines removed'); }
    for (const dir of [DIR, ...(LEGACY_DIR !== DIR ? [LEGACY_DIR] : [])]) {
      const manifest = `${dir}/.init-manifest.json`;
      const mf = read(manifest);
      if (mf === null) continue;
      let man = null;
      try { man = JSON.parse(mf); } catch { /* damaged: leave everything */ }
      if (!man || typeof man.files !== 'object') say(`${dir}: ${manifest} is unreadable, so nothing there was removed`);
      else {
        const kept = [];
        for (const [rel, h] of Object.entries(man.files)) {
          if (!rel.startsWith(`${dir}/`) || rel.includes('..')) continue; // only ever inside the folder
          const cur = read(rel);
          if (cur === null) continue;
          if (sha(cur) === h) fs.unlinkSync(abs(rel)); else kept.push(rel);
        }
        for (const d of [...(man.dirs || [])].reverse()) { if (d.startsWith(dir) && !d.includes('..')) { try { fs.rmdirSync(abs(d)); } catch { /* not empty: someone else's files */ } } }
        fs.unlinkSync(abs(manifest));
        try { fs.rmdirSync(abs(dir)); } catch { /* still has files */ }
        say(kept.length ? `${dir}: removed what init wrote; kept ${kept.join(', ')} because you changed ${kept.length === 1 ? 'it' : 'them'}` : `${dir}: removed`);
      }
    }
    return;
  }

  // A project that has the folder an older version made: move it to the current name (the folder and what is in it stay exactly
  // as they are; only the paths inside init's own manifest and its .gitignore block follow). Never merges into an existing DIR.
  if (LEGACY_DIR !== DIR && fs.existsSync(abs(LEGACY_DIR))) {
    if (fs.existsSync(abs(DIR))) say(`${LEGACY_DIR}/ was left where it is: ${DIR}/ already exists here, and init never merges two folders`);
    else {
      fs.renameSync(abs(LEGACY_DIR), abs(DIR));
      const mpath = `${DIR}/.init-manifest.json`;
      try {
        const old = JSON.parse(read(mpath) || '');
        if (old && typeof old.files === 'object') {
          const fix = (r) => (r === LEGACY_DIR || r.startsWith(`${LEGACY_DIR}/`) ? DIR + r.slice(LEGACY_DIR.length) : r);
          const files = {}; for (const [k, v] of Object.entries(old.files)) files[fix(k)] = v;
          fs.writeFileSync(abs(mpath), JSON.stringify({ ...old, files, dirs: (old.dirs || []).map(fix) }, null, 2) + '\n');
        }
      } catch { /* no manifest, or unreadable: the files were moved as they were */ }
      const gi = read('.gitignore');
      if (gi !== null && HASH.startRe.test(gi)) { const g = withBlock(gi, `${DIR}/`, HASH); if (g.what === 'updated') fs.writeFileSync(abs('.gitignore'), g.text); }
      say(`${LEGACY_DIR}/ moved to ${DIR}/ (what is in it is unchanged)`);
    }
  }
  const structure = !!flags.structure || fs.existsSync(abs(BOARD_HOME));
  const entries = plan(cwd, { names, structure, trusted: !!io.trusted });
  write(cwd, entries);
  for (const e of entries) {
    if (e.action === 'skip' || (e.name === NOTES_FILE && e.note)) say(e.note);
    else say(`${e.name}: ${e.action === 'create' ? 'created' : e.action === 'update' ? 'Runcom section updated' : e.action === 'append' ? 'Runcom section added' : e.name === NOTES_FILE ? 'already here' : 'already up to date'}`);
  }
  if (entries.line) say(`Set up. Agents started here now read ${NOTES_FILE}`);

  if (flags.structure) {
    const project = path.basename(cwd);
    let man = { version: 1, files: {}, dirs: [] };
    try { const old = JSON.parse(read(MANIFEST) || ''); if (old && typeof old.files === 'object') man = { version: 1, files: old.files, dirs: old.dirs || [] }; } catch { /* first time */ }
    for (const d of ['.runcom', '.runcom/briefs', '.runcom/reports']) {
      if (!fs.existsSync(abs(d))) { fs.mkdirSync(abs(d)); if (!man.dirs.includes(d)) man.dirs.push(d); }
    }
    const made = [];
    const present = [];
    for (const [rel, text] of SCAFFOLD(project)) {
      if (fs.existsSync(abs(rel))) { present.push(rel); continue; } // never overwritten
      fs.writeFileSync(abs(rel), text, { flag: 'wx' });
      man.files[rel] = sha(text);
      made.push(rel);
    }
    fs.writeFileSync(abs(MANIFEST), JSON.stringify(man, null, 2) + '\n');
    say(made.length ? `.runcom/: created ${made.filter((f) => !f.endsWith('.gitkeep')).map((f) => f.replace('.runcom/', '')).join(', ')}, briefs/, reports/` : '.runcom/: already there');
    if (present.length) say(`.runcom/: left as they were (not overwritten): ${present.filter((f) => !f.endsWith('.gitkeep')).join(', ') || 'only the empty placeholder files'}`);
    // .gitignore only if the person says so: --gitignore, or "yes" to the question when one can be asked
    let want = flags.gitignore === true;
    if (!want && flags['no-gitignore'] !== true && io.ask && !/(^|\n)\.runcom\/?(\n|$)/.test(read('.gitignore') || '')) want = await io.ask('Add .runcom/ to .gitignore? (it holds the board, briefs and reports; most teams keep them in git) [y/N] ');
    if (want) {
      const had = read('.gitignore');
      const r = withBlock(had, '.runcom/', HASH);
      if (r.what === 'same') say('.gitignore: already lists .runcom/');
      else { fs.writeFileSync(abs('.gitignore'), r.text); say(`.gitignore: .runcom/ added (${r.what === 'created' ? 'new file' : 'at the end'})`); }
    } else say('.gitignore: not changed (add --gitignore to ignore .runcom/)');
  }

  say(`\nAgents started in ${io.home(cwd)} will now know the working agreement and about runcom.\nTo brief one that is already running: runcom init <pane>${structure ? '' : '\nTo also create a small .runcom/ folder (board, briefs, reports): runcom init --structure'}`);
}

module.exports = { trustedIn, LINE, NOTES_FILE, NOTES_TEMPLATE, status, preview, setUp, undo, DIR, LEGACY_DIR, run, AGREEMENT, REPORT_LINE, projectNote, briefSection, DRIVER_PROMPT, withBlock, withoutBlock, HTML, HASH, SCAFFOLD };
