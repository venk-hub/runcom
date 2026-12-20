// SPDX-License-Identifier: Apache-2.0
// What `runcom init` writes, and how `runcom init --remove` takes exactly that out again.
// Plain Node, no Runcom connection: bin/gridterm.js calls run(); scripts/test-init.js tests it in temporary folders.
//
// Three kinds of thing are written, all small, none ever overwriting anything of the person's:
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
  ['Running state', 'Write the state down so a restarted driver can pick up: `runcom journal` says where every pane and agent was; the board file says what is open, who owns it and what is done.'],
];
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
function projectNote(structure) {
  return [
    '## Runcom: how agents work together here',
    '',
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
  const body = projectNote(structure).trim();
  for (const name of names) {
    const had = read(name);
    const r = withBlock(had, body, HTML);
    if (r.what === 'same') { say(`${name}: already up to date`); continue; }
    fs.writeFileSync(abs(name), r.text);
    say(`${name}: ${r.what === 'created' ? 'created' : r.what === 'updated' ? 'Runcom section updated' : 'Runcom section added'}`);
  }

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

module.exports = { DIR, LEGACY_DIR, run, AGREEMENT, REPORT_LINE, projectNote, briefSection, DRIVER_PROMPT, withBlock, withoutBlock, HTML, HASH, SCAFFOLD };
