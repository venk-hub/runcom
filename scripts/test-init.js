// Tests for `runcom init` (bin/init.js), plain Node, in temporary folders: what it writes, that it never overwrites
// anything, and that --remove takes out exactly what init added. Run: node scripts/test-init.js
'use strict';
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const INIT = require('../bin/init');
const CLI = path.join(__dirname, '..', 'bin', 'gridterm.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-init-'));
let failed = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : `  ${detail}`}`); if (!cond) failed++; };
let n = 0;
const fresh = () => { const d = path.join(tmp, `p${++n}`); fs.mkdirSync(d); return d; };
const w = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
const r = (d, f) => { try { return fs.readFileSync(path.join(d, f), 'utf8'); } catch { return null; } };
const tree = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [path.relative(base, path.join(d, e.name)) + '/', ...tree(path.join(d, e.name), base)] : [path.relative(base, path.join(d, e.name))])).sort();
async function init(d, flags = {}, ask) { const out = []; await INIT.run({ cwd: d, flags, io: { say: (t) => out.push(t), ask, home: (p) => p } }); return out.join('\n'); }

(async () => {
  // ---- the note ----
  let d = fresh();
  let out = await init(d);
  const note = r(d, 'AGENTS.md');
  check('a plain init creates AGENTS.md and CLAUDE.md with the same block, RUNCOM.md, and nothing else', note !== null && note === r(d, 'CLAUDE.md') && tree(d).join() === 'AGENTS.md,CLAUDE.md,RUNCOM.md', tree(d).join());
  check('the note is short enough to read whole (under 30 lines, under 3000 characters)', note.split('\n').length < 30 && note.length < 3000, `${note.split('\n').length} lines, ${note.length} chars`);
  const must = [
    ['the driver stays in its own pane', /stays in its own pane/], ['workers opened in its OWN project', /in its OWN project/], ['in a tab named for the job', /tab named for the job/],
    ['one job and one folder', /one job and one folder/], ['a subfolder or its own worktree and branch', /subfolder, or its own git worktree and branch/], ['never touch each other\'s folders or the driver\'s pane', /never write in each other's folders and never touch the driver's pane/],
    ['the report line, with its three values', /runcom msg \{driver\} --from \{pane\} --token \{token\}/], ['by message, not screens', /by message \(`runcom inbox`\), not by reading screens/],
    ['workers are started with runcom start', /runcom start <pane> <codex\|claude> --task <file>/], ['the report line is added by start if the task lacks it', /`runcom start` adds it/],
    ['who reviews: a worker that did not write it', /worker that did not write the code reviews it/], ['the journal', /runcom journal/], ['a plain board file', /plain board file/],
  ];
  for (const [what, re] of must) check(`the note says: ${what}`, re.test(note), what);
  check('the note carries no token or pane number of any run (only the {placeholders})', !/--token [0-9a-f]{16,}/.test(note) && !/--from \d/.test(note), note);
  out = await init(d);
  check('running init again changes nothing ("already up to date")', /AGENTS.md: already up to date/.test(out) && r(d, 'AGENTS.md') === note);
  out = await init(d, { remove: true });
  check('--remove after a fresh init leaves an empty folder (the files held only the note, so they are deleted)', tree(d).length === 0, tree(d).join());

  // ---- exactness of --remove, for different existing files ----
  const cases = {
    'no trailing newline': 'Use tabs.\nRun npm test',
    'one trailing newline': '# Rules\n\nBe kind.\n',
    'blank lines at the end': 'Rules\n\n\n',
    'CRLF': 'a\r\nb\r\n',
    'a file that is only a newline': '\n',
  };
  for (const [name, text] of Object.entries(cases)) {
    d = fresh(); w(d, 'AGENTS.md', text); w(d, 'CLAUDE.md', text + 'more\n');
    await init(d);
    const mid = r(d, 'AGENTS.md');
    check(`existing AGENTS.md (${name}): its text is kept in front of the note`, mid.startsWith(text) && /gridterm:start/.test(mid), JSON.stringify(mid.slice(0, 80)));
    await init(d, { remove: true });
    check(`existing AGENTS.md (${name}): --remove gives back the file byte for byte`, r(d, 'AGENTS.md') === text && r(d, 'CLAUDE.md') === text + 'more\n', JSON.stringify([r(d, 'AGENTS.md'), r(d, 'CLAUDE.md')]));
  }
  // ---- setting up from the app: preview, set up, undo (the card's three calls) ----
  const snap = (dir) => tree(dir).map((f) => `${f}=${f.endsWith('/') ? '' : r(dir, f)}`).join('\n');
  d = fresh(); w(d, 'CLAUDE.md', 'My rules.'); w(d, 'src/a.js', '1\n');
  const before = snap(d);
  const pv = INIT.preview(d);
  check('preview and status write nothing', INIT.status(d).offerable && !INIT.status(d).setUp && snap(d) === before);
  let res = INIT.setUp(d);
  check('set up: the three files, no board or briefs', res.ok && res.line && tree(d).join() === 'AGENTS.md,CLAUDE.md,RUNCOM.md,src/,src/a.js', JSON.stringify(res) + tree(d).join());
  check('the preview is exactly what was written', pv.every((p) => (p.action === 'create' ? r(d, p.name) === p.text : r(d, p.name) === 'My rules.' + p.text)), JSON.stringify(pv.map((p) => p.action)));
  check('the section tells agents to read RUNCOM.md, and about runcom remember', r(d, 'CLAUDE.md').includes(INIT.LINE) && /runcom remember/.test(r(d, 'AGENTS.md')) && INIT.status(d).setUp);
  check('setting up again changes nothing', INIT.setUp(d).already === true);
  let u = INIT.undo(d, res.record);
  check('undo gives the folder back byte for byte', u.ok && snap(d) === before, snap(d));
  res = INIT.setUp(d);
  fs.appendFileSync(path.join(d, 'CLAUDE.md'), 'Later.\n'); fs.appendFileSync(path.join(d, 'RUNCOM.md'), '- a note\n');
  u = INIT.undo(d, res.record);
  check('undo keeps what was written since, and says which file it kept', r(d, 'CLAUDE.md') === 'My rules.Later.\n' && /- a note/.test(r(d, 'RUNCOM.md')) && !u.ok && /RUNCOM.md/.test(u.messages.join()), JSON.stringify([r(d, 'CLAUDE.md'), u]));
  d = fresh(); w(d, 'RUNCOM.md', '- someone else\'s note\n');
  res = INIT.setUp(d);
  check('a RUNCOM.md with text in it is untouched and agents are not told to read it', res.ok && !res.line && r(d, 'RUNCOM.md') === '- someone else\'s note\n' && !r(d, 'CLAUDE.md').includes('RUNCOM.md') && /left as it is/.test(res.messages.join()), JSON.stringify(res.messages));
  w(d, 'CLAUDE.md', r(d, 'CLAUDE.md').replace('## Runcom', `${INIT.LINE}\n\n## Runcom`));
  await init(d);
  check('a refresh keeps the line once the person accepted it', r(d, 'CLAUDE.md').includes(INIT.LINE));
  d = fresh(); w(d, 'RUNCOM.md', '- mine\n');
  res = INIT.setUp(d, { trusted: true });
  check('notes the person has accepted: agents are told to read them', res.line && r(d, 'AGENTS.md').includes(INIT.LINE) && r(d, 'RUNCOM.md') === '- mine\n');
  const ud = fresh(); w(ud, 'features/memory.json', JSON.stringify({ v: 1, data: { trusted: { [fs.realpathSync(d)]: true } } }));
  check('trust is read from Runcom\'s own folder, never the project', INIT.trustedIn(ud, d) && !INIT.trustedIn(d, d));
  d = fresh(); w(d, 'CLAUDE.md', `<!-- gridterm:start sep=0 -->\n${INIT.LINE}\n<!-- gridterm:end -->\n`);
  const lineOnly = snap(d);
  check('a block with only the notes line is not "set up"', !INIT.status(d).setUp);
  res = INIT.setUp(d); INIT.undo(d, res.record);
  check('undo puts that block back', snap(d) === lineOnly, snap(d));
  d = fresh(); w(d, 'AGENTS.md', 'A\n'); fs.symlinkSync('AGENTS.md', path.join(d, 'CLAUDE.md'));
  res = INIT.setUp(d);
  check('CLAUDE.md linked to AGENTS.md gets one section', res.ok && r(d, 'CLAUDE.md').split('## Runcom').length === 2);
  INIT.undo(d, res.record);
  check('... and undo restores it, link kept', r(d, 'AGENTS.md') === 'A\n' && fs.lstatSync(path.join(d, 'CLAUDE.md')).isSymbolicLink());
  const outside = fresh(); w(outside, 'mine.md', 'private\n');
  d = fresh(); fs.symlinkSync(path.join(outside, 'mine.md'), path.join(d, 'CLAUDE.md'));
  INIT.setUp(d);
  check('a link out of the folder is not written through', r(outside, 'mine.md') === 'private\n');
  d = fresh(); w(d, 'CLAUDE.md', 'x\n'); fs.chmodSync(path.join(d, 'CLAUDE.md'), 0o444);
  res = INIT.setUp(d);
  check('a read-only file: said plainly, nothing written', !res.ok && /read-only/.test(res.error) && tree(d).join() === 'CLAUDE.md', JSON.stringify(res));
  d = fresh(); fs.chmodSync(d, 0o555);
  res = INIT.setUp(d);
  check('a folder that is not writable: said plainly', !res.ok && /can't write in this folder/.test(res.error) && !INIT.status(d).writable, JSON.stringify(res));
  fs.chmodSync(d, 0o755);
  check('the home folder is never offered', !INIT.status(os.homedir()).offerable);
  const NOTES = fs.existsSync(path.join(__dirname, '..', 'features', 'memory', 'notes.js')) ? require('../features/memory/notes') : {};
  if (NOTES.FILE === INIT.NOTES_FILE) check('the notes header is features/memory\'s', INIT.NOTES_TEMPLATE.startsWith(NOTES.HEADER.join('\n') + '\n'));
  if (NOTES.LINE) check('the line agents are given is features/memory\'s', INIT.LINE === NOTES.LINE);
  check('runcom help says the app offers this by itself', /app offers it by\s+itself/.test(execFileSync(process.execPath, [CLI, 'help'], { encoding: 'utf8' })));

  d = fresh(); w(d, 'AGENTS.md', 'Mine.\n');
  await init(d);
  fs.appendFileSync(path.join(d, 'AGENTS.md'), 'Added by hand later.\n');
  await init(d, { remove: true });
  check('text the person added after the block survives --remove', r(d, 'AGENTS.md') === 'Mine.\nAdded by hand later.\n', JSON.stringify(r(d, 'AGENTS.md')));
  // the note is refreshed in place, nothing else moves
  d = fresh(); w(d, 'AGENTS.md', 'Top.\n');
  await init(d);
  w(d, 'AGENTS.md', r(d, 'AGENTS.md').replace('Top.', 'Top changed.') + 'Tail.\n');
  await init(d, { structure: true });
  check('re-running with --structure refreshes the block in place and keeps text before and after it', /^Top changed\./.test(r(d, 'AGENTS.md')) && /Tail\.\n$/.test(r(d, 'AGENTS.md')) && /\.runcom\/board\.md/.test(r(d, 'AGENTS.md')) && (r(d, 'AGENTS.md').match(/gridterm:start/g) || []).length === 1, r(d, 'AGENTS.md'));
  // a block written by GridTerm 1.2 (four old lines, no recorded separator)
  d = fresh(); w(d, 'CLAUDE.md', 'Hello.\n\n<!-- gridterm:start -->\n## Runcom\n\nold text\n<!-- gridterm:end -->\n');
  await init(d);
  check('a GridTerm 1.2 block is replaced by the new note, once', (r(d, 'CLAUDE.md').match(/gridterm:start/g) || []).length === 1 && /working agreement/.test(r(d, 'CLAUDE.md')) && !/old text/.test(r(d, 'CLAUDE.md')) && /^Hello\./.test(r(d, 'CLAUDE.md')));
  await init(d, { remove: true });
  check('... and --remove takes it out, leaving the person\'s text', r(d, 'CLAUDE.md') === 'Hello.\n', JSON.stringify(r(d, 'CLAUDE.md')));

  // an existing EMPTY file is not ours to delete
  d = fresh(); w(d, 'AGENTS.md', ''); w(d, '.gitignore', '');
  await init(d, { structure: true, gitignore: true });
  await init(d, { remove: true });
  check('an existing empty AGENTS.md and .gitignore are still there, empty, after --remove', r(d, 'AGENTS.md') === '' && r(d, '.gitignore') === '' && r(d, 'CLAUDE.md') === null, JSON.stringify([r(d, 'AGENTS.md'), r(d, '.gitignore'), r(d, 'CLAUDE.md')]));

  // ---- Gemini ----
  d = fresh();
  await init(d);
  check('without --gemini there is no GEMINI.md', r(d, 'GEMINI.md') === null);
  d = fresh(); w(d, 'GEMINI.md', 'Gemini rules.\n');
  await init(d, { gemini: true });
  check('--gemini adds the same block to GEMINI.md, after what is there', /^Gemini rules\.\n/.test(r(d, 'GEMINI.md')) && /working agreement/.test(r(d, 'GEMINI.md')) && r(d, 'GEMINI.md').includes(r(d, 'AGENTS.md').split('\n').slice(1, -2).join('\n')));
  await init(d, { remove: true });
  check('--remove takes it out of GEMINI.md too (even without --gemini)', r(d, 'GEMINI.md') === 'Gemini rules.\n' && r(d, 'AGENTS.md') === null);

  // ---- the scaffold ----
  d = fresh(); w(d, 'AGENTS.md', 'Existing.\n');
  out = await init(d, { structure: true });
  check('--structure in a repo that already has AGENTS.md: creates .runcom/ with README.md, board.md, briefs/, reports/', ['.runcom/', '.runcom/README.md', '.runcom/board.md', '.runcom/briefs/', '.runcom/reports/'].every((f) => tree(d).includes(f)), tree(d).join());
  check('... the existing AGENTS.md was added to, not replaced', /^Existing\.\n/.test(r(d, 'AGENTS.md')));
  check('.runcom/README.md holds the agreement; board.md has the columns task, owner pane, folder, status', /stays in its own pane/.test(r(d, '.runcom/README.md')) && /\| id \| task \| owner pane \| folder .*\| status \|/.test(r(d, '.runcom/board.md')));
  check('the .gitignore is not touched without being told to', r(d, '.gitignore') === null && /\.gitignore: not changed/.test(out), out);
  const snapshot = tree(d).map((f) => (f.endsWith('/') ? f : `${f}:${r(d, f)}`)).join('|');
  await init(d, { structure: true });
  check('running --structure again changes no file', tree(d).map((f) => (f.endsWith('/') ? f : `${f}:${r(d, f)}`)).join('|') === snapshot);
  // never overwrite
  d = fresh(); w(d, '.runcom/board.md', 'MY BOARD\n'); w(d, '.runcom/README.md', 'MY README\n');
  out = await init(d, { structure: true });
  check('existing .runcom files are never overwritten', r(d, '.runcom/board.md') === 'MY BOARD\n' && r(d, '.runcom/README.md') === 'MY README\n' && /not overwritten/.test(out), out);
  await init(d, { remove: true });
  check('--remove after that leaves the person\'s own .runcom files and takes out what init added', r(d, '.runcom/board.md') === 'MY BOARD\n' && r(d, '.runcom/README.md') === 'MY README\n' && tree(d).join() === '.runcom/,.runcom/board.md,.runcom/README.md'.split(',').sort().join(), tree(d).join());
  // remove exact, edited file survives
  d = fresh();
  await init(d, { structure: true });
  fs.appendFileSync(path.join(d, '.runcom/board.md'), '| 1 | write the thing | 5 | src/x | - | running | | |\n');
  out = await init(d, { remove: true });
  check('--remove keeps a scaffold file the person has edited, and says so', r(d, '.runcom/board.md') !== null && /kept \.runcom\/board\.md/.test(out) && tree(d).join() === '.runcom/,.runcom/board.md', `${out} ${tree(d).join()}`);
  d = fresh();
  await init(d, { structure: true });
  await init(d, { remove: true });
  check('--remove on an untouched scaffold removes every file and folder init made', tree(d).length === 0, tree(d).join());

  // ---- .gitignore only if the person says so ----
  for (const [label, flags, ask, expect] of [['--gitignore', { structure: true, gitignore: true }, null, true], ['a "yes" to the question', { structure: true }, async () => true, true], ['a "no" to the question', { structure: true }, async () => false, false], ['no flag and nobody to ask', { structure: true }, null, false], ['--no-gitignore even when a person would say yes', { structure: true, 'no-gitignore': true }, async () => true, false]]) {
    d = fresh(); w(d, '.gitignore', 'node_modules\n.env');
    await init(d, flags, ask);
    const gi = r(d, '.gitignore');
    check(`.gitignore with ${label}: ${expect ? 'gets .runcom/' : 'is left alone'}`, expect ? /^node_modules\n\.env\n\n# gridterm:start sep=1\n\.runcom\/\n# gridterm:end\n$/.test(gi) || /\.runcom\//.test(gi) : gi === 'node_modules\n.env', JSON.stringify(gi));
    await init(d, { remove: true });
    check(`... and --remove gives .gitignore back exactly (${label})`, r(d, '.gitignore') === 'node_modules\n.env', JSON.stringify(r(d, '.gitignore')));
  }
  d = fresh();
  await init(d, { structure: true, gitignore: true });
  check('a new .gitignore made by init is deleted again by --remove', r(d, '.gitignore') !== null && (await init(d, { remove: true }), r(d, '.gitignore') === null && tree(d).length === 0), tree(d).join());
  d = fresh(); w(d, '.gitignore', '.runcom/\n');
  out = await init(d, { structure: true }, async () => { throw new Error('should not ask: it is already ignored'); });
  check('already ignored: nothing is asked and nothing is added', r(d, '.gitignore') === '.runcom/\n');

  // ---- a damaged manifest must not delete anything ----
  d = fresh();
  await init(d, { structure: true });
  w(d, '.runcom/.init-manifest.json', '{ not json');
  out = await init(d, { remove: true });
  check('an unreadable manifest: --remove deletes nothing in .runcom and says so', /unreadable/.test(out) && r(d, '.runcom/board.md') !== null);
  d = fresh();
  w(d, 'keep.txt', 'x');
  await init(d, { structure: true });
  w(d, '.runcom/.init-manifest.json', JSON.stringify({ version: 1, files: { '../keep.txt': 'abc', 'keep.txt': 'abc' }, dirs: ['..'] }));
  await init(d, { remove: true });
  check('a manifest naming files outside .runcom/ is ignored', r(d, 'keep.txt') === 'x');

  // ---- brief, and the line typed into a running agent ----
  const brief = execFileSync(process.execPath, [CLI, 'brief'], { env: { PATH: process.env.PATH, HOME: tmp }, encoding: 'utf8' });
  check('runcom brief has "How to organise a multi-agent job", with every point of the agreement', /How to organise a multi-agent job/.test(brief) && INIT.AGREEMENT.every(([, v]) => brief.includes(v)), '');
  check('the prompt for a running agent is one line (a newline would submit it), points at the brief section and names the agreement', !/\n/.test(INIT.DRIVER_PROMPT) && /runcom start/.test(INIT.DRIVER_PROMPT) && /How to organise a multi-agent job/.test(INIT.DRIVER_PROMPT) && /report line/.test(INIT.DRIVER_PROMPT) && /did not write the code review/.test(INIT.DRIVER_PROMPT));
  const help = execFileSync(process.execPath, [CLI, 'help'], { env: { PATH: process.env.PATH, HOME: tmp }, encoding: 'utf8' });
  check('help documents --structure, --gitignore, --gemini and --remove', ['--structure', '--gitignore', '--gemini', '--remove'].every((f) => help.includes(f)));
  // the real CLI end to end, in a folder
  d = fresh();
  const cliOut = execFileSync(process.execPath, [CLI, 'init', '--structure', '--gemini'], { cwd: d, env: { PATH: process.env.PATH, HOME: tmp }, encoding: 'utf8', input: '' });
  check('the CLI: init --structure --gemini (no terminal: no question) writes the note, GEMINI.md and the scaffold, and leaves .gitignore alone', ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.runcom/board.md'].every((f) => r(d, f) !== null) && r(d, '.gitignore') === null && /not changed/.test(cliOut), cliOut);
  execFileSync(process.execPath, [CLI, 'init', '--remove'], { cwd: d, env: { PATH: process.env.PATH, HOME: tmp }, encoding: 'utf8' });
  check('the CLI: init --remove leaves the folder empty', tree(d).length === 0, tree(d).join());

  // ---- a project that has the folder an older version made: only meaningful once the product's folder name differs (after a rename) ----
  if (INIT.DIR !== INIT.LEGACY_DIR) {
    const { DIR, LEGACY_DIR: OLD } = INIT;
    // Builds what an older version left: its folder (made by this init, then renamed back with its manifest and .gitignore block), one person's edit in it.
    const legacy = async (extra = {}) => {
      const p = fresh();
      for (const [f, t] of Object.entries(extra)) w(p, f, t);
      await init(p, { structure: true, gitignore: true });
      fs.renameSync(path.join(p, DIR), path.join(p, OLD));
      w(p, `${OLD}/.init-manifest.json`, r(p, `${OLD}/.init-manifest.json`) || r(p, `${DIR}/.init-manifest.json`) || '');
      return p;
    };
    const fixOld = (p) => { // paths in the manifest and the .gitignore block as the older version wrote them
      const m = path.join(p, OLD, '.init-manifest.json');
      if (fs.existsSync(m)) fs.writeFileSync(m, fs.readFileSync(m, 'utf8').split(`${DIR}/`).join(`${OLD}/`).split(`"${DIR}"`).join(`"${OLD}"`).split(`"${DIR}/`).join(`"${OLD}/`));
      const g = path.join(p, '.gitignore'); if (fs.existsSync(g)) fs.writeFileSync(g, fs.readFileSync(g, 'utf8').split(`${DIR}/`).join(`${OLD}/`));
    };
    const files = (p, dir) => Object.fromEntries(tree(path.join(p, dir)).filter((f) => !f.endsWith('/') && f !== '.init-manifest.json').map((f) => [f, r(p, `${dir}/${f}`)]));
    const ORIG_C = '# mine\n\nSome notes.\n', ORIG_G = 'node_modules\n';
    d = await legacy({ 'CLAUDE.md': ORIG_C, '.gitignore': ORIG_G });
    fixOld(d);
    fs.appendFileSync(path.join(d, OLD, 'board.md'), '| 1 | my task | 5 | src | - | running | | |\n');
    const before = files(d, OLD);
    out = await init(d, { structure: true });
    check(`${OLD}/ is moved to ${DIR}/, nothing is left behind, and what is in it is exactly as it was`, !fs.existsSync(path.join(d, OLD)) && JSON.stringify(files(d, DIR)) === JSON.stringify(before) && new RegExp(`${OLD.replace('.', '\\.')}/ moved to ${DIR.replace('.', '\\.')}/`).test(out), `${out} ${tree(d).join()}`);
    const man = JSON.parse(r(d, `${DIR}/.init-manifest.json`));
    check('the manifest follows the move (every path inside the new folder)', Object.keys(man.files).length > 0 && Object.keys(man.files).every((k) => k.startsWith(`${DIR}/`)) && man.dirs.every((k) => k.startsWith(DIR)), JSON.stringify(man));
    check('the .gitignore block now lists the new folder and not the old one', r(d, '.gitignore').includes(`${DIR}/`) && !r(d, '.gitignore').includes(`${OLD}/`) && r(d, '.gitignore').startsWith(ORIG_G), r(d, '.gitignore'));
    check('the note in CLAUDE.md names only the new folder and commands', !r(d, 'CLAUDE.md').includes(OLD) && !/gridterm/.test(r(d, 'CLAUDE.md').replace(/gridterm:(start|end)/g, '')), r(d, 'CLAUDE.md')); // rename:keep (this check looks for the OLD word)
    out = await init(d, { structure: true });
    check('running it again: nothing moves, nothing changes', /already up to date/.test(out) && !/moved/.test(out), out);
    out = await init(d, { remove: true });
    check('--remove after the move: the edited board is kept, everything else init wrote is gone, CLAUDE.md and .gitignore are exactly as before init', r(d, `${DIR}/board.md`) !== null && r(d, `${DIR}/board.md`).includes('my task') && tree(d).filter((f) => !f.startsWith(`${DIR}`)).sort().join() === '.gitignore,CLAUDE.md' && r(d, 'CLAUDE.md') === ORIG_C && r(d, '.gitignore') === ORIG_G, `${out} ${tree(d).join()}`);
    // a plain init (no --structure) in a project that has the old folder moves it too: the note must not name a folder that is not there
    d = await legacy(); fixOld(d);
    out = await init(d);
    check('a plain init also moves the old folder, so the note and the folder agree', fs.existsSync(path.join(d, DIR, 'board.md')) && !fs.existsSync(path.join(d, OLD)) && r(d, 'AGENTS.md').includes(`${DIR}/board.md`), `${out} ${tree(d).join()}`);
    // both exist: never merged
    d = await legacy(); fixOld(d); w(d, `${DIR}/mine.txt`, 'x');
    out = await init(d, { structure: true });
    check('when both folders exist, the old one is left alone and init says so', fs.existsSync(path.join(d, OLD, 'board.md')) && r(d, `${DIR}/mine.txt`) === 'x' && /left where it is/.test(out), out);
    // --remove on a project that was never moved still takes out what the older version wrote
    d = await legacy({ 'CLAUDE.md': ORIG_C }); fixOld(d);
    out = await init(d, { remove: true });
    check('--remove on a project that still has the old folder removes what the older version wrote', !fs.existsSync(path.join(d, OLD)) && r(d, 'CLAUDE.md') === ORIG_C && tree(d).join() === 'CLAUDE.md', `${out} ${tree(d).join()}`);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
