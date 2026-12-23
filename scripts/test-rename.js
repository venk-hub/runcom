#!/usr/bin/env node
// Tests the rename tool and the safe path it relies on: node scripts/test-rename.js [--keep] [--skip-package]
//
// It never renames this checkout. It copies it twice into temporary folders ("old": as it is; "new": renamed to a throwaway
// name, Zzyx / zzyx, by scripts/rename.js) and checks the new copy: every file parses, npm test, npm run test:contract, the
// hidden selftest, both command names in a hidden instance (in a pane, through the launchers, and with no $GRIDTERM_SOCK),
// a profile made by the OLD copy (session, saved tab, journal, a setting) read by the NEW one, `init` under the new name on a
// folder initialised under the old one, a package build and the bundle check, and a re-run after "merged" changes.
// At the end it proves this checkout is byte-for-byte what it was (a dry run against it included).
//
// Run it on the UNRENAMED tree: it needs the old names to rename. After the real rename it has done its job.
//
// Every app it starts is hidden (GRIDTERM_HIDDEN=1, a temporary HOME, GRIDTERM_APP_DATA, GRIDTERM_SHIM_DIR): no window, no
// Dock icon, nothing of the person's is read or written. It stops only the processes it started, by pid.
// The profile folder is under /tmp, not os.tmpdir(): a Unix socket path may not exceed 104 bytes, and
// "<home>/Library/Application Support/GridTerm/control-<pid>.sock" under os.tmpdir() does.
'use strict';
require('./temp-clean');
// RENAME_TEST_NAME=Runcom RENAME_TEST_CLI=runcom node scripts/test-rename.js  runs the same checks with the real names: this file
// is compiled again with the throwaway names (and the wordmark and upper-case forms that go with them) replaced, so no check needs a
// hand-edited copy. Without the variables the throwaway names are used.
if (process.env.RENAME_TEST_NAME && process.env.RENAME_TEST_CLI && !global.__renameTestRealNames) {
  global.__renameTestRealNames = true;
  const fs0 = require('fs'), Module = require('module');
  const [N, C] = [process.env.RENAME_TEST_NAME, process.env.RENAME_TEST_CLI];
  let at = -1; for (let i = 1; i < N.length; i++) if (/[A-Z]/.test(N[i])) at = i; if (at < 0) at = Math.ceil(N.length / 2);
  const wm = `${N.toLowerCase().slice(0, at)}<b>${N.toLowerCase().slice(at)}`;
  const src = fs0.readFileSync(__filename, 'utf8').replace(/zz<b>yx/g, () => wm).replace(/ZZYX/g, () => N.toUpperCase()).replace(/Zzyx/g, () => N).replace(/zzyx/g, () => C);
  const m = new Module(__filename, module); m.filename = __filename; m.paths = Module._nodeModulePaths(__dirname);
  m._compile(src, __filename);
  return;
}
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const SRC = path.join(__dirname, '..');
const KEEP = process.argv.includes('--keep');
const SKIP_PACKAGE = process.argv.includes('--skip-package');
const NAME = 'Zzyx', CLI = 'zzyx';
const HISTORY = `${NAME} was first published as GridTerm (versions 1.0 to 1.2). It is not affiliated with gridterm.com or its owner.`;
const electron = require('./hidden-electron');

const big = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gt-rename-')); // copies, build output
const short = fs.mkdtempSync('/tmp/gtr-'); // homes (short paths: see above)
const OLD = path.join(big, 'old'), NEW = path.join(big, 'new');
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? `   <- ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400)}` : ''}`); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 25000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(150); }
  throw new Error(`timed out: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}
const pids = new Set();
const cleanEnv = (extra = {}) => ({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', USER: process.env.USER || 'x', TMPDIR: os.tmpdir(), ...extra }); // never this process's GRIDTERM_* (it may run in a pane)

// ---------- a snapshot of this checkout, to prove it is not touched ----------
function trackedFiles(root) {
  const r = spawnSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout) return r.stdout.split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(root, f)) && !f.startsWith('node_modules'));
  const out = []; // not a git checkout: walk it
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (['node_modules', 'dist', '.git'].includes(e.name)) continue; if (e.isDirectory()) walk(p); else if (e.isFile()) out.push(path.relative(root, p)); } })(root);
  return out;
}
function snapshot(root) {
  const h = crypto.createHash('sha256');
  for (const f of trackedFiles(root).sort()) { const st = fs.statSync(path.join(root, f)); h.update(`${f}\0${st.mode & 0o777}\0`); h.update(fs.readFileSync(path.join(root, f))); }
  const g = (...a) => { const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' }); return r.status === 0 ? r.stdout : 'not-git'; };
  return { files: h.digest('hex'), head: g('rev-parse', 'HEAD').trim(), status: g('status', '--porcelain', '--', '.', ':!node_modules'), count: trackedFiles(root).length };
}
function copyTree(dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const f of trackedFiles(SRC)) {
    const to = path.join(dest, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(SRC, f), to);
    fs.chmodSync(to, fs.statSync(path.join(SRC, f)).mode & 0o777);
  }
  fs.symlinkSync(path.join(SRC, 'node_modules'), path.join(dest, 'node_modules'));
}
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { encoding: 'utf8', env: cleanEnv(), maxBuffer: 64 * 1024 * 1024, ...opt });

// ---------- the hidden app ----------
function launch(appDir, home, shim, extra = {}) {
  const port = 9300 + Math.floor(Math.random() * 600);
  const log = path.join(big, `app-${path.basename(appDir)}-${Date.now()}.log`);
  const proc = spawn(electron, [appDir, `--remote-debugging-port=${port}`], {
    env: cleanEnv({ HOME: home, SHELL: '/bin/zsh', GRIDTERM_HIDDEN: '1', GRIDTERM_APP_DATA: `${home}/Library/Application Support`, GRIDTERM_SHIM_DIR: shim, GRIDTERM_AUTO_CONFIRM: 'yes', GRIDTERM_JOURNAL_MS: '400', ...extra }),
    stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')],
  });
  pids.add(proc.pid);
  return { proc, port, log, home, data: `${home}/Library/Application Support` };
}
async function page(app, expr) {
  const list = await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json();
  const t = list.find((p) => p.type === 'page' && p.url.includes('index.html'));
  if (!t) throw new Error('no page yet');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  const m = await new Promise((r) => ws.addEventListener('message', (e) => { const d = JSON.parse(e.data); if (d.id === 1) r(d); }));
  ws.close();
  if (m.result.exceptionDetails) throw new Error(`page: ${m.result.exceptionDetails.exception ? m.result.exceptionDetails.exception.description : m.result.exceptionDetails.text}`);
  return m.result.result.value;
}
const ready = async (app, n = 1) => { await until('a pane', async () => (await page(app, 'allPanes().filter((p) => p.id && p.alive).length')) >= n, 40000); await sleep(1200); };
const firstPane = (app) => page(app, '(allPanes().find((p) => p.id && p.alive) || {}).id || 0');
const typeIn = (app, id, text) => page(app, `window.term.write(${id}, ${JSON.stringify(text)})`);
const sockOf = (app) => { const d = `${app.data}/GridTerm`; const f = fs.existsSync(d) ? fs.readdirSync(d).find((n) => /^control-\d+\.sock$/.test(n)) : null; return f ? `${d}/${f}` : ''; };
async function quit(app) { // a clean quit (SIGTERM is handled as one), and wait for it
  try { process.kill(app.proc.pid, 'SIGTERM'); } catch {}
  await until('the app to quit', () => { try { process.kill(app.proc.pid, 0); return false; } catch { return true; } }, 20000).catch(() => { try { process.kill(app.proc.pid, 'SIGKILL'); } catch {} });
  await sleep(500);
}
function cleanup() {
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  if (!KEEP) { fs.rmSync(big, { recursive: true, force: true }); fs.rmSync(short, { recursive: true, force: true }); }
  else console.log(`kept: ${big} and ${short}`);
}

(async () => {
  const before = snapshot(SRC);
  console.log(`checkout: HEAD ${before.head.slice(0, 7)}, ${before.count} files, ${before.status.trim() ? 'with uncommitted changes' : 'clean'}`);

  // ===== 1. the tool, dry, against the real checkout =====
  console.log('\n--- the rename tool: arguments and a dry run against this checkout');
  const tool = (args, opt) => run(process.execPath, [path.join(SRC, 'scripts', 'rename.js'), ...args], opt);
  check('no arguments: usage, exit 2', tool([]).status === 2);
  check('the old names are refused (exit 2)', tool(['GridTerm', 'zzyx']).status === 2 && tool(['Zzyx', 'gridterm']).status === 2);
  check('a name with a space is refused (exit 2)', tool(['Zz yx', 'zzyx']).status === 2);
  check('a command name with capitals is refused (exit 2)', tool(['Zzyx', 'Zzyx']).status === 2);
  const dry = tool([NAME, CLI, '--dry-run']);
  check('dry run on this checkout: exit 0, prints changes and the report, writes nothing', dry.status === 0 && /=== Report ===/.test(dry.stdout) && /Dry run: nothing was written/.test(dry.stdout), dry.stdout.slice(-300) + dry.stderr);
  check('dry run lists nothing unexpected', /Nothing unexpected still says the old name/.test(dry.stdout), (dry.stdout.match(/NEEDS A DECISION[\s\S]*/) || [''])[0]);
  check('dry run prints each change as a before/after pair', /^main\.js:\d+\n {2}- .*GridTerm.*\n {2}\+ .*Zzyx/m.test(dry.stdout));
  check('this checkout is untouched after the dry run', JSON.stringify(snapshot(SRC)) === JSON.stringify(before));

  // ===== 2. two copies =====
  copyTree(OLD); copyTree(NEW);
  console.log('\n--- apply the rename to the "new" copy');
  const applied = run(process.execPath, [path.join(NEW, 'scripts', 'rename.js'), NAME, CLI], { cwd: NEW });
  check('rename applied to the copy: exit 0, nothing unexpected', applied.status === 0 && /Nothing unexpected/.test(applied.stdout), applied.stdout.slice(-600) + applied.stderr);
  const pkg = JSON.parse(fs.readFileSync(`${NEW}/package.json`, 'utf8'));
  check('package.json: productName and name', pkg.productName === NAME && pkg.name === CLI, [pkg.productName, pkg.name]);
  check('package.json: the new command first, the old one kept (gridterm.cliNames)', JSON.stringify(pkg.gridterm.cliNames) === JSON.stringify([CLI, 'gridterm']) && JSON.stringify(pkg.gridterm.releaseArchs) === '["arm64"]', pkg.gridterm);
  check('bin/zzyx exists, is executable, and bin/gridterm stays', (fs.statSync(`${NEW}/bin/${CLI}`).mode & 0o111) !== 0 && (fs.statSync(`${NEW}/bin/gridterm`).mode & 0o111) !== 0);
  const text = (f) => fs.readFileSync(path.join(NEW, f), 'utf8');
  check('the plumbing kept its names: pinned data folder, env vars, mail drop, init markers, launcher marks, bundle id',
    /getPath\('appData'\), 'GridTerm'/.test(text('main.js')) && /GRIDTERM_SOCK/.test(text('main.js')) && /gridterm-mail-/.test(text('control.js')) && /gridterm:start/.test(text('bin/init.js'))
    && text('main.js').includes("'# GridTerm launcher (1.2 or later)'") && text('main.js').includes("'# installed by GridTerm'") && /com\.venkhub\.gridterm/.test(text('scripts/build.js')) && /'Application Support', 'GridTerm'/.test(text('bin/gridterm.js')));
  check('the face changed: title, menus, wordmark, status line, welcome card, demo folder',
    /title: app.isPackaged \? 'Zzyx'/.test(text('main.js')) && /Welcome to Zzyx/.test(text('main.js')) && /<span>zz<b>yx<\/b><\/span>/.test(text('index.html')) && />ZZYX</.test(text('index.html')) && /Welcome to Zzyx/.test(text('renderer.js')) && /'Zzyx Demo'/.test(text('main.js')));
  const oldWord = (f) => (text(f).replace(/GRIDTERM_[A-Z_]*/g, '').match(/gridterm/gi) || []).length; // the old word, outside the internal variable names
  check('the help, brief and init text teach only the new command (no "old name still works" notes, no old word)', /HELP = `zzyx: drive the other panes of this Zzyx window/.test(text('bin/gridterm.js')) && !/The old name|used to be called/.test(text('bin/gridterm.js') + text('bin/init.js')) && /## Zzyx: how agents work together here/.test(text('bin/init.js')) && /const DIR = '\.zzyx'/.test(text('bin/init.js')) && /LEGACY_DIR = '\.gridterm'/.test(text('bin/init.js')));
  check('CHANGELOG: released sections untouched, one new entry on top', text('CHANGELOG.md').includes('## [1.2.0] - 2026-12-20') && new RegExp(`^## \\[${pkg.version.replace(/\./g, '\\.')}\\] - unreleased`, 'm').test(text('CHANGELOG.md')) && !/^## \[Unreleased\]/m.test(text('CHANGELOG.md')) && (text('CHANGELOG.md').match(/<!-- rename-entry -->/g) || []).length === 1 && (text('CHANGELOG.md').match(/<!-- \/rename-entry -->/g) || []).length === 1
    && fs.readFileSync(`${OLD}/CHANGELOG.md`, 'utf8').split('## [1.2.0]')[1] === text('CHANGELOG.md').split('## [1.2.0]')[1]);
  check('the README: "Upgrading from GridTerm" is there; the old command is named on exactly one line (in it); released versions keep their names', /^### Upgrading from GridTerm$/m.test(text('README.md')) && !/^### Upgrading from 1\.1/m.test(text('README.md')) && text('README.md').split('\n').filter((l) => /`gridterm`/.test(l)).length === 1 && /^\*\*Projects and agents you already have\.\*\* The old command name `gridterm` still works, silently/m.test(text('README.md')) && /Drag \*\*GridTerm\*\* from Applications to the Trash/.test(text('README.md')) && /rewrites the note in AGENTS\.md and CLAUDE\.md/.test(text('README.md')) && (text('README.md').match(/This screenshot was taken before the rename/g) || []).length === 2 && text('README.md').includes(`was called GridTerm before version ${pkg.version}`) && !/Zzyx 1\.[012]/.test(text('README.md') + text('SECURITY.md') + text('renderer.js') + text('main.js')));
  const legalT = text('LEGAL.md'), privT = text('PRIVACY.md');
  check('LEGAL.md and PRIVACY.md: the NAME token is replaced everywhere; the name history and the licence text are untouched',
    !/\bNAME\b/.test(legalT + privT + text('README.md')) && /# Legal information for Zzyx/.test(legalT) && legalT.includes(HISTORY)
    && legalT.includes(fs.readFileSync(`${NEW}/LICENSE`, 'utf8').trim()) && text('README.md').includes(HISTORY) && /writes a launcher named `gridterm` there, which only runs `zzyx`/.test(privT) && /`~\/\.local\/bin\/zzyx`: a small launcher/.test(privT));
  check('the notice says the new name; the About text, LEGAL.md, the README and the release notes carry the name history', /Zzyx lets AI agents type into your terminals/.test(text('control.js')) && !/GridTerm/.test((text('control.js').match(/NOTICE[\s\S]{0,1500}/) || [''])[0])
    && text('main.js').includes(`${HISTORY} Zzyx collects no data`) && text('CHANGELOG.md').includes(HISTORY) && !/GridTerm is not|GridTerm collects|GridTerm is free/.test(legalT + text('README.md') + text('main.js')));
  check('CHANGELOG entry says GridTerm is now Zzyx, how to upgrade, nothing to migrate, and does not teach the old command', /GridTerm is now Zzyx\.\*\*/.test(text('CHANGELOG.md')) && /Upgrading from GridTerm/.test(text('CHANGELOG.md')) && /Nothing to migrate/.test(text('CHANGELOG.md')) && /moves a `\.gridterm\/` folder to `\.zzyx\/`/.test(text('CHANGELOG.md')) && !/`gridterm` command|gridterm init/.test(text('CHANGELOG.md').split('## [1.2.0]')[0]));
  const left = ['README.md', 'SECURITY.md', 'LEGAL.md', 'PRIVACY.md', 'bin/gridterm.js', 'bin/init.js', 'index.html', 'renderer.js'].filter((f) => oldWord(f) > 0).filter((f) => !['README.md', 'SECURITY.md', 'LEGAL.md', 'PRIVACY.md'].includes(f));
  check('the old word does not appear in the help, brief, init text, page or renderer (only internal names: file names, markers, mail folder, the legacy folder constant)', left.every((f) => ['bin/gridterm.js', 'bin/init.js', 'renderer.js'].includes(f)) && !/gridterm/i.test(text('index.html').replace(/GRIDTERM_[A-Z_]*/g, '')) && !/gridterm(?!-paths|-tab|-pane)/i.test(text('renderer.js').replace(/GRIDTERM_[A-Z_]*/g, '')), left);
  const again = run(process.execPath, [path.join(NEW, 'scripts', 'rename.js'), NAME, CLI], { cwd: NEW });
  check('running it again changes nothing (idempotent)', again.status === 0 && /Done\. 0 file\(s\) written/.test(again.stdout), again.stdout.slice(-300));

  console.log('\n--- every file parses');
  const files = trackedFiles(NEW).filter((f) => /\.(js|cjs|mjs)$/.test(f) || /^bin\/[a-z.]+$/.test(f)).concat(fs.readdirSync(`${NEW}/bin`).map((f) => `bin/${f}`)).filter((v, i, a) => a.indexOf(v) === i);
  let bad = [];
  for (const f of files) { const src = fs.readFileSync(path.join(NEW, f), 'utf8'); if (f.endsWith('.js') || src.startsWith('#!/usr/bin/env node')) { const r = run(process.execPath, ['--check', path.join(NEW, f)]); if (r.status !== 0) bad.push(`${f}: ${r.stderr.split('\n')[0]}`); } }
  for (const f of ['scripts/make-dmg.sh', 'bin/gridterm', `bin/${CLI}`, 'bin/run.sh', 'assets/demo/demo-agent']) { const r = run('/bin/sh', ['-n', path.join(NEW, f)]); if (r.status !== 0) bad.push(`${f}: ${r.stderr.trim()}`); }
  check(`node --check on ${files.length} JavaScript files, sh -n on the shell scripts`, bad.length === 0, bad);
  check('both package.json and the lock file parse, with the same name', (() => { try { return JSON.parse(text('package-lock.json')).name === CLI; } catch { return false; } })());

  console.log('\n--- the repository\'s own tests, in the new copy');
  const t1 = run('npm', ['test'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
  check('npm test', t1.status === 0 && /all checks passed/.test(t1.stdout), t1.stdout.slice(-400) + t1.stderr.slice(-300));
  const t2 = run('npm', ['run', 'test:contract'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
  check('npm run test:contract', t2.status === 0 && /# fail 0/.test(t2.stdout), (t2.stdout.match(/not ok.*|# fail.*/g) || []).join('\n') + t2.stderr.slice(-300));
  const t4 = run(process.execPath, ['scripts/test-legal.js'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
  check('hidden-window check of Help > Legal and the first-launch notice, in the renamed copy', t4.status === 0 && /all legal checks passed/.test(t4.stdout), t4.stdout.slice(-500) + t4.stderr.slice(-200));
  const t5 = run('npm', ['run', 'test:instance'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
  check('one copy per data folder (hidden instances), in the renamed copy', t5.status === 0 && /all instance checks passed/.test(t5.stdout), t5.stdout.slice(-400) + t5.stderr.slice(-200));
  const t3 = run(process.execPath, ['scripts/selftest.js', '--timeout', '90'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
  check('hidden selftest (4 shells answer)', t3.status === 0 && /selftest passed/.test(t3.stdout), t3.stdout.slice(-300) + t3.stderr.slice(-300));

  // ===== 3. a profile made before the rename, read after it =====
  console.log('\n--- a profile made by the OLD app (session, saved tab, journal, a setting), read by the NEW one');
  const home = `${short}/h`; const shim = `${short}/shim`; const T = `${short}/t`;
  for (const d of [home, shim, T, `${home}/Library/Application Support`]) fs.mkdirSync(d, { recursive: true });
  const DATA = `${home}/Library/Application Support`;
  const oldApp = launch(OLD, home, shim);
  await ready(oldApp);
  const oid = await firstPane(oldApp);
  await typeIn(oldApp, oid, `gridterm name ${oid} seeded > ${T}/o1.txt 2>&1; gridterm save-tab seed-tab > ${T}/o2.txt 2>&1\r`);
  await until('the old app to name the pane and save the tab', () => fs.existsSync(`${T}/o2.txt`) && fs.readFileSync(`${T}/o2.txt`, 'utf8').length > 3);
  check('old app: gridterm name / save-tab worked', /saved tab/.test(fs.readFileSync(`${T}/o2.txt`, 'utf8')), [fs.readFileSync(`${T}/o1.txt`, 'utf8'), fs.readFileSync(`${T}/o2.txt`, 'utf8')]);
  await page(oldApp, `localStorage.setItem('gt-rename-probe', 'kept-across-rename'); 1`);
  await sleep(1500);
  await quit(oldApp);
  const udir = `${DATA}/GridTerm`;
  check('old app left its profile in Application Support/GridTerm: session, saved tabs, journal', ['session.json', 'saved-tabs.json', 'journal.json'].every((f) => fs.existsSync(`${udir}/${f}`)), fs.existsSync(udir) ? fs.readdirSync(udir) : 'no folder');
  check('old launcher "gridterm" was written into the (temporary) launcher folder', fs.existsSync(`${shim}/gridterm`) && !fs.existsSync(`${shim}/${CLI}`));
  const oldJournal = JSON.parse(fs.readFileSync(`${udir}/journal.json`, 'utf8'));
  check('old journal says it closed cleanly', oldJournal.closed === 'quit', oldJournal.closed);

  // Negative control: the same profile, the new copy with the pin removed. Electron then names the folder after the product.
  const un = path.join(big, 'new-unpinned'); copyTree(un);
  run(process.execPath, [path.join(un, 'scripts', 'rename.js'), NAME, CLI], { cwd: un });
  fs.writeFileSync(`${un}/main.js`, fs.readFileSync(`${un}/main.js`, 'utf8').split('\n').filter((l) => !/getPath\('appData'\), 'GridTerm'/.test(l)).join('\n'));
  const home2 = `${short}/h2`; fs.mkdirSync(`${home2}/Library`, { recursive: true }); run('cp', ['-R', DATA, `${home2}/Library/Application Support`]);
  const unApp = launch(un, home2, `${short}/shim2`);
  await ready(unApp);
  const unTabs = await page(unApp, `window.term.savedTabs ? 'api' : 'no-api'`).catch(() => '');
  await sleep(1500);
  const names2 = fs.readdirSync(`${home2}/Library/Application Support`);
  check('negative control: without the pin the renamed app starts in a NEW folder (Application Support/Zzyx) with no saved tab', names2.includes(NAME) && !fs.existsSync(`${home2}/Library/Application Support/${NAME}/saved-tabs.json`) === true, names2);
  await quit(unApp);

  const newApp = launch(NEW, home, shim);
  await ready(newApp);
  await sleep(1500);
  check('new app: no Application Support/Zzyx folder was created (the data stayed in GridTerm)', !fs.existsSync(`${DATA}/${NAME}`), fs.readdirSync(DATA));
  const probe = await page(newApp, `localStorage.getItem('gt-rename-probe')`);
  check('new app: the setting (Local Storage) made by the old app is still there', probe === 'kept-across-rename', probe);
  const title = await page(newApp, 'document.title');
  const mode = await page(newApp, `document.querySelector('#st-mode').textContent`);
  const brand = await page(newApp, `[...document.querySelectorAll('.brand span')].map((s) => s.innerHTML).find((h) => h.includes('<b>')) || ''`);
  check('new app: window title, status line and wordmark carry the new name', /Zzyx/.test(title) && /ZZYX/.test(mode) && brand === 'zz<b>yx</b>', [title, mode, brand]);
  const nid = await firstPane(newApp);
  const names = await page(newApp, `allPanes().map((p) => p.name).join(',')`);
  check('new app: the session was restored (the pane the old app named "seeded")', /seeded/.test(names), names);
  const sock = sockOf(newApp);
  check('new app: the control socket is in the old folder', sock.startsWith(`${DATA}/GridTerm/`), sock);

  // ----- both command names, three ways -----
  console.log('\n--- both command names, in a pane, through the launchers, and with no $GRIDTERM_SOCK');
  await typeIn(newApp, nid, `for c in ${CLI} gridterm; do command -v $c; $c tabs --saved; $c journal --json | head -c 3000; $c list; done > ${T}/n1.txt 2>&1; echo "TP=$TERM_PROGRAM" >> ${T}/n1.txt; echo done >> ${T}/n1.txt\r`);
  await until('the commands in the pane', () => fs.existsSync(`${T}/n1.txt`) && /^done$/m.test(fs.readFileSync(`${T}/n1.txt`, 'utf8')), 40000);
  const n1 = fs.readFileSync(`${T}/n1.txt`, 'utf8');
  check('in a pane: both commands resolve to the new copy\'s bin/, one each', n1.includes(`${NEW}/bin/${CLI}`) && n1.includes(`${NEW}/bin/gridterm`), n1.slice(0, 300));
  check('in a pane: both list the saved tab made by the old app', (n1.match(/seed-tab/g) || []).length >= 2, n1.slice(0, 600));
  check('in a pane: both can list the panes', (n1.match(/^\s*ID\s+NAME/gm) || []).length === 2, n1.slice(-500));
  check('in a pane: the journal of the old run is readable ("previous" run closed cleanly)', (n1.match(/"closed": "quit"/g) || []).length >= 2, n1.slice(0, 300));
  check('in a pane: TERM_PROGRAM is the new name', /TP=Zzyx/.test(n1), n1.slice(-120));
  check('both launchers exist in the launcher folder, executable, carrying the launcher mark', [CLI, 'gridterm'].every((n) => fs.existsSync(`${shim}/${n}`) && (fs.statSync(`${shim}/${n}`).mode & 0o111) && fs.readFileSync(`${shim}/${n}`, 'utf8').includes('# GridTerm launcher (1.2 or later)')));
  check('the old launcher was rewritten to point at the new copy', fs.readFileSync(`${shim}/gridterm`, 'utf8').includes(`${NEW}/bin/gridterm.js`));
  // Outside a pane a program has no credential, so only `msg` is allowed (it arrives marked UNVERIFIED): enough to show the
  // launcher reached the right app, with and without $GRIDTERM_SOCK (then it must find the socket in Application Support/GridTerm).
  for (const n of [CLI, 'gridterm']) {
    const r1 = run(`${shim}/${n}`, ['msg', String(nid), '--from', String(nid), `launcher-${n}-with-sock`], { env: cleanEnv({ HOME: home, GRIDTERM_SOCK: sock }) });
    check(`launcher ${n}, outside any pane, with $GRIDTERM_SOCK: the message is delivered`, r1.status === 0, r1.stdout + r1.stderr);
    const r2 = run(`${shim}/${n}`, ['msg', String(nid), '--from', String(nid), `launcher-${n}-no-sock`], { env: cleanEnv({ HOME: home }) });
    check(`launcher ${n}, outside any pane, no $GRIDTERM_SOCK: finds the app through Application Support/GridTerm`, r2.status === 0, r2.stdout + r2.stderr);
  }
  await typeIn(newApp, nid, `${CLI} inbox > ${T}/inbox.txt 2>&1\r`);
  await until('the inbox', () => fs.existsSync(`${T}/inbox.txt`) && fs.readFileSync(`${T}/inbox.txt`, 'utf8').length > 10);
  const inbox = fs.readFileSync(`${T}/inbox.txt`, 'utf8');
  check('the pane read all four launcher messages through the new command', [CLI, 'gridterm'].every((n) => inbox.includes(`launcher-${n}-with-sock`) && inbox.includes(`launcher-${n}-no-sock`)), inbox);
  const hv = run(`${shim}/${CLI}`, ['help'], { env: cleanEnv({ HOME: home, GRIDTERM_SOCK: sock }) });
  check('help names the new command only (no "old name" note, no old word)', /^zzyx: drive the other panes of this Zzyx window/.test(hv.stdout) && !/gridterm/i.test(hv.stdout.replace(/GRIDTERM_[A-Z_]*/g, '')), hv.stdout.slice(0, 200));
  const br = run(`${shim}/gridterm`, ['brief'], { env: cleanEnv({ HOME: home, GRIDTERM_SOCK: sock }) });
  check('brief (read through the OLD command name, which just runs the new one) teaches only the new command', /You are running inside Zzyx/.test(br.stdout) && !/gridterm/i.test(br.stdout.replace(/GRIDTERM_[A-Z_]*/g, '')) && /zzyx msg \{driver\}/.test(br.stdout), br.stdout.slice(0, 200));
  const bad2 = run(`${NEW}/bin/${CLI}`, ['list'], { env: cleanEnv({ HOME: home }) });
  check('bin/zzyx outside a pane says so in the new name', bad2.status === 1 && /^zzyx: not inside a Zzyx pane/.test(bad2.stderr), bad2.stderr);
  await quit(newApp);
  const newJournal = JSON.parse(fs.readFileSync(`${udir}/journal.json`, 'utf8'));
  check('the new app wrote its own journal into the same folder, which still holds the old run\'s saved tab', newJournal.closed === 'quit' && /seed-tab/.test(fs.readFileSync(`${udir}/saved-tabs.json`, 'utf8')) && !fs.existsSync(`${DATA}/${NAME}`));

  // ----- init -----
  console.log('\n--- init under the new name on a folder initialised under the old one');
  const proj = `${short}/proj`; fs.mkdirSync(proj);
  fs.writeFileSync(`${proj}/CLAUDE.md`, '# My project\n\nSome notes of mine.\n');
  const cliJs = (dir) => path.join(dir, 'bin', 'gridterm.js');
  const asNode = (dir, args, cwd) => run(electron, [cliJs(dir), ...args], { cwd, env: cleanEnv({ HOME: home, ELECTRON_RUN_AS_NODE: '1' }) });
  const i1 = asNode(OLD, ['init'], proj);
  check('old command: init created AGENTS.md and added a section to CLAUDE.md', /AGENTS.md: created/.test(i1.stdout) && /CLAUDE.md: GridTerm section added/.test(i1.stdout), i1.stdout + i1.stderr);
  const oldNote = fs.readFileSync(`${proj}/AGENTS.md`, 'utf8');
  const i2 = asNode(NEW, ['init'], proj);
  check('new command: init UPDATED both sections, did not add second ones', /AGENTS.md: Zzyx section updated/.test(i2.stdout) && /CLAUDE.md: Zzyx section updated/.test(i2.stdout), i2.stdout + i2.stderr);
  const a = fs.readFileSync(`${proj}/AGENTS.md`, 'utf8'), c = fs.readFileSync(`${proj}/CLAUDE.md`, 'utf8');
  check('exactly one section per file, the new text: only the new command and folder, nothing about the old name', (a.match(/<!-- gridterm:start[^>]*-->/g) || []).length === 1 && (c.match(/<!-- gridterm:start[^>]*-->/g) || []).length === 1
    && /## Zzyx/.test(a) && /`zzyx brief`/.test(a) && !/still works/.test(a) && !/gridterm/.test(a.replace(/gridterm:(start|end)/g, '') + c.replace(/gridterm:(start|end)/g, '')) && !/## GridTerm/.test(a + c) && oldNote !== a, a);
  check('text outside the section is untouched', c.startsWith('# My project\n\nSome notes of mine.\n'));
  const i3 = asNode(NEW, ['init'], proj);
  check('init again: already up to date', /AGENTS.md: already up to date/.test(i3.stdout) && /CLAUDE.md: already up to date/.test(i3.stdout), i3.stdout);
  const i4 = asNode(NEW, ['init', '--remove'], proj);
  check('init --remove finds the section; the file with notes of its own keeps them', /Zzyx section removed/.test(i4.stdout) && fs.readFileSync(`${proj}/CLAUDE.md`, 'utf8') === '# My project\n\nSome notes of mine.\n' && !fs.existsSync(`${proj}/AGENTS.md`), i4.stdout);

  // a project with the folder the OLD build made (init --structure --gitignore), then the new build: the folder moves, then --remove gives the project back
  const proj2 = `${short}/proj2`; fs.mkdirSync(proj2);
  const orig2 = { 'CLAUDE.md': '# Two\n\nNotes.\n', '.gitignore': 'node_modules\n' };
  for (const [f, t] of Object.entries(orig2)) fs.writeFileSync(`${proj2}/${f}`, t);
  const j1 = asNode(OLD, ['init', '--structure', '--gitignore'], proj2);
  fs.appendFileSync(`${proj2}/.gridterm/board.md`, '| 1 | mine | 1 | x | - | open | | |\n');
  const oldFiles = ['README.md', 'board.md'].map((f) => fs.readFileSync(`${proj2}/.gridterm/${f}`, 'utf8'));
  check('old build: init --structure --gitignore made .gridterm/ and its .gitignore block', j1.status === 0 && fs.existsSync(`${proj2}/.gridterm/board.md`) && /\.gridterm\//.test(fs.readFileSync(`${proj2}/.gitignore`, 'utf8')), j1.stdout + j1.stderr);
  const j2 = asNode(NEW, ['init', '--structure'], proj2);
  const newFiles = ['README.md', 'board.md'].map((f) => { try { return fs.readFileSync(`${proj2}/.${CLI}/${f}`, 'utf8'); } catch { return null; } });
  check('new build: .gridterm/ is moved to .zzyx/ with its contents exactly as they were; the .gitignore block follows; no old folder is left', !fs.existsSync(`${proj2}/.gridterm`) && JSON.stringify(newFiles) === JSON.stringify(oldFiles) && fs.readFileSync(`${proj2}/.gitignore`, 'utf8').includes(`.${CLI}/`) && !/\.gridterm/.test(fs.readFileSync(`${proj2}/.gitignore`, 'utf8').replace(/gridterm:(start|end)/g, '')), j2.stdout + j2.stderr);
  const j3 = asNode(NEW, ['init', '--remove'], proj2);
  check('new build: init --remove takes out what init wrote (the edited board is kept) and gives CLAUDE.md and .gitignore back exactly', fs.readFileSync(`${proj2}/CLAUDE.md`, 'utf8') === orig2['CLAUDE.md'] && fs.readFileSync(`${proj2}/.gitignore`, 'utf8') === orig2['.gitignore'] && fs.existsSync(`${proj2}/.${CLI}/board.md`) && !fs.existsSync(`${proj2}/.${CLI}/README.md`) && !fs.existsSync(`${proj2}/AGENTS.md`), j3.stdout + j3.stderr);

  // ----- a re-run after other branches are merged -----
  console.log('\n--- a re-run after other branches were merged');
  fs.appendFileSync(`${NEW}/renderer.js`, "\n// merged later: the GridTerm toolbar says 'Welcome to GridTerm'; run gridterm list.\nconst merged = 'GridTerm is quitting';\n");
  fs.writeFileSync(`${NEW}/NEWFILE.md`, 'A page added by another branch: run gridterm list in GridTerm.\n');
  fs.appendFileSync(`${NEW}/CHANGELOG.md`, '');
  const rerun = run(process.execPath, [path.join(NEW, 'scripts', 'rename.js'), NAME, CLI, '--dry-run'], { cwd: NEW });
  check('dry run on the merged tree: finds the new old-name text in a listed file', /renderer\.js:\d+\n {2}- const merged = 'GridTerm is quitting'/.test(rerun.stdout), rerun.stdout.slice(0, 300));
  check('dry run on the merged tree: names the file that is not on the list', /NEWFILE\.md: not on the checked list/.test(rerun.stdout), rerun.stdout.slice(-400));
  const rerun2 = run(process.execPath, [path.join(NEW, 'scripts', 'rename.js'), NAME, CLI], { cwd: NEW });
  check('a real re-run renames the new text and exits 1 (because of the unlisted file)', rerun2.status === 1 && /Zzyx is quitting/.test(fs.readFileSync(`${NEW}/renderer.js`, 'utf8')) && !/GridTerm is quitting/.test(fs.readFileSync(`${NEW}/renderer.js`, 'utf8')), rerun2.stdout.slice(-300));
  fs.rmSync(`${NEW}/NEWFILE.md`);

  // ===== 4. a package build named after the new name =====
  if (!SKIP_PACKAGE) {
    console.log('\n--- a package build, the bundle check and a packaged selftest (this takes a minute or two)');
    const b = run('bash', ['scripts/make-dmg.sh'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }), timeout: 900000 });
    const outOk = b.status === 0;
    check('make-dmg.sh (which runs scripts/build.js and check-bundle): exit 0', outOk, b.stdout.slice(-500) + b.stderr.slice(-500));
    const app = `${NEW}/dist/${NAME}-darwin-arm64/${NAME}.app`;
    check(`the app is named ${NAME}.app, its executable ${NAME}`, fs.existsSync(`${app}/Contents/MacOS/${NAME}`), fs.existsSync(`${NEW}/dist`) ? fs.readdirSync(`${NEW}/dist`) : 'no dist');
    const plist = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', `${app}/Contents/Info.plist`]);
    let pl = {}; try { pl = JSON.parse(plist.stdout); } catch {}
    check('Info.plist: name Zzyx, bundle id unchanged (com.venkhub.gridterm)', pl.CFBundleName === NAME && pl.CFBundleIdentifier === 'com.venkhub.gridterm', [pl.CFBundleName, pl.CFBundleIdentifier]);
    check('Contents/Resources holds LICENSE, LEGAL.md, PRIVACY.md, SECURITY.md next to the notices, and LEGAL.md has no NAME token', ['LICENSE', 'LEGAL.md', 'PRIVACY.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md'].every((f) => fs.existsSync(`${app}/Contents/Resources/${f}`)) && !/\bNAME\b/.test(fs.readFileSync(`${app}/Contents/Resources/LEGAL.md`, 'utf8')));
    check('the bundle holds bin/zzyx (executable) and the old bin/gridterm', ['zzyx', 'gridterm'].every((n) => fs.existsSync(`${app}/Contents/Resources/app/bin/${n}`) && (fs.statSync(`${app}/Contents/Resources/app/bin/${n}`).mode & 0o111)));
    const ver = pkg.version;
    check(`the DMG and the checksum file are named ${NAME}-${ver}-arm64.dmg / SHA256SUMS`, fs.existsSync(`${NEW}/dist/${NAME}-${ver}-arm64.dmg`) && fs.readFileSync(`${NEW}/dist/SHA256SUMS`, 'utf8').includes(`${NAME}-${ver}-arm64.dmg`), fs.existsSync(`${NEW}/dist`) ? fs.readdirSync(`${NEW}/dist`) : '');
    const cb = run(process.execPath, ['scripts/check-bundle.js', app, 'arm64'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
    check('the bundle check passes on the renamed app', cb.status === 0, cb.stdout.slice(-300) + cb.stderr.slice(-300));
    const bl = `${app}/Contents/Resources/LEGAL.md`, blText = fs.readFileSync(bl, 'utf8');
    check('the bundle carries the name history in LEGAL.md and in the About text (app/main.js)', blText.includes(HISTORY) && fs.readFileSync(`${app}/Contents/Resources/app/main.js`, 'utf8').includes(HISTORY));
    fs.writeFileSync(bl, blText.replace(HISTORY, `${NAME} is not affiliated with gridterm.com or its owner.`));
    const cbBad = run(process.execPath, ['scripts/check-bundle.js', app, 'arm64'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
    fs.writeFileSync(bl, blText);
    check('negative control: a bundle whose LEGAL.md lacks the name history is refused by the bundle check', cbBad.status !== 0 && /lacks the name history/.test(cbBad.stdout + cbBad.stderr), cbBad.stdout.slice(-300) + cbBad.stderr.slice(-300));
    const ps = run(process.execPath, ['scripts/selftest.js', '--app', app, '--timeout', '90'], { cwd: NEW, env: cleanEnv({ HOME: process.env.HOME, PATH: process.env.PATH }) });
    check('the packaged app passes the hidden selftest (scripts/selftest.js finds Contents/MacOS/Zzyx)', ps.status === 0 && /selftest passed/.test(ps.stdout), ps.stdout.slice(-300) + ps.stderr.slice(-300));
  } else console.log('\n(package build skipped: --skip-package)');

  // ===== 5. this checkout is unchanged =====
  console.log('\n--- this checkout is what it was');
  const after = snapshot(SRC);
  check('HEAD, git status and the contents and modes of every file are identical to before the test', JSON.stringify(after) === JSON.stringify(before), { before, after });
  check('no rename.js run left anything in this checkout (no bin/zzyx)', !fs.existsSync(path.join(SRC, 'bin', CLI)));
})().catch((e) => { failed++; console.error('\nTEST ERROR:', e && e.stack ? e.stack : e); }).finally(() => {
  cleanup();
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nall rename checks passed');
  process.exit(failed ? 1 : 0);
});
