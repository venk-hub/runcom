// SPDX-License-Identifier: Apache-2.0
const { app, BrowserWindow, ipcMain, Menu, shell, clipboard, nativeImage, dialog, Notification, safeStorage } = require('electron');
const { createTrust } = require('./trust');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const os = require('os');
const pty = require('node-pty');
const control = require('./control');
const jr = require('./journal');
const featureHost = require('./features/host');

const SELFTEST = process.argv.includes('--selftest');
// GRIDTERM_HIDDEN=1 (development copies only; ignored in packaged builds): an instance that never shows or focuses
// anything, for tests on a machine someone is using. No Dock icon, no app activation, windows created hidden and
// never shown, no notifications, no menus popped up, nothing opened in other apps, and no dialog: where one would
// appear, GRIDTERM_AUTO_CONFIRM answers it if set, otherwise the answer is "no" (nothing is closed or allowed) and
// the question is logged as "HIDDEN-ASK …". The self-test always runs this way (it needs no UI).
const HIDDEN = SELFTEST || (!app.isPackaged && process.env.GRIDTERM_HIDDEN === '1');
if (HIDDEN && process.platform === 'darwin') {
  try { app.setActivationPolicy('prohibited'); } catch {} // never in the Dock, never the active app
  try { if (app.dock) app.dock.hide(); } catch {}
}
if (HIDDEN) process.on('uncaughtException', (err) => console.error('HIDDEN uncaught exception:', err && err.stack)); // instead of Electron's error dialog
const hiddenAsk = (what) => { console.log('HIDDEN-ASK', JSON.stringify(String(what || ''))); return false; };
// Debug and test hooks (run JavaScript in the window, capture it, answer every question "yes") are for development
// copies only: a packaged Runcom drops them before anything reads them, and its panes don't inherit them.
if (app.isPackaged) ['GRIDTERM_JS', 'GRIDTERM_SHOT', 'GRIDTERM_SHOT_DELAY', 'GRIDTERM_AUTO_CONFIRM', 'GRIDTERM_APPEARANCE', 'GRIDTERM_JOURNAL_MS', 'GRIDTERM_APP_DATA', 'GRIDTERM_NOTICE_HOLD_MS'].forEach((k) => delete process.env[k]); // + GRIDTERM_APPEARANCE; journal: + GRIDTERM_JOURNAL_MS
// Where the person's data lives. It is pinned to the folder 1.x has always used, whatever the product is called: left
// alone, Electron names it after the product, and a renamed app would start in an empty folder (no session, saved tabs,
// journal or settings). Do not "fix" the folder name when the product is renamed: people's data is in it, and so is the
// control socket that bin/ looks for. GRIDTERM_APP_DATA (development copies only) stands in for ~/Library/Application
// Support, so a test can use the real default location without touching the person's own.
if (!app.isPackaged && process.env.GRIDTERM_APP_DATA) app.setPath('appData', process.env.GRIDTERM_APP_DATA);
app.setPath('userData', path.join(app.getPath('appData'), 'GridTerm')); // rename:keep
// A second copy (a dev build next to the installed app) needs its own storage: two copies can't share one.
if (process.env.GRIDTERM_USER_DATA) app.setPath('userData', process.env.GRIDTERM_USER_DATA);
// One copy at a time on one set of tabs and settings. Two copies write the same session, journal and saved tabs (the last
// one to quit wins), so a second copy on the SAME data folder does not start: the running one comes forward and says why.
// Copies with their own GRIDTERM_USER_DATA (tests, hidden runs, a development build) have their own folder and are not
// affected. A copy that predates this lock (GridTerm 1.2 or earlier) is found in whenReady, by its live control socket.
const SINGLE = SELFTEST || app.requestSingleInstanceLock();
if (!SINGLE) { console.log('SECOND-INSTANCE exiting: another copy is running on this data folder'); app.exit(0); }
const OTHER_COPY_MSG = 'Another copy is already running on your tabs and settings.';
const OTHER_COPY_DETAIL = 'Two copies would overwrite each other\'s session, saved tabs and settings, so this one did not open. Quit the other copy (GridTerm 1.2 or earlier, or this app), then open Runcom again.';
// A control socket in the data folder that still answers belongs to a running copy (an old one has no lock to ask).
function otherCopyRunning() {
  const net = require('net');
  const dir = app.getPath('userData');
  let socks = [];
  try { socks = fs.readdirSync(dir).map((f) => /^control-(\d+)\.sock$/.exec(f)).filter((m) => m && Number(m[1]) !== process.pid).map((m) => path.join(dir, m[0])); } catch {}
  return Promise.all(socks.map((sp) => new Promise((resolve) => {
    const c = net.connect(sp); const done = (v) => { try { c.destroy(); } catch {} resolve(v); };
    c.setTimeout(700, () => done(false)); c.on('connect', () => done(true)); c.on('error', () => done(false));
  }))).then((r) => r.some(Boolean));
}
app.on('second-instance', () => {
  console.log('SECOND-INSTANCE refused: this copy keeps running');
  if (HIDDEN) return;
  const w = BrowserWindow.getAllWindows()[0];
  if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); dialog.showMessageBox(w, { type: 'info', message: 'Runcom is already running.', detail: 'You opened a second copy. It did not start, because two copies would overwrite each other\'s tabs and settings. This is the window that is running.', buttons: ['OK'] }).catch(() => {}); }
});
const ptys = new Map(); // id -> pty
// Every pty from its start until node-pty has reported that it exited -> a promise that settles then. node-pty reports
// an exit through a native callback into JavaScript; if that report arrives while the app is already tearing Node down,
// the callback throws and the process aborts ("quit unexpectedly"). So quitting waits until this is empty (endAllPtys).
const live = new Map();
let forceQuit = false; // SIGTERM/SIGINT: quit without asking about running programs
const panes = new Map(); // id -> { p, wc, lastOut, taps }: what the control server needs to know about a pane
const BIN_DIR = path.join(__dirname, 'bin'); // holds the `runcom` CLI, put on every pane's PATH
let sockPath = null;
let controlServer = null;
let quitting = false; // ⌘Q was pressed; a window may still ask before it closes
let nextId = 1;
let win = null;

function shellPath() {
  return process.env.SHELL || '/bin/zsh';
}

// Pane ids. A pane that is restored after a restart asks for the id it had (its jid says which pane it was): a brief that
// told a worker "report to #3" must still reach the same pane. Only during the first two minutes after launch, only for ids
// this run has not handed out, and the ids the last journal had are kept free for their panes in that time.
const APP_START = Date.now();
const usedIds = new Set();
let reservedIds = new Set();
const reserving = () => Date.now() - APP_START < 120000;
function takeId(want) {
  let id;
  if (Number.isInteger(want) && want > 0 && want < 100000 && reserving() && !usedIds.has(want) && !ptys.has(want) && !panes.has(want)) { id = want; if (nextId <= id) nextId = id + 1; }
  else { do { id = nextId++; } while (usedIds.has(id) || (reservedIds.has(id) && reserving())); }
  usedIds.add(id);
  return id;
}
function spawnPty(cols, rows, cwd, wantId) {
  const id = takeId(wantId);
  const p = pty.spawn(shellPath(), ['-l'], {
    name: 'xterm-256color',
    cols: cols || 80,
    rows: rows || 24,
    cwd: cwd && isDir(cwd) ? cwd : os.homedir(),
    env: {
      ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Runcom',
      // Lets a program in this pane drive the other panes: see control.js and bin/gridterm.
      GRIDTERM_PANE: String(id), GRIDTERM_EXE: process.execPath, GT_RUN: path.join(BIN_DIR, 'run.sh'), ...(sockPath ? { GRIDTERM_SOCK: sockPath } : {}),
      GRIDTERM_CALLER_ID: control.issueCredential(id), // proves to the control server which pane a caller is in
      // This app's own CLI. The ~/.local/bin launcher hands over to it inside a pane, so a pane always uses the CLI
      // of the Runcom it runs in, even when another copy (or an older version) wrote that launcher.
      GRIDTERM_CLI: path.join(BIN_DIR, 'gridterm.js'),
      // First on the PATH, ahead of any other Runcom's bin/ inherited from the environment. (A shell profile that
      // puts ~/.local/bin first still wins: that is why the launcher itself defers to GRIDTERM_CLI.)
      PATH: `${BIN_DIR}:${process.env.PATH || '/usr/bin:/bin'}`,
    },
  });
  ptys.set(id, p);
  let exited;
  live.set(p, new Promise((r) => { exited = r; }));
  p.onExit(() => { live.delete(p); exited(); });
  return { id, p };
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

// Ends every shell (hang-up, then SIGKILL for any still there after `deadline` ms) and resolves once node-pty has
// reported every exit, or after one more second at most. Resolves to the number of ptys still not reported.
let ptysEnding = false;
function endAllPtys(deadline = 2000) {
  ptysEnding = true;
  const shellsNow = [...live.keys()];
  ptys.clear();
  panes.clear();
  const settled = (ms) => Promise.race([Promise.all([...live.values()]), new Promise((r) => setTimeout(r, ms))]);
  return (async () => {
    const found = await tileProcesses(shellsNow.map((p) => p.pid));
    for (const p of shellsNow) { try { p.kill(); } catch {} }
    await settled(deadline);
    for (const p of live.keys()) { try { p.kill('SIGKILL'); } catch {} }
    await Promise.all([reap(found, 300), ...reaping]);
    if (live.size) await settled(1000);
    return live.size;
  })();
}

// Why a shell did not start. node-pty only says "posix_spawnp failed" when macOS has no terminal left (511 in all,
// shared by every app), so ask for the two a spawn needs and see. GRIDTERM_PTY_LIMIT (hidden test copies only): behave
// as if the machine ran out after that many shells, without using them up.
const PTY_LIMIT = HIDDEN ? Number(process.env.GRIDTERM_PTY_LIMIT) || 0 : 0;
const NO_PTYS = 'this Mac has no free terminals: close some tiles or quit other terminal apps';
function ptysExhausted() {
  const fds = [];
  try { for (let i = 0; i < 2; i++) fds.push(fs.openSync('/dev/ptmx', 'r+')); return false; }
  catch (e) { return e.code !== 'EMFILE' && e.code !== 'ENOENT'; }
  finally { fds.forEach((fd) => fs.closeSync(fd)); }
}

// ---------- IPC ----------
ipcMain.handle('pty:create', (e, { cols, rows, cwd, wantId }) => {
  // Once the quit is ending the shells, no new one starts (it would be missing from the wait in endAllPtys).
  if (ptysEnding) throw new Error('Runcom is quitting');
  if (PTY_LIMIT && ptys.size >= PTY_LIMIT) throw new Error(NO_PTYS);
  let made;
  try { made = spawnPty(cols, rows, cwd, wantId); } catch (err) { throw ptysExhausted() ? new Error(NO_PTYS) : err; }
  const { id, p } = made;
  const wc = e.sender;
  const rec = { p, wc, lastOut: Date.now(), taps: new Set() };
  panes.set(id, rec);
  p.onData((data) => {
    rec.lastOut = Date.now();
    rec.taps.forEach((tap) => tap(data));
    if (!wc.isDestroyed()) wc.send('pty:data', id, data);
  });
  p.onExit(({ exitCode }) => {
    ptys.delete(id);
    panes.delete(id);
    if (!wc.isDestroyed()) wc.send('pty:exit', id, exitCode);
  });
  return id;
});

ipcMain.on('pty:write', (_e, id, data) => {
  const p = ptys.get(id);
  if (!p) return;
  p.write(data);
});
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  const p = ptys.get(id);
  if (p && cols > 0 && rows > 0) { try { p.resize(cols, rows); } catch {} }
});
// What runs on a tile's terminal or was started from its shell, whatever it does with a hang-up (nohup, trap '' HUP,
// disown). Read BEFORE the terminal is closed: afterwards an orphan has neither a terminal nor a parent to know it by.
// A program that made its own session (a tmux server, a daemon) is on neither list and is left alone.
const psRows = () => new Promise((resolve) => execFile('/bin/ps', ['-axo', 'pid=,ppid=,tty=,lstart='], { timeout: 3000, maxBuffer: 16 << 20, env: { ...process.env, LC_ALL: 'C' } }, (_err, out) => {
  resolve(String(out || '').split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3], started: m[4] })));
}));
async function tileProcesses(shellPids) {
  const rows = await psRows();
  const by = new Map(rows.map((r) => [r.pid, r]));
  const ttys = new Set(shellPids.map((id) => (by.get(id) || {}).tty).filter((t) => t && t !== '??'));
  const under = (r) => { for (let x = r, i = 0; x && i < 64; x = by.get(x.ppid), i++) if (shellPids.includes(x.pid)) return true; return false; };
  return rows.filter((r) => r.pid > 1 && r.pid !== process.pid && (ttys.has(r.tty) || under(r)));
}
// Those still running (the same process: a pid can be used again) get the signal. Resolves to them.
async function signalLeft(found, signal) {
  if (!found.length) return [];
  const now = new Map((await psRows()).map((r) => [r.pid, r.started]));
  const left = found.filter((r) => now.get(r.pid) === r.started);
  for (const r of left) { try { process.kill(r.pid, signal); } catch {} }
  return left;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function reap(found, grace) {
  if (!found.length) return;
  await pause(grace);
  if (!(await signalLeft(found, 'SIGTERM')).length) return;
  await pause(grace);
  await signalLeft(found, 'SIGKILL');
}

// A closed tile gives its terminal back now and ends what it started: note its processes, close our end (which hangs
// up the line), then end whatever is still there. Tiles closed together share one look at the process list.
let closing = [];
const reaping = new Set(); // the quit waits for these
function endPty(p) {
  closing.push(p);
  if (closing.length > 1) return;
  const job = (async () => {
    await new Promise((r) => setImmediate(r));
    const batch = closing;
    closing = [];
    const found = await tileProcesses(batch.filter((x) => live.has(x)).map((x) => x.pid));
    for (const x of batch) { try { x.destroy(); } catch {} }
    await reap(found, 1000);
  })().catch((e) => console.error('closing a tile:', e && e.message));
  reaping.add(job);
  job.finally(() => reaping.delete(job));
}
ipcMain.on('pty:kill', (_e, id) => {
  const p = ptys.get(id);
  if (p) { endPty(p); ptys.delete(id); panes.delete(id); }
});

// The shell's current folder (what `pwd` would print), read from the OS.
const cwdOf = (id) => new Promise((resolve) => {
  const p = ptys.get(id);
  if (!p) return resolve(null);
  execFile('/usr/sbin/lsof', ['-a', '-p', String(p.pid), '-d', 'cwd', '-Fn'], (_err, out) => {
    const m = /^n(.+)$/m.exec(out || '');
    resolve(m ? m[1] : null);
  });
});
ipcMain.handle('pty:cwd', (_e, id) => cwdOf(id));

// ---------- What each pane is doing: folder, git branch, and the command in the foreground ----------
// One lsof and one ps for all of a window's panes. The renderer uses this for pane titles, for saving the
// session, and to ask before closing a pane that has something running.
const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 4000, maxBuffer: 8e6 }, (_err, out) => resolve(out || ''));
});
function gitBranch(dir) {
  try {
    for (let d = dir, i = 0; d && d !== '/' && i < 12; d = path.dirname(d), i++) {
      const head = path.join(d, '.git', 'HEAD');
      if (!fs.existsSync(head)) continue;
      const m = /^ref: refs\/heads\/(.+)$/m.exec(fs.readFileSync(head, 'utf8'));
      return m ? m[1].trim() : 'detached';
    }
  } catch {}
  return '';
}
// "/long/path/to/bin/tool --flag" becomes "tool --flag" when plain `tool` would find a program on the PATH:
// closer to what was typed, and what gets typed back at the prompt when a session is restored.
const onPath = new Map();
// The command line of the CLI itself: the launcher runs `<Runcom's own binary> …/bin/gridterm.js read 2`, which is not what the
// person typed. It is shown, saved and reported as `runcom read 2` (the current command name, cliNames[0]).
function presentCommand(args) {
  const m = /^(\S+)\s+\S*\/gridterm\.js(?=\s|$)(.*)$/.exec(args);
  if (!m) return args;
  const host = path.basename(m[1]).toLowerCase();
  if (!['electron', 'node', 'runcom', 'gridterm', path.basename(process.execPath).toLowerCase()].includes(host)) return args;
  return `${CLI_NAMES[0]}${m[2]}`;
}
function shortCommand(args) {
  args = presentCommand(args);
  const m = /^(\/\S*\/)([^\/\s]+)(.*)$/.exec(args);
  if (!m) return args;
  const name = m[2];
  if (!onPath.has(name)) {
    onPath.set(name, (process.env.PATH || '').split(':').some((d) => {
      try { fs.accessSync(path.join(d, name), fs.constants.X_OK); return true; } catch { return false; }
    }));
  }
  return onPath.get(name) ? name + m[3] : args;
}
async function panesInfo(wc) {
  const mine = [...panes.entries()].filter(([, r]) => r.wc === wc);
  if (!mine.length) return {};
  const [lsof, ps] = await Promise.all([
    run('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', mine.map(([, r]) => r.p.pid).join(',')]),
    run('/bin/ps', ['-axww', '-o', 'pid=,tpgid=,args=']),
  ]);
  const cwds = new Map();
  let pid = 0;
  for (const line of lsof.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n') cwds.set(pid, line.slice(1));
  }
  const procs = new Map(); // pid -> { tpgid, args }
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { tpgid: Number(m[2]), args: m[3] });
  }
  const out = {};
  for (const [id, r] of mine) {
    const sh = procs.get(r.p.pid);
    // The terminal's foreground process group is the shell itself when it is sitting at its prompt.
    const fg = sh && sh.tpgid > 0 && sh.tpgid !== r.p.pid ? procs.get(sh.tpgid) : null;
    const cwd = cwds.get(r.p.pid) || '';
    const cmd = fg ? shortCommand(fg.args) : '';
    out[id] = { cwd, branch: cwd ? gitBranch(cwd) : '', busy: !!fg, cmd, run: fg ? sh.tpgid : 0 }; // run: which program it is, not just its name
    r.busy = !!fg;
    r.cmd = cmd;
  }
  return out;
}
ipcMain.handle('panes:info', (e) => panesInfo(e.sender));
// The state a pane's program last reported about itself (see "Signals from programs" in renderer.js): `runcom wait` uses it.
ipcMain.on('pane:proto', (_e, id, proto) => { const r = panes.get(id); if (r) { r.proto = proto ? { ...proto, at: Date.now() } : null; journalSoon(); } });

// The saved session lives in a file written straight away, so it survives a crash or a forced quit.
// It holds one entry per window ({ v: 2, windows: [...] }); each window saves its own entry. A window the person
// closes while others stay open is dropped from it; quitting (or closing the last window) keeps them all, and on
// launch every saved window comes back. A file from 1.1 ({ v: 1, tabs }) is read as one window.
const sessionFile = () => path.join(app.getPath('userData'), 'session.json');
const NO_SESSION = !!process.env.GRIDTERM_FRESH; // start without restoring anything, and save nothing
const winSessions = new Map(); // webContents id -> { order, snap }
let sessionOrder = 0;
function readSession() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(sessionFile(), 'utf8')); } catch { return []; }
  if (!raw || typeof raw !== 'object') return [];
  const list = raw.v === 2 && Array.isArray(raw.windows) ? raw.windows : raw.v === 1 ? [raw] : [];
  return list.filter((s) => s && typeof s === 'object' && Array.isArray(s.tabs) && s.tabs.length).map((s) => withProjects(s));
}

// ---------- Projects ----------
// A window's session entry keeps its tabs as one flat list (what 1.1 and 1.2 read, so going back loses nothing) and,
// next to it, its projects: { name, root, accent, tabs: [indexes into that list], active: index of its shown tab }.
// An entry saved before projects existed is grouped here into projects by each tab's folder: the git
// root of the folder, if it is in a repository; else its top-level folder under the projects folder (~/Projects/x);
// else Home (~).
const PROJECTS_ROOT = () => path.join(os.homedir(), 'Projects');
function gitRootOf(dir) {
  try {
    for (let d = dir, i = 0; d && d !== '/' && i < 40; d = path.dirname(d), i++) if (fs.existsSync(path.join(d, '.git'))) return d === os.homedir() ? '' : d;
  } catch {}
  return '';
}
function projectRootOf(dir, projectsRoot = PROJECTS_ROOT()) {
  if (!dir || typeof dir !== 'string') return os.homedir();
  const git = gitRootOf(dir);
  if (git) return git;
  if (dir.startsWith(projectsRoot + '/')) return path.join(projectsRoot, dir.slice(projectsRoot.length + 1).split('/')[0]);
  return os.homedir();
}
function projectNameFor(root) {
  if (!root || root === os.homedir()) return 'Home';
  return path.basename(root) || root;
}
function withProjects(snap, projectsRoot) {
  const n = snap.tabs.length;
  if (Array.isArray(snap.projects) && snap.projects.length) return snap; // already has them (checked in the renderer)
  const groups = new Map(); // root -> [tab indexes], in order of first appearance
  snap.tabs.forEach((t, i) => {
    const roots = (Array.isArray(t && t.panes) ? t.panes : []).map((p) => projectRootOf(p && p.cwd, projectsRoot));
    const count = {};
    roots.forEach((r) => { count[r] = (count[r] || 0) + 1; });
    const root = roots.sort((a, b) => count[b] - count[a])[0] || os.homedir(); // the folder most of its panes are in
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(i);
  });
  const used = new Set();
  const active = Number.isInteger(snap.active) && snap.active >= 0 && snap.active < n ? snap.active : 0;
  const projects = [...groups].map(([root, idx], k) => {
    let name = projectNameFor(root);
    for (let j = 2; used.has(name); j++) name = `${projectNameFor(root)} ${j}`;
    used.add(name);
    return { name, root, accent: (k % 7) + 1, tabs: idx, active: idx.includes(active) ? active : idx[0] };
  });
  // migrated: the renderer tells the person once where their tabs went (only if there is more than one project)
  return { ...snap, v: 2, projects, activeProject: Math.max(0, projects.findIndex((p) => p.tabs.includes(active))), migrated: true };
}
function writeSession() {
  if (NO_SESSION) return;
  const windows = [...winSessions.values()].sort((a, b) => a.order - b.order).map((x) => x.snap).filter(Boolean);
  try {
    const tmp = sessionFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, windows }), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600); // only this user may read it: it names folders and commands
    fs.renameSync(tmp, sessionFile());
  } catch (err) { console.error('session save:', err.message); }
}
ipcMain.handle('session:load', (e) => {
  const s = !NO_SESSION && winSessions.get(e.sender.id);
  if (!s) return null;
  return trustStore ? trustStore.check(s.snap, [...winSessions.values()].map((x) => x.snap)) : s.snap; // trust.js
});
ipcMain.on('session:save', (e, snap) => {
  if (NO_SESSION || e.sender.isDestroyed()) return;
  const s = winSessions.get(e.sender.id);
  if (!s) return; // a late save from a window that has been closed
  s.snap = snap && typeof snap === 'object' ? snap : null;
  writeSession();
  if (trustStore) trustStore.record([...winSessions.values()].map((x) => x.snap));
  journalSoon();
});

// ---------- The journal: where every pane and agent is, kept for the next launch ----------
// <userData>/journal.json (mode 0600, written atomically like session.json). control.js gathers the facts and finds each
// agent's own conversation id (journal.js has the rules and how reliable each is); this part owns the timing, the file
// and the previous run's record. It is written when something changed and at least every 5 s while an agent runs, and
// marked "quit" at a normal quit; a kill, a crash or a reboot leaves it unmarked, which is how the next launch knows.
const journalFile = () => path.join(app.getPath('userData'), 'journal.json');
const JOURNAL_EVERY = Math.max(200, Number(process.env.GRIDTERM_JOURNAL_MS) || 4000); // GRIDTERM_JOURNAL_MS: test hook
let journalPrev = null; // the record from the run before, as it was at launch (jr.previousOf)
let journalLast = null; // the record last written
let journalLastAt = 0;
let journalHold = true; // nothing is written until the windows have restored their panes (or 20 s have passed)
let journalOff = false; // set at quit: the final record has been written, so nothing else may overwrite it
let journalBusy = false;
let journalSoonTimer = null;
const journalWaiting = new Set(); // windows (webContents ids) still restoring
function journalStart(windowCount) {
  if (NO_SESSION) return;
  journalPrev = jr.previousOf(jr.readDoc(journalFile()));
  if (journalPrev) reservedIds = new Set(Object.values(journalPrev.panes).map((e) => e.id).filter(Boolean));
  if (!journalPrev || !windowCount) journalHold = false;
  setTimeout(() => { journalHold = false; }, 20000).unref();
  setInterval(journalTick, JOURNAL_EVERY).unref();
}
async function journalTick() {
  if (NO_SESSION || journalOff || journalHold || journalBusy || !controlServer || quitting || !BrowserWindow.getAllWindows().length) return;
  journalBusy = true;
  try {
    const doc = await controlServer.journal.snapshot();
    if (journalOff || quitting) return;
    const strip = (d) => JSON.stringify({ ...d, savedAt: 0 }, (k, v) => (k === 'since' || k === 'seenAt' ? undefined : v));
    const agents = Object.values(doc.panes).some((e) => e.agentRunning);
    if (!journalLast || strip(doc) !== strip(journalLast) || (agents && Date.now() - journalLastAt > 5000)) {
      jr.writeFileAtomic(journalFile(), JSON.stringify(doc));
      journalLast = doc; journalLastAt = Date.now();
    }
  } catch (err) { console.error('journal:', err.message); } finally { journalBusy = false; }
}
const journalSoon = () => { if (!journalSoonTimer) journalSoonTimer = setTimeout(() => { journalSoonTimer = null; journalTick(); }, 300); };
// At a normal quit: the last record, marked. (A kill, a crash or a reboot never gets here, and that is the point.)
function journalFinish() {
  if (NO_SESSION || journalOff) return;
  journalOff = true;
  if (!journalLast || journalHold) return;
  try { jr.writeFileAtomic(journalFile(), JSON.stringify({ ...journalLast, savedAt: Date.now(), closed: 'quit' })); } catch (err) { console.error('journal:', err.message); }
}
ipcMain.handle('journal:previous', () => {
  if (!journalPrev) return null;
  const panes = {};
  for (const [jid, e] of Object.entries(journalPrev.panes)) panes[jid] = { id: e.id, name: e.name, resume: e.resume, unread: e.unread.length };
  return { closed: journalPrev.closed, savedAt: journalPrev.savedAt, panes };
});
// A window has restored its panes: jid -> pane id. The previous record's messages, driver links and reply tokens come back.
ipcMain.on('journal:restored', (e, map) => {
  if (journalPrev && controlServer && map && typeof map === 'object') {
    const ok = {};
    for (const [jid, id] of Object.entries(map)) { const r = panes.get(id); if (jr.JID.test(jid) && Number.isInteger(id) && r && r.wc === e.sender) ok[jid] = id; }
    try { controlServer.journal.restore(journalPrev, ok); } catch (err) { console.error('journal restore:', err.message); }
  }
  journalWaiting.delete(e.sender.id);
  if (!journalWaiting.size) { journalHold = false; journalSoon(); }
});
ipcMain.on('journal:dismiss', (_e, jid) => { if (controlServer && jr.JID.test(jid)) { controlServer.journal.dismiss(jid); journalSoon(); } });

// ---------- Saved tabs: named tab setups the person can open again ----------
// { v: 1, tabs: { <name>: { name, savedAt, cols, panes: [{ cwd, name, accent, cmd }] } } } in saved-tabs.json next to
// session.json, mode 0600. A command line that looks like it carries a secret keeps only its program's name (the same
// rule as renderer.js safeCmd, applied again here so nothing from any caller reaches the disk unfiltered).
const SECRETISH = [
  /pass(word|wd)?|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|auth|bearer|cookie/i,
  /(^|\s)(-H|--header)(\s|=|$)/, // any request header
  /\s-p\S/, /\s-u\s*\S+:\S/, /:\/\/[^\s/:@]+:[^\s/@]+@/,
];
function safeCmd(cmd) {
  cmd = String(cmd || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 2000);
  return SECRETISH.some((re) => re.test(cmd)) ? cmd.split(' ')[0] : cmd;
}
// A saved tab's name: what the person typed, trimmed, without control characters; 1 to 60 characters.
function tabSetupName(name) {
  const n = String(name || '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n || n.length > 60) throw new Error('a saved tab needs a name of 1 to 60 characters');
  return n;
}
function cleanSetup(name, setup) {
  const s = setup && typeof setup === 'object' ? setup : {};
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const panesIn = Array.isArray(s.panes) ? s.panes.slice(0, 64).filter((p) => p && typeof p === 'object') : [];
  if (!panesIn.length) throw new Error('that tab has no panes to save');
  return {
    name, savedAt: Date.now(), cols: Number.isInteger(s.cols) && s.cols >= 0 && s.cols <= 8 ? s.cols : 0,
    panes: panesIn.map((p) => ({
      cwd: str(p.cwd, 4096), name: /^[A-Za-z][A-Za-z0-9_.-]{0,23}$/.test(p.name) ? p.name : '',
      accent: Number.isInteger(p.accent) && p.accent >= 0 && p.accent < 16 ? p.accent : 0, cmd: safeCmd(str(p.cmd, 4000)),
    })),
  };
}
// file(): where they are kept (a function, so the self-test can use a scratch file).
function makeSavedTabs(file) {
  const read = () => {
    // A plain lookup with no inherited keys, so names like "constructor" or "__proto__" are ordinary names.
    try { const raw = JSON.parse(fs.readFileSync(file(), 'utf8')); if (raw && raw.v === 1 && raw.tabs && typeof raw.tabs === 'object') return Object.assign(Object.create(null), raw.tabs); } catch {}
    return Object.create(null);
  };
  const write = (all) => {
    const tmp = file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, tabs: all }), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file());
  };
  return {
    list: () => Object.values(read()).filter((t) => t && Array.isArray(t.panes))
      .map((t) => ({ name: t.name, savedAt: t.savedAt || 0, panes: t.panes.length, folders: [...new Set(t.panes.map((p) => p.cwd))] }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    get: (name) => {
      const t = read()[tabSetupName(name)];
      if (!t) throw new Error(`there is no saved tab named "${name}" (see: runcom tabs --saved)`);
      return cleanSetup(t.name, t); // checked again on the way out: the file may have been edited by hand
    },
    // replace: false refuses to overwrite an existing saved tab ({ exists: true }), so the caller can ask first.
    put: (name, setup, replace) => {
      const n = tabSetupName(name);
      const all = read();
      if (all[n] && !replace) return { ok: false, exists: true, name: n };
      all[n] = cleanSetup(n, setup);
      write(all);
      return { ok: true, name: n, panes: all[n].panes.length };
    },
    remove: (name) => {
      const n = tabSetupName(name);
      const all = read();
      if (!all[n]) return { ok: false, name: n };
      delete all[n];
      write(all);
      return { ok: true, name: n };
    },
  };
}
const savedTabs = makeSavedTabs(() => path.join(app.getPath('userData'), 'saved-tabs.json'));
// Saved projects: { v: 1, projects: { <name>: { name, root, accent, savedAt, tabs: [ <saved tab setup> ] } } } in
// saved-projects.json (mode 0600). Each of its tabs is checked and secret-filtered like a saved tab.
function makeSavedProjects(file) {
  const read = () => {
    try { const raw = JSON.parse(fs.readFileSync(file(), 'utf8')); if (raw && raw.v === 1 && raw.projects && typeof raw.projects === 'object') return Object.assign(Object.create(null), raw.projects); } catch {}
    return Object.create(null);
  };
  const write = (all) => {
    const tmp = file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, projects: all }), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file());
  };
  const clean = (name, s) => {
    const tabsIn = s && Array.isArray(s.tabs) ? s.tabs.slice(0, 64).filter((t) => t && typeof t === 'object' && Array.isArray(t.panes) && t.panes.length) : [];
    if (!tabsIn.length) throw new Error('that project has no tabs to save');
    return {
      name, savedAt: Date.now(), root: typeof s.root === 'string' ? s.root.slice(0, 4096) : '',
      accent: Number.isInteger(s.accent) && s.accent >= 0 && s.accent < 16 ? s.accent : 0,
      tabs: tabsIn.map((t) => ({ ...cleanSetup(String(t.name || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200) || 'tab', t) })),
    };
  };
  return {
    list: () => Object.values(read()).filter((p) => p && Array.isArray(p.tabs))
      .map((p) => ({ name: p.name, root: p.root || '', missing: !!p.root && !fs.existsSync(p.root), savedAt: p.savedAt || 0, tabs: p.tabs.length, panes: p.tabs.reduce((n, t) => n + (t.panes || []).length, 0) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    get: (name) => {
      const p = read()[tabSetupName(name)];
      if (!p) throw new Error(`there is no saved project named "${name}" (see: runcom projects --saved)`);
      return clean(p.name, p);
    },
    put: (name, setup, replace) => {
      const n = tabSetupName(name);
      const all = read();
      if (all[n] && !replace) return { ok: false, exists: true, name: n };
      all[n] = clean(n, setup);
      write(all);
      return { ok: true, name: n, tabs: all[n].tabs.length };
    },
    remove: (name) => {
      const n = tabSetupName(name);
      const all = read();
      if (!all[n]) return { ok: false, name: n };
      delete all[n];
      write(all);
      return { ok: true, name: n };
    },
  };
}
const savedProjects = makeSavedProjects(() => path.join(app.getPath('userData'), 'saved-projects.json'));
const wrapErr = (f) => async (...a) => { try { return await f(...a); } catch (err) { return { ok: false, error: err.message }; } };
ipcMain.handle('tabs:saved-list', wrapErr(() => savedTabs.list()));
ipcMain.handle('tabs:saved-get', wrapErr((_e, name) => ({ ok: true, setup: savedTabs.get(name) })));
ipcMain.handle('tabs:saved-put', wrapErr((_e, name, setup, replace) => savedTabs.put(name, setup, !!replace)));
ipcMain.handle('tabs:saved-delete', wrapErr((_e, name) => savedTabs.remove(name)));
ipcMain.handle('projects:saved-list', wrapErr(() => savedProjects.list()));
ipcMain.handle('projects:saved-get', wrapErr((_e, name) => ({ ok: true, setup: savedProjects.get(name) })));
ipcMain.handle('projects:saved-put', wrapErr((_e, name, setup, replace) => savedProjects.put(name, setup, !!replace)));
ipcMain.handle('projects:saved-delete', wrapErr((_e, name) => savedProjects.remove(name)));

// A small native menu the renderer describes (the tab and pane context menus). Resolves to the id of the item the
// person picked, or null. items: [{ id, label, enabled?, checked?, submenu? } | { type: 'separator' }], two levels at most.
ipcMain.handle('ui:menu', (e, items) => new Promise((resolve) => {
  if (HIDDEN) return resolve(null);
  let done = false;
  const finish = (v) => { if (!done) { done = true; resolve(v); } };
  const build = (list, depth) => (Array.isArray(list) ? list.slice(0, 60) : []).map((it) => {
    if (!it || typeof it !== 'object' || it.type === 'separator') return { type: 'separator' };
    const item = { label: String(it.label || '').slice(0, 80), enabled: it.enabled !== false };
    if (it.checked) { item.type = 'checkbox'; item.checked = true; }
    if (Array.isArray(it.submenu) && depth < 1) item.submenu = build(it.submenu, depth + 1);
    else item.click = () => finish(String(it.id || ''));
    return item;
  });
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return finish(null);
  // The menu closes before a picked item's click handler runs: wait a moment before reporting "nothing picked".
  Menu.buildFromTemplate(build(items, 0)).popup({ window: w, callback: () => setTimeout(() => finish(null), 100) });
}));

// Project › New Project…: a folder picker on the window. Resolves to the folder, or null.
ipcMain.handle('dialog:folder', async (e) => {
  if (HIDDEN) return null;
  const w = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(w, { properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Open as Project' });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});

// A yes/no question in a sheet on the window. Returns true for the confirming button.
const AUTO_CONFIRM = process.env.GRIDTERM_AUTO_CONFIRM; // tests only: "yes" or "no" answers every question without a dialog
ipcMain.handle('confirm', (e, q) => {
  if (AUTO_CONFIRM) return AUTO_CONFIRM === 'yes';
  if (HIDDEN) return hiddenAsk(q && q.message);
  const w = BrowserWindow.fromWebContents(e.sender);
  // Review m2: an async sheet (showMessageBox, not …Sync), so the main process keeps running while it is up: pane output,
  // the control socket and quit signals are not held until the person answers.
  return dialog.showMessageBox(w, {
    type: 'warning', message: q.message, detail: q.detail || '', buttons: [q.button || 'Close', q.cancel || 'Cancel'], defaultId: 1, cancelId: 1,
  }).then((r) => r.response === 0, () => false);
});

// A system notification for a pane; clicking it brings that pane to the front.
ipcMain.on('notify', (e, n) => {
  if (HIDDEN || !Notification.isSupported()) return;
  const wc = e.sender;
  const note = new Notification({ title: n.title, body: n.body || '', silent: !!n.silent });
  note.on('click', () => {
    const w = BrowserWindow.fromWebContents(wc);
    if (w) { w.show(); w.focus(); }
    if (!wc.isDestroyed()) askRenderer(wc, 'focus', { id: n.id }).catch(() => {});
  });
  note.show();
});

// Put `runcom` on the PATH for programs that don't inherit a pane's environment (some agents run their
// commands through a background service). Only the installed app does this, only into ~/.local/bin if that
// folder already exists, and it never replaces a file it didn't write.
// Inside a Runcom pane the launcher hands over to the CLI of the app that pane belongs to ($GRIDTERM_CLI, or the
// bin/ folder next to $GT_RUN for panes of older versions), so it can't shadow a pane's own CLI: a pane of a second
// copy, or of a newer build, keeps its own CLI and its caller credential. Outside a pane it runs this app's CLI.
// (Development copies install only when GRIDTERM_SHIM_DIR names a test folder, never into ~/.local/bin.)
const shq1 = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
function shimBody(mark, exe, cli) {
  return `#!/bin/sh
${mark}: runs the runcom command of the Runcom pane it is called from, else of this app
cli="$GRIDTERM_CLI"
if [ -z "$cli" ] && [ -n "$GT_RUN" ]; then cli="$(dirname "$GT_RUN")/gridterm.js"; fi
if [ -n "$GRIDTERM_EXE" ] && [ -x "$GRIDTERM_EXE" ] && [ -n "$cli" ] && [ -f "$cli" ]; then
  ELECTRON_RUN_AS_NODE=1 exec "$GRIDTERM_EXE" "$cli" "$@"
fi
ELECTRON_RUN_AS_NODE=1 exec ${shq1(exe)} ${shq1(cli)} "$@"
`;
}
// The command names to put on the PATH: package.json "gridterm"."cliNames" (the current name first; "gridterm" stays on
// the list after a rename, so briefs, scripts and project notes written under the old name keep working).
const CLI_NAMES = (() => { try { const n = (require('./package.json').gridterm || {}).cliNames; if (Array.isArray(n) && n.length) return n.filter((x) => /^[a-z][a-z0-9-]*$/.test(x)); } catch {} return ['gridterm']; })(); // rename:keep
function installShim() {
  if (SELFTEST) return; // a selftest (the packaged one included) must never touch the person's ~/.local/bin
  const testDir = !app.isPackaged && process.env.GRIDTERM_SHIM_DIR;
  if (!app.isPackaged && !testDir) return;
  try {
    const dir = testDir || path.join(os.homedir(), '.local', 'bin');
    // 1.1 rewrites any launcher containing its own mark ("# installed by GridTerm") each time it starts, putting back
    // a launcher whose CLI has no pane credential. So 1.2 writes a different mark, which 1.1 leaves alone, and still
    // treats a file with the old mark as a launcher it may replace. Both marks are matching keys: never reword them.
    const mark = '# GridTerm launcher (1.2 or later)'; // rename:keep
    const oldMark = '# installed by GridTerm'; // rename:keep
    const body = shimBody(mark, process.execPath, path.join(BIN_DIR, 'gridterm.js')); // rename:keep
    if (!fs.existsSync(dir)) return;
    for (const name of CLI_NAMES) {
      const file = path.join(dir, name);
      const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (had !== null && !had.includes(mark) && !had.includes(oldMark)) continue; // never replace a file this app didn't write
      if (had === body) continue;
      fs.writeFileSync(file, body, { mode: 0o755 });
    }
  } catch (err) { console.error('runcom launcher:', err.message); }
}

// Is the program in pane `id` reading raw input, or whole lines? (macOS: stty reads the terminal's own flags.) A program that
// reads lines (cooked mode), or has not yet switched its terminal to raw input (an agent that is still starting), gets
// at most 1023 characters of a line and the terminal itself echoes what it was sent, so echo proves nothing about it.
// -> { canon, echo } or null when it cannot be told.
function ttyMode(id) {
  return new Promise((resolve) => {
    const rec = panes.get(id);
    const pid = rec && rec.p && rec.p.pid;
    if (!pid) return resolve(null);
    execFile('/bin/ps', ['-o', 'tty=', '-p', String(pid)], { timeout: 1500 }, (e1, out1) => {
      const tty = String(out1 || '').trim();
      if (e1 || !/^tty[a-z0-9]+$/.test(tty)) return resolve(null);
      execFile('/bin/stty', ['-a', '-f', `/dev/${tty}`], { timeout: 1500 }, (e2, out2) => {
        const m = !e2 && /lflags: (.*)/.exec(String(out2));
        if (!m) return resolve(null);
        const flags = m[1].trim().split(/\s+/);
        resolve({ canon: flags.includes('icanon'), echo: flags.includes('echo') });
      });
    });
  });
}

// ---------- Control server (the `runcom` CLI) ----------
// The renderer owns tabs, pane numbers and the rendered screen, so the server asks it for those.
const asks = new Map(); // request id -> resolve
let askId = 0;
function askRenderer(wc, op, args, timeout = 4000) {
  return new Promise((resolve, reject) => {
    if (wc.isDestroyed()) return reject(new Error('that window is closed'));
    const rid = ++askId;
    const t = setTimeout(() => { asks.delete(rid); reject(new Error('Runcom window did not answer')); }, timeout);
    asks.set(rid, (res) => { clearTimeout(t); res && res.error ? reject(new Error(res.error)) : resolve(res); });
    wc.send('ctl:req', rid, op, args || {});
  });
}
ipcMain.on('ctl:res', (_e, rid, res) => { const f = asks.get(rid); if (f) { asks.delete(rid); f(res); } });

// ---------- File explorer ----------
ipcMain.handle('fs:list', async (_e, dir, showHidden) => {
  try {
    const ents = await fs.promises.readdir(dir, { withFileTypes: true });
    const shown = ents.filter((d) => showHidden || !d.name.startsWith('.'));
    // stat (follows links) for size, date and whether a link points at a folder; lstat if the link is broken
    const items = await Promise.all(shown.map(async (d) => {
      const full = path.join(dir, d.name);
      const link = d.isSymbolicLink();
      let st = null;
      try { st = await fs.promises.stat(full); } catch { try { st = await fs.promises.lstat(full); } catch {} }
      let dirLike = st ? st.isDirectory() : d.isDirectory();
      if (dirLike && /\.app$/.test(d.name)) dirLike = false; // app bundles act like files
      return { name: d.name, dir: dirLike, link, size: st ? st.size : 0, mtime: st ? Math.round(st.mtimeMs) : 0 };
    }));
    items.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return { ok: true, items };
  } catch (err) {
    return { ok: false, error: err.code === 'EACCES' || err.code === 'EPERM' ? 'no permission' : (err.code || err.message) };
  }
});
ipcMain.on('fs:open', (_e, p) => { if (!HIDDEN) shell.openPath(p); });

// Real macOS icons and Quick Look thumbnails. (app.getFileIcon's 'large' size crashes on macOS: never use it.)
ipcMain.handle('fs:icons', async (_e, reqs) => {
  const out = {};
  const one = async (r) => {
    try {
      const img = r.kind === 'thumb'
        ? await nativeImage.createThumbnailFromPath(r.path, { width: r.px || 128, height: r.px || 128 })
        : await app.getFileIcon(r.path, { size: 'normal' });
      out[r.key] = img.isEmpty() ? '' : img.toDataURL({ scaleFactor: r.kind === 'thumb' ? 1 : 2 });
    } catch { out[r.key] = ''; }
  };
  for (let i = 0; i < reqs.length; i += 8) await Promise.all(reqs.slice(i, i + 8).map(one));
  return out;
});
// Right-click menu. File operations run in the renderer's explorer; open/reveal/copy-path run here.
ipcMain.on('fs:menu', async (e, m) => {
  if (HIDDEN) return;
  const act = (a) => () => { if (!e.sender.isDestroyed()) e.sender.send('fs:action', a, m.path, m.isDir); };
  const n = m.count > 1 ? ` ${m.count} Items` : '';
  const canPaste = (await clipboardFiles()).length > 0;
  const k = (accel) => ({ accelerator: accel, registerAccelerator: false });
  const terminal = [
    m.isDir ? { label: 'cd Here in Focused Pane', click: act('cd') } : { label: 'Edit in Focused Pane ($EDITOR)', click: act('edit') },
    { label: m.isDir ? 'New Pane in This Folder' : 'New Pane in Its Folder', click: act('pane') },
  ];
  const items = m.background ? [
    { label: 'New Folder', ...k('CmdOrCtrl+Shift+N'), click: act('newfolder') },
    { label: 'Paste', ...k('CmdOrCtrl+V'), enabled: canPaste, click: act('paste') },
    { type: 'separator' },
    ...terminal,
    { type: 'separator' },
    { label: 'Open in Finder', click: () => shell.openPath(m.path) },
    { label: 'Copy Path', click: () => copyText(m.path) },
  ] : [
    ...terminal,
    { label: `Insert Path${m.count > 1 ? 's' : ''} into Focused Pane`, click: act('insert') },
    { type: 'separator' },
    { label: m.isDir ? 'Open in Finder' : 'Open with Default App', click: () => shell.openPath(m.path) },
    { label: 'Reveal in Finder', click: () => shell.showItemInFolder(m.path) },
    m.split && { label: m.isDir ? 'Show in Other Explorer' : 'Show Its Folder in Other Explorer', click: act('other') },
    m.isDir && { label: 'Show This Folder Only', click: act('root') },
    { type: 'separator' },
    { label: `Copy${n}`, ...k('CmdOrCtrl+C'), click: act('copy') },
    { label: `Cut${n}`, ...k('CmdOrCtrl+X'), click: act('cut') },
    { label: m.isDir ? 'Paste into Folder' : 'Paste', ...k('CmdOrCtrl+V'), enabled: canPaste, click: act('paste') },
    { label: `Duplicate${n}`, click: act('duplicate') },
    { label: 'Rename…', ...k('F2'), enabled: m.count <= 1, click: act('rename') },
    { label: 'New Folder', ...k('CmdOrCtrl+Shift+N'), click: act('newfolder') },
    { label: 'Copy Path', click: () => copyText(m.path) },
    { type: 'separator' },
    { label: `Move${n} to Trash`, ...k('CmdOrCtrl+Backspace'), click: act('trash') },
  ];
  Menu.buildFromTemplate(items.filter(Boolean)).popup({ window: BrowserWindow.fromWebContents(e.sender) });
});

// ---------- File operations ----------
const exists = (p) => fs.promises.lstat(p).then(() => true, () => false);
// Never overwrite: "notes.txt" becomes "notes 2.txt", "src" becomes "src 2" (like Finder's "Keep Both").
async function freeName(dir, name, isFolder) {
  let dst = path.join(dir, name);
  if (!(await exists(dst))) return dst;
  const ext = isFolder ? '' : path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let i = 2; ; i++) { dst = path.join(dir, `${base} ${i}${ext}`); if (!(await exists(dst))) return dst; }
}
const CP = { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false };
const why = (err) => ({ EACCES: 'no permission', EPERM: 'not permitted', ENOENT: 'no longer exists', ENOSPC: 'disk full' }[err.code] || err.code || err.message);

ipcMain.handle('fs:transfer', async (_e, srcs, destDir, mode) => {
  const done = [];
  const errors = [];
  for (const src of srcs) {
    const name = path.basename(src);
    try {
      if (!isDir(destDir)) throw new Error('destination is not a folder');
      if (destDir === src || destDir.startsWith(src + path.sep)) throw new Error("can't put a folder inside itself");
      if (mode === 'move' && path.dirname(src) === destDir) continue; // already there
      const st = await fs.promises.lstat(src);
      const dst = await freeName(destDir, name, st.isDirectory());
      if (mode === 'move') {
        try { await fs.promises.rename(src, dst); } catch (err) {
          if (err.code !== 'EXDEV') throw err;
          await fs.promises.cp(src, dst, CP);   // another disk: copy, then remove the original
          await fs.promises.rm(src, { recursive: true });
        }
      } else {
        await fs.promises.cp(src, dst, CP);
      }
      done.push(dst);
    } catch (err) { errors.push(`${name}: ${why(err)}`); }
  }
  return { done, errors };
});

ipcMain.handle('fs:trash', async (_e, paths) => {
  const done = [];
  const errors = [];
  // A hidden test instance never touches the person's real Trash (shell.trashItem goes to the user's Trash whatever
  // $HOME says): there "move to Trash" moves into a folder of its own user data instead.
  const hiddenTrash = HIDDEN ? path.join(app.getPath('userData'), 'Trash (hidden mode)') : null;
  if (hiddenTrash) { try { fs.mkdirSync(hiddenTrash, { recursive: true }); } catch {} }
  for (const p of paths) {
    try {
      if (hiddenTrash) { const st = await fs.promises.lstat(p); await fs.promises.rename(p, await freeName(hiddenTrash, path.basename(p), st.isDirectory())); }
      else await shell.trashItem(p);
      done.push(p);
    } catch (err) { errors.push(`${path.basename(p)}: ${why(err)}`); }
  }
  return { done, errors };
});

ipcMain.handle('fs:rename', async (_e, src, name) => {
  if (!name || name.includes('/') || name === '.' || name === '..') return { ok: false, error: 'invalid name' };
  const dst = path.join(path.dirname(src), name);
  // Never replace another file. Changing only the letter case is allowed when the "other" name is the same file
  // (a case-insensitive disk); on a case-sensitive disk it is a different file, and rename would overwrite it.
  const [a, b] = await Promise.all([fs.promises.lstat(src).catch(() => null), fs.promises.lstat(dst).catch(() => null)]);
  if (b && dst !== src && !(a && a.ino === b.ino && a.dev === b.dev)) return { ok: false, error: `"${name}" already exists` };
  try { await fs.promises.rename(src, dst); return { ok: true, path: dst }; } catch (err) { return { ok: false, error: why(err) }; }
});

ipcMain.handle('fs:mkdir', async (_e, dir) => {
  try { const p = await freeName(dir, 'untitled folder', true); await fs.promises.mkdir(p); return { ok: true, path: p }; }
  catch (err) { return { ok: false, error: why(err) }; }
});

// Files on the macOS pasteboard (the same way Finder copies them), so copy/paste works both ways.
// Electron's clipboard API can't write file lists, so this talks to NSPasteboard through osascript.
const PB_WRITE = 'function run(argv){ObjC.import("AppKit");const pb=$.NSPasteboard.generalPasteboard;pb.clearContents;'
  + 'const a=$.NSMutableArray.array;argv.forEach(p=>a.addObject($.NSURL.fileURLWithPath(p)));pb.writeObjects(a);return a.count}';
const PB_READ = 'function run(){ObjC.import("AppKit");const pb=$.NSPasteboard.generalPasteboard;'
  + 'const u=pb.readObjectsForClassesOptions($.NSArray.arrayWithObject($.NSURL),$.NSDictionary.dictionaryWithObjectForKey(true,"NSPasteboardURLReadingFileURLsOnlyKey"));'
  + 'const o=[];if(u&&!u.isNil())for(let i=0;i<u.count;i++)o.push(u.objectAtIndex(i).path.js);return JSON.stringify(o)}';
const osa = (script, args = []) => new Promise((resolve) => {
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], { timeout: 5000 }, (err, out) => resolve(err ? null : out.trim()));
});
// Review m3: a hidden instance (tests) never touches the person's pasteboard: it keeps a private one in this process.
const hiddenPasteboard = { files: [], text: '' };
const copyText = (t) => { if (HIDDEN) hiddenPasteboard.text = String(t); else clipboard.writeText(t); };
async function clipboardFiles() {
  if (HIDDEN) return hiddenPasteboard.files.slice();
  try { return JSON.parse((await osa(PB_READ)) || '[]').filter((p) => p.startsWith('/')); } catch { return []; }
}
ipcMain.handle('fs:clip-write', (_e, paths) => {
  const files = paths.filter((p) => p.startsWith('/'));
  if (HIDDEN) { hiddenPasteboard.files = files; return String(files.length); }
  return osa(PB_WRITE, files);
});
ipcMain.handle('fs:clip-read', () => clipboardFiles());

// ---------- First run ----------
// The coding agents on the login shell's PATH, and their versions, for the welcome card. Runs only `command -v` and
// `<agent> --version` (fixed names, nothing from the page), 3 s each, no network.
const FIRST_RUN_AGENTS = ['claude', 'codex', 'opencode'];
const loginShell = (cmd) => new Promise((resolve) => {
  execFile(shellPath(), ['-lc', cmd], { timeout: 3000, env: { ...process.env, PATH: process.env.PATH || '/usr/bin:/bin' } }, (err, out) => resolve(err ? '' : String(out).trim()));
});
ipcMain.handle('agents:detect', () => Promise.all(FIRST_RUN_AGENTS.map(async (name) => {
  const where = (await loginShell(`command -v ${name}`)).split('\n').pop();
  if (!where) return { name, found: false, version: '' };
  const v = (await loginShell(`${name} --version`)).split('\n')[0].slice(0, 80);
  return { name, found: true, version: v };
})));
// The guided demo's scratch folder: the bundled sample project (assets/demo) copied to ~/Runcom Demo, or
// "~/Runcom Demo 2" … if that exists. Source and destination are fixed here; the page only gets the path back.
ipcMain.handle('demo:create', async () => {
  try {
    const dst = await freeName(HIDDEN ? app.getPath('userData') : os.homedir(), 'Runcom Demo', true); // a hidden run never writes into the real home
    await fs.promises.cp(path.join(__dirname, 'assets', 'demo'), dst, CP);
    await fs.promises.chmod(path.join(dst, 'demo-agent'), 0o755).catch(() => {});
    require('./bin/init').setUp(dst); // the demo folder comes set up: no card, and the agent knows
    return { ok: true, path: dst };
  } catch (err) { return { ok: false, error: why(err) }; }
});

ipcMain.on('open-external', (_e, url) => { if (!HIDDEN && /^https?:\/\//.test(url)) shell.openExternal(url); });

// ---------- Menu (Edit menu is required for Cmd+C/V on macOS) ----------
// Edit › Undo / Redo name the last action of the focused window: Undo Move, Undo Merge or Undo Reorder (the renderer
// reports it; only these labels are accepted). The menu is rebuilt when they change.
const undoLabels = { undo: 'Undo Move', redo: 'Redo Move' };
ipcMain.on('menu:undo-labels', (e, l) => {
  if (!win || e.sender !== win.webContents || !l || typeof l !== 'object') return;
  const ok = (v, verb) => (typeof v === 'string' && new RegExp(`^${verb} (Move|Merge|Reorder)$`).test(v) ? v : `${verb} Move`);
  const next = { undo: ok(l.undo, 'Undo'), redo: ok(l.redo, 'Redo') };
  if (next.undo === undoLabels.undo && next.redo === undoLabels.redo) return;
  Object.assign(undoLabels, next);
  buildMenu();
});
// ===== Appearances (appearances/README.md): classic + five designs, one pair of files each in appearances/. =====
// The choice is kept in userData/appearance.json; GRIDTERM_APPEARANCE=<id> forces one for this run without saving it.
const APPEARANCE_IDS = ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']; // the default first (menu and palette order)
const DEFAULT_APPEARANCE = 'void'; // the default appearance (was 'phosphor'): fresh profiles, unknown saved ids, the window before load
const CLASSIC_BG = '#05070a';
// Each new appearance's JSON (name, terminal theme, optional font). Read fresh on every request, so a designer's edit
// shows up on the next switch; a broken file is logged and replaced by a default dark theme.
function appearanceSpec(id) {
  if (id === 'classic') return { id, name: 'Classic' };
  if (!/^[a-z]+$/.test(id)) return { id, name: id, terminal: null }; // appearance files are named in lowercase letters only
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'appearances', `${id}.json`), 'utf8'));
    return { id, name: String(j.name || id), terminal: j.terminal && typeof j.terminal === 'object' ? j.terminal : null,
      fontFamily: typeof j.fontFamily === 'string' ? j.fontFamily : undefined, fontSize: Number(j.fontSize) || undefined, lineHeight: Number(j.lineHeight) || undefined };
  } catch (err) { console.error(`appearances/${id}.json:`, err.message); return { id, name: id, terminal: null }; }
}
let appearanceNow = null;
function appearance() {
  if (appearanceNow) return appearanceNow;
  const forced = process.env.GRIDTERM_APPEARANCE;
  if (APPEARANCE_IDS.includes(forced)) return (appearanceNow = forced); // this run only, never saved
  try { appearanceNow = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'appearance.json'), 'utf8')).appearance; } catch { /* first run */ }
  if (!APPEARANCE_IDS.includes(appearanceNow)) appearanceNow = DEFAULT_APPEARANCE;
  return appearanceNow;
}
const appearanceBg = (id) => (id === 'classic' ? CLASSIC_BG : ((appearanceSpec(id).terminal || {}).background || CLASSIC_BG));
function setAppearance(name) {
  if (!APPEARANCE_IDS.includes(name)) return;
  appearanceNow = name;
  try { fs.writeFileSync(path.join(app.getPath('userData'), 'appearance.json'), JSON.stringify({ appearance: name })); } catch (err) { console.error('appearance:', err.message); }
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    w.setBackgroundColor(appearanceBg(name));
    w.webContents.send('cmd', `appearance-${name}`);
  }
  buildMenu();
}
ipcMain.on('ui:appearance', (_e, name) => { if (name !== appearance()) setAppearance(name); });
ipcMain.handle('ui:appearances', () => ({ current: appearance(), list: APPEARANCE_IDS.map(appearanceSpec) }));

// ---------- Legal: the Help > Legal menu, the About panel and the first-launch notice ----------
// The texts ship inside the app next to LICENSE (Contents/Resources, see scripts/build.js); a development copy reads the repository.
const LEGAL_ITEMS = [
  { id: 'legal-notice', label: 'Legal notice', file: 'LEGAL.md' },
  { id: 'legal-licence', label: 'Licence', file: 'LICENSE' },
  { id: 'legal-third-party', label: 'Third-party notices', file: 'THIRD_PARTY_NOTICES.md', packagedOnly: true }, // written by scripts/build.js
  { id: 'legal-privacy', label: 'Privacy', file: 'PRIVACY.md' },
  { id: 'legal-security', label: 'Security policy', file: 'SECURITY.md' },
];
const legalPath = (file) => path.join(app.isPackaged ? process.resourcesPath : __dirname, file);
function openLegal(file) { if (!HIDDEN && fs.existsSync(legalPath(file))) shell.openPath(legalPath(file)); } // nothing opens in other apps in a hidden run
ipcMain.on('legal:open', () => openLegal('LEGAL.md'));
const noticeGate = control.makeNoticeGate({ file: path.join(os.tmpdir(), 'unset'), ask: async () => false }); // replaced at startup, once userData is known
let notice = noticeGate;
// Shows the notice in the window and resolves true only for "I understand". Escape, closing the window, no window, a timeout
// or an error are all false. Tests: GRIDTERM_AUTO_CONFIRM=yes/no answers it without a window (ignored in a packaged app).
// An agent's command may raise it, but never brings the window to the front more than once a minute (and the control
// server does not ask again for a minute after a "no"); the person choosing Help > Legal always gets it at once.
let lastNoticeFocus = 0;
async function askNotice({ byPerson = false } = {}) {
  if (AUTO_CONFIRM) return AUTO_CONFIRM === 'yes';
  const w = win || BrowserWindow.getAllWindows()[0];
  if (!w || w.isDestroyed()) return false;
  if (!HIDDEN && (byPerson || Date.now() - lastNoticeFocus > 60000)) { lastNoticeFocus = Date.now(); try { w.show(); w.focus(); } catch {} }
  try { return (await askRenderer(w.webContents, 'notice', control.NOTICE, 30 * 60 * 1000)) === true; } catch { return false; }
}
const helpSubmenu = () => [
  { label: 'Welcome to Runcom', click: () => { if (win) win.webContents.send('cmd', 'welcome'); } },
  { label: 'Legal', submenu: [
    ...LEGAL_ITEMS.map((i) => ({ id: i.id, label: i.label, click: () => openLegal(i.file) })),
    { type: 'separator' },
    { id: 'legal-notice-again', label: 'Show the first-launch notice again', click: async () => { if (await askNotice({ byPerson: true })) notice.accept(); } },
  ] },
];

function buildMenu() {
  const send = (cmd) => () => { if (win) win.webContents.send('cmd', cmd); };
  const template = [
    { role: 'appMenu' },
    {
      label: 'Shell',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: send('new-tab') },
        { label: 'New Pane', accelerator: 'CmdOrCtrl+D', click: send('new') },
        { type: 'separator' },
        { label: 'Close Pane', accelerator: 'CmdOrCtrl+W', click: send('close') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+Shift+W', click: send('close-tab') },
        { label: 'Close Other Tabs', click: send('close-other-tabs') },
        { label: 'Rename Tab…', accelerator: 'CmdOrCtrl+Shift+R', click: send('rename-tab') },
        { type: 'separator' },
        { label: 'Save Tab As…', click: send('save-tab') },
        { label: 'Open Saved Tab…', click: send('open-saved-tab') },
        { type: 'separator' },
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: send('next-tab') },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: send('prev-tab') },
        { label: 'Next Tab (alt)', accelerator: 'CmdOrCtrl+Shift+]', click: send('next-tab'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Previous Tab (alt)', accelerator: 'CmdOrCtrl+Shift+[', click: send('prev-tab'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 1', accelerator: 'CmdOrCtrl+1', click: send('tab-1'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 2', accelerator: 'CmdOrCtrl+2', click: send('tab-2'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 3', accelerator: 'CmdOrCtrl+3', click: send('tab-3'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 4', accelerator: 'CmdOrCtrl+4', click: send('tab-4'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 5', accelerator: 'CmdOrCtrl+5', click: send('tab-5'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 6', accelerator: 'CmdOrCtrl+6', click: send('tab-6'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 7', accelerator: 'CmdOrCtrl+7', click: send('tab-7'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 8', accelerator: 'CmdOrCtrl+8', click: send('tab-8'), visible: false, acceleratorWorksWhenHidden: true },
        { label: 'Go to Tab 9', accelerator: 'CmdOrCtrl+9', click: send('tab-9'), visible: false, acceleratorWorksWhenHidden: true },
        { type: 'separator' },
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
      ],
    },
    {
      label: 'Project',
      submenu: [
        { label: 'New Project…', click: send('new-project') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+P', click: send('project') },
        { label: 'Open Saved Project…', click: send('open-saved-project') },
        { type: 'separator' },
        { label: 'Rename Project…', click: send('rename-project') },
        { label: 'Set Up for Agents…', click: send('setup.open') },
        { label: 'Colour', submenu: ['neon', 'cyan', 'purple', 'yellow', 'red', 'blue', 'pink'].map((c, i) => ({ label: c, click: send(`project-accent-${i + 1}`) })) },
        { label: 'Save Project As…', click: send('save-project') },
        { type: 'separator' },
        { label: 'Next Project', accelerator: 'CmdOrCtrl+Alt+]', click: send('next-project') },
        { label: 'Previous Project', accelerator: 'CmdOrCtrl+Alt+[', click: send('prev-project') },
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ label: `Go to Project ${i}`, accelerator: `CmdOrCtrl+Alt+${i}`, click: send(`project-${i}`), visible: false, acceleratorWorksWhenHidden: true })),
        { type: 'separator' },
        { label: 'Close Project…', click: send('close-project') },
        { label: 'Close Other Projects…', click: send('close-other-projects') },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // ⌘Z / ⇧⌘Z: in text boxes, text undo; otherwise the last pane or tab move, but only right after it (the
        // renderer decides). Chosen from the menu with the mouse, they always undo / redo the last move.
        { label: undoLabels.undo, accelerator: 'CmdOrCtrl+Z', click: (_i, _w, ev) => { if (win) win.webContents.send('cmd', ev && ev.triggeredByAccelerator ? 'undo-key' : 'undo-move'); } },
        { label: undoLabels.redo, accelerator: 'Shift+CmdOrCtrl+Z', click: (_i, _w, ev) => { if (win) win.webContents.send('cmd', ev && ev.triggeredByAccelerator ? 'redo-key' : 'redo-move'); } },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: send('find') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Command Palette…', accelerator: 'CmdOrCtrl+Shift+P', click: send('palette') },
        { label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/', click: send('shortcuts') },
        { type: 'separator' },
        { label: 'More Columns', accelerator: 'CmdOrCtrl+]', click: send('cols+') },
        { label: 'Fewer Columns', accelerator: 'CmdOrCtrl+[', click: send('cols-') },
        { label: 'Auto Layout', accelerator: 'CmdOrCtrl+0', click: send('auto') },
        { type: 'separator' },
        { label: 'Toggle File Explorer', accelerator: 'CmdOrCtrl+B', click: send('explorer') },
        { label: 'Show Overview', accelerator: 'CmdOrCtrl+I', click: send('overview') }, // every pane, every tab and project
        { label: 'Second File Explorer', accelerator: 'CmdOrCtrl+Shift+E', click: send('explorer-split') },
        { type: 'separator' },
        { label: 'Zoom Focused Pane', accelerator: 'CmdOrCtrl+Enter', click: send('zoom') },
        { label: 'Next Pane That Needs You', accelerator: 'CmdOrCtrl+J', click: send('next-attention') },
        { label: 'Broadcast to All Panes in Tab', accelerator: 'CmdOrCtrl+Shift+B', click: send('broadcast') },
        { type: 'separator' },
        { label: 'Focus Left', accelerator: 'CmdOrCtrl+Alt+Left', click: send('focus-left') },
        { label: 'Focus Right', accelerator: 'CmdOrCtrl+Alt+Right', click: send('focus-right') },
        { label: 'Focus Up', accelerator: 'CmdOrCtrl+Alt+Up', click: send('focus-up') },
        { label: 'Focus Down', accelerator: 'CmdOrCtrl+Alt+Down', click: send('focus-down') },
        { type: 'separator' },
        { label: 'Agents May Use Any Tile in This Project Without Asking', type: 'checkbox', checked: !!(trustStore && trustHere() && trustStore.has(trustHere())), click: () => trustSwitch(false) },
        { label: 'Never Ask Before Agents Use Tiles (All Projects)', type: 'checkbox', checked: !!(trustStore && trustStore.all()), click: () => trustSwitch(true) },
        { type: 'separator' },
        { label: 'Appearance', submenu: APPEARANCE_IDS.map((k) => ({ label: `${appearanceSpec(k).name}${k === DEFAULT_APPEARANCE ? ' (default)' : ''}`, type: 'radio', checked: appearance() === k, click: () => setAppearance(k) })) }, // appearances/README.md
        { label: 'Next Color Theme', accelerator: 'CmdOrCtrl+Shift+T', click: send('next-theme'), visible: appearance() === 'classic' }, // themes are Classic's
        { label: 'Bigger Text', accelerator: 'CmdOrCtrl+=', click: send('font+') },
        { label: 'Smaller Text', accelerator: 'CmdOrCtrl+-', click: send('font-') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: helpSubmenu() },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// snap: the saved session this window should come back with (from the session file at launch); none for a new window.
// Review m1: the welcome card is for a genuinely fresh profile: the first window of a launch, when the user-data folder
// has no saved session. Any later window (⌘N) is an ordinary window with the usual panes.
let firstWindowMade = false;
function createWindow(snap) {
  const freshProfile = !firstWindowMade && !snap && !fs.existsSync(sessionFile());
  firstWindowMade = true;
  const w = new BrowserWindow({
    ...(HIDDEN && /^\d{3,4}x\d{3,4}$/.test(process.env.GRIDTERM_WIN_SIZE || '') ? { width: Number(process.env.GRIDTERM_WIN_SIZE.split('x')[0]), height: Number(process.env.GRIDTERM_WIN_SIZE.split('x')[1]) } : { width: 1400, height: 900 }), // GRIDTERM_WIN_SIZE=700x600: a hidden test run at another size
    backgroundColor: appearanceBg(appearance()), // follows the appearance (appearances/)
    title: app.isPackaged ? 'Runcom' : 'Runcom (dev)',
    titleBarStyle: 'hiddenInset',
    icon: path.join(__dirname, 'assets/icon.png'),
    show: !HIDDEN,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      ...(HIDDEN ? { backgroundThrottling: false } : {}), // a never-shown window keeps its timers running
    },
  });
  const wc = w.webContents;
  const wcId = wc.id;
  // Every window has its own entry in the session file; a restored window starts with the one it was saved as.
  winSessions.set(wcId, { order: ++sessionOrder, snap: snap || null });
  if (journalPrev && snap) journalWaiting.add(wcId); // the journal waits for this window to restore its panes
  w.loadFile(path.join(__dirname, 'index.html'), { query: { ...(process.env.GRIDTERM_PANES ? { panes: process.env.GRIDTERM_PANES } : {}), home: os.homedir(), dev: app.isPackaged ? '0' : '1', ui: appearance(), ...(freshProfile ? { fresh: '1' } : {}) } }); // ?panes= only when asked for (tests); without it a first run shows the welcome card
  w.on('focus', () => { win = w; buildMenu(); }); // the View menu's tick is this window's project
  // Closing the window (or quitting) ends every program in it, so ask first if any pane has one running.
  // What is running is looked up afresh: the 3-second poll may not have seen a program started a moment ago.
  w.on('close', (e) => {
    if (w.confirmedClose || forceQuit || process.env.GRIDTERM_SHOT) return;
    e.preventDefault();
    if (w.checkingClose) return; // already looking (a second ⌘W, or quitting while it asks)
    w.checkingClose = true;
    panesInfo(wc).catch(() => {}).then(async () => {
      if (w.isDestroyed() || forceQuit) { w.checkingClose = false; return; }
      const running = [...panes.values()].filter((r) => r.wc === wc && r.busy);
      if (running.length) {
        const names = [...new Set(running.map((r) => path.basename((r.cmd || '').split(' ')[0]) || 'a program'))].join(', ');
        // A sheet that doesn't block the main process (showMessageBox, not …Sync): a quit signal that arrives while
        // it is on screen still ends Runcom cleanly (takeQuitSignals); a blocked process could not even see it.
        const ok = AUTO_CONFIRM ? AUTO_CONFIRM === 'yes' : HIDDEN ? hiddenAsk(`${running.length} pane(s) still running: ${names}`) : (await dialog.showMessageBox(w, {
          type: 'warning',
          message: `${running.length === 1 ? 'A pane is' : `${running.length} panes are`} still running something`,
          detail: `Running: ${names}. Closing ends ${running.length === 1 ? 'it' : 'them'}. Your layout and folders are saved and come back next time.`,
          buttons: [quitting ? 'Quit' : 'Close Window', 'Cancel'], defaultId: 1, cancelId: 1,
        })).response === 0;
        w.checkingClose = false;
        if (w.isDestroyed() || forceQuit) return; // a signal ended the quit meanwhile
        if (!ok) { quitting = false; return; }
      } else w.checkingClose = false;
      w.confirmedClose = true;
      if (quitting || BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed()).length <= 1) journalFinish(); // the last window going is a quit: its panes end next
      if (quitting) app.quit(); else w.close();
    });
  });
  // The shells and agents of a window end with it (it asked first, above): none may live on with no window to show
  // them in. A page that reloads or whose renderer dies has lost its panes too, so their programs end as well; after
  // a crash the window reloads and comes back from its saved session.
  // upTo: only panes with an id up to this one (the panes of the page that has just been replaced).
  const endPanes = (upTo = Infinity) => {
    for (const [id, r] of [...panes]) if (r.wc === wc && id <= upTo) { endPty(r.p); ptys.delete(id); panes.delete(id); }
  };
  // Only a navigation that really happens replaces the page. One that is refused (see will-navigate below) still
  // fires did-start-navigation, and in Electron 45 before will-navigate, so nothing is ended there: it only notes
  // which panes belonged to the page at that moment, and did-navigate (the new page committed) ends those.
  let navMark = 0;
  wc.on('did-start-navigation', (e, _url, isInPlace, isMainFrame) => {
    const main = e && e.isMainFrame !== undefined ? e.isMainFrame : isMainFrame;
    const same = e && e.isSameDocument !== undefined ? e.isSameDocument : isInPlace;
    if (main && !same) navMark = nextId - 1;
  });
  wc.on('did-navigate', () => endPanes(navMark));
  wc.on('render-process-gone', (_e, details) => {
    endPanes();
    if (details && details.reason !== 'clean-exit' && !w.isDestroyed() && !quitting) setTimeout(() => { if (!w.isDestroyed()) w.reload(); }, 500);
  });
  w.on('closed', () => {
    endPanes();
    // Closed on purpose while other windows stay open: forget it. Quitting, or closing the last window, keeps it.
    if (!quitting && BrowserWindow.getAllWindows().some((x) => x !== w && !x.isDestroyed())) {
      winSessions.delete(wcId);
      writeSession();
    }
  });
  wc.on('destroyed', () => { if (win === w) win = null; });
  win = w;
  return w;
}

// ---------- Self-test: proves node-pty works under Electron's ABI ----------
// Passes only if every shell really ran a command and exited with 0, before a deadline. The marker is assembled by
// printf from separate words, so it appears in the output but never in the echoed command line: echo alone can't pass.
// Saved tabs, on a scratch file (never the person's own): store, refuse to overwrite unasked, replace, filter
// secrets, keep the file private, list, delete, and refuse bad names.
// Help > Legal: the menu has every item, each file it opens exists (the packaged app ships them next to LICENSE), and the
// first-launch notice is short and has its one button.
function selftestLegal() {
  try {
    const legal = (helpSubmenu().find((i) => i.label === 'Legal') || {}).submenu || [];
    const labels = legal.map((i) => i.label).filter(Boolean);
    const want = [...LEGAL_ITEMS.map((i) => i.label), 'Show the first-launch notice again'];
    const missing = LEGAL_ITEMS.filter((i) => (app.isPackaged || !i.packagedOnly) && !fs.existsSync(legalPath(i.file))).map((i) => i.file);
    const words = control.NOTICE.text.trim().split(/\s+/).length;
    const ok = JSON.stringify(labels) === JSON.stringify(want) && !missing.length && words <= 60 && control.NOTICE.button === 'I understand';
    return ok ? { ok: true } : { ok: false, labels, missing, words };
  } catch (err) { return { ok: false, why: String(err && err.message) }; }
}
function selftestSavedTabs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runcom-selftest-'));
  const file = path.join(dir, 'saved-tabs.json');
  try {
    const st = makeSavedTabs(() => file);
    const setup = { cols: 2, panes: [{ cwd: '/tmp', name: 'api', accent: 2, cmd: 'npm test' }, { cwd: '/var', name: '1bad', cmd: 'mysql -pS3cret db' }] };
    const fail = (why) => ({ ok: false, why });
    if (!st.put('dev setup', setup).ok) return fail('put');
    if (!st.put('dev setup', setup).exists) return fail('overwrite was not refused');
    if (!st.put(' dev  setup ', { panes: [{ cwd: '/' }] }, true).ok || st.get('dev setup').panes.length !== 1) return fail('replace');
    st.put('dev setup', setup, true);
    const got = st.get('dev setup');
    if (got.panes[0].cmd !== 'npm test' || got.panes[0].name !== 'api' || got.panes[0].accent !== 2 || got.cols !== 2) return fail('round trip');
    if (got.panes[1].cmd !== 'mysql' || got.panes[1].name !== '') return fail('secret or name filter');
    if (fs.readFileSync(file, 'utf8').includes('S3cret')) return fail('secret reached the file');
    if ((fs.statSync(file).mode & 0o777) !== 0o600) return fail('file mode is not 0600');
    if (st.list().length !== 1 || st.list()[0].panes !== 2) return fail('list');
    if (!st.remove('dev setup').ok || st.list().length !== 0) return fail('delete');
    for (const bad of ['', '   ', 'x'.repeat(61)]) { try { st.put(bad, setup); return fail(`bad name accepted: "${bad}"`); } catch {} }
    try { st.get('nope'); return fail('missing tab did not fail'); } catch {}
    // names that are also Object.prototype keys are ordinary names
    for (const odd of ['constructor', '__proto__', 'toString']) {
      if (!st.put(odd, setup).ok || st.get(odd).panes.length !== 2 || !st.remove(odd).ok) return fail(`the name "${odd}" did not store and delete`);
    }
    if (st.remove('hasOwnProperty').ok || st.list().length) return fail('deleted a tab that never existed');
    if (safeCmd('curl -H X-Auth:abc123zz https://x') !== 'curl') return fail('a header value was not filtered');
    return { ok: true };
  } catch (err) { return { ok: false, why: err.message }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Projects without a window: a 1.1/1.2 session is grouped into projects by folder with nothing lost, an entry that
// already has projects is left alone, and saved projects store, refuse an unasked overwrite, filter and delete.
function selftestProjects() {
  const fail = (why) => ({ ok: false, why });
  const root = '/Users/x/Projects';
  const p = (cwd, cmd = '') => ({ cwd, accent: 0, name: '', cmd });
  const old = { v: 1, active: 2, tabs: [
    { name: 'api', panes: [p(`${root}/shop/api`), p(`${root}/shop`), p('/tmp')] },
    { name: 'notes', panes: [p('/Users/x/notes')] },
    { name: 'web', panes: [p(`${root}/shop/web`, 'npm run dev')] },
    { name: 'blog', panes: [p(`${root}/blog`), p(`${root}/blog/posts`)] },
  ] };
  const m = withProjects(old, root);
  if (m.tabs !== old.tabs) return fail('migration changed the tab list');
  const names = m.projects.map((x) => `${x.name}:${x.tabs.join('+')}`).join(' ');
  if (names !== 'shop:0+2 Home:1 blog:3') return fail(`grouping: ${names}`);
  if (m.projects[0].root !== `${root}/shop` || m.activeProject !== 0 || m.projects[0].active !== 2) return fail('root or active project');
  if (new Set(m.projects.map((x) => x.accent)).size !== 3) return fail('colours');
  const all = m.projects.flatMap((x) => x.tabs).sort();
  if (all.join() !== '0,1,2,3') return fail('a tab was lost or doubled');
  if (withProjects(m, root) !== m) return fail('an entry with projects was regrouped');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runcom-selftest-'));
  const file = path.join(dir, 'saved-projects.json');
  try {
    const st = makeSavedProjects(() => file);
    const setup = { root: `${root}/shop`, accent: 3, tabs: [{ name: 'api', cols: 2, panes: [p('/tmp', 'npm test'), p('/var', 'psql postgres://me:S3cret@db')] }, { name: 'empty', panes: [] }] };
    if (!st.put('shop', setup).ok || !st.put('shop', setup).exists || !st.put('shop', setup, true).ok) return fail('saved project put/replace');
    const got = st.get('shop');
    if (got.tabs.length !== 1 || got.tabs[0].name !== 'api' || got.root !== `${root}/shop` || got.accent !== 3) return fail('saved project round trip');
    if (got.tabs[0].panes[1].cmd !== 'psql' || fs.readFileSync(file, 'utf8').includes('S3cret')) return fail('saved project secret filter');
    if ((fs.statSync(file).mode & 0o777) !== 0o600) return fail('saved-projects.json is not 0600');
    if (st.list()[0].panes !== 2 || !st.remove('shop').ok || st.list().length) return fail('saved project list/delete');
    try { st.put('bad', { tabs: [] }); return fail('a project without tabs was saved'); } catch {}
  } catch (err) { return fail(err.message); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return { ok: true };
}
function runSelftest() {
  const N = 4;
  const limit = Number(process.env.GRIDTERM_SELFTEST_TIMEOUT) || 20000;
  const results = {};
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    for (let i = 1; i <= N; i++) if (!results[i]) results[i] = { ok: false, why: `no exit within ${limit / 1000}s` };
    results['saved-tabs'] = selftestSavedTabs();
    results.projects = selftestProjects();
    results.legal = selftestLegal();
    console.log('SELFTEST', JSON.stringify(results));
    const pass = Object.values(results).every((r) => r.ok);
    if (!pass) console.error('SELFTEST FAILED');
    endAllPtys().then(() => app.exit(pass ? 0 : 1)); // app.exit only once no pty exit report can still arrive
  };
  const deadline = setTimeout(finish, limit);
  const settle = (i, r) => {
    if (results[i]) return;
    results[i] = r;
    if (Object.keys(results).length === N) finish();
  };
  for (let i = 1; i <= N; i++) {
    let p;
    try { ({ p } = spawnPty(80, 24)); } catch (err) { settle(i, { ok: false, why: `spawn failed: ${err.message}` }); continue; }
    const marker = `GRIDTERM_SELFTEST_${i}_OK`;
    let buf = '';
    p.onData((d) => { buf += d; });
    p.onExit(({ exitCode, signal }) => {
      const ran = buf.includes(marker);
      if (ran && exitCode === 0) return settle(i, { ok: true });
      settle(i, { ok: false, why: `${ran ? 'ran' : 'did not run the command'}; exit code ${exitCode}${signal ? `, signal ${signal}` : ''}` });
    });
    // "exit" with no number exits with printf's status, so a failing command fails the test too.
    setTimeout(() => { try { p.write(`printf '%s_%s_%s\\n' GRIDTERM_SELFTEST ${i} OK; exit\r`); } catch {} }, 500);
  }
}

// ---------- "Don't ask" (trust.js): switched on only here, by the person's menu click or the sheet; the window can only switch it off ----------
let trustStore = null;
const shownProject = new Map(); // webContents id -> { name, root } of the project on screen
const trustHere = () => (win && !win.isDestroyed() ? shownProject.get(win.webContents.id) : null);
function trustChanged() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('trust:changed');
  buildMenu();
}
const TRUST_MEANS = (where) => `Any program in any tile ${where} will be able to read and type into the other tiles there, with no question, until you switch this off${where === 'of this project' ? ' or close the project' : ''}.`;
async function trustSwitch(all) {
  const project = trustHere();
  if (!trustStore || (!all && !project)) return buildMenu();
  const on = all ? !trustStore.all() : !trustStore.has(project);
  if (on && !HIDDEN && win) {
    const r = await dialog.showMessageBox(win, { type: 'warning', message: all ? 'Never ask before agents use tiles?' : `Stop asking in \u201c${project.name}\u201d?`, detail: TRUST_MEANS(all ? 'of Runcom' : 'of this project'), buttons: ['Stop asking', 'Cancel'], defaultId: 1, cancelId: 1 });
    if (r.response !== 0) return buildMenu();
  }
  if (all) trustStore.setAll(on); else trustStore.set(project, on);
}
ipcMain.handle('trust:state', (e, project) => {
  const p = project && typeof project.name === 'string' ? { uid: String(project.uid || ''), name: project.name, root: String(project.root || '') } : null;
  const before = shownProject.get(e.sender.id);
  if (p) shownProject.set(e.sender.id, p);
  if (p && (!before || before.uid !== p.uid || before.name !== p.name || before.root !== p.root)) setImmediate(buildMenu);
  return { all: !!trustStore && trustStore.all(), project: !!trustStore && !!p && trustStore.has(p) };
});
ipcMain.on('trust:off', (e) => {
  const p = shownProject.get(e.sender.id);
  if (!trustStore) return;
  if (trustStore.all()) trustStore.setAll(false);
  if (p && trustStore.has(p)) trustStore.set(p, false);
});

// The person's answer when one pane wants to drive a pane it did not create (see consent in control.js).
// q: { message, detail, checkbox }. Resolves to { ok, checked }. Not modal for the app: other panes keep working.
async function askConsent(wc, q) {
  const auto = !app.isPackaged && process.env.GRIDTERM_AUTO_CONFIRM;
  if (auto) { // tests: answer without a dialog, and log the question. "hold": never answer (until withdrawn);
    // "slow": answer yes after 3 s (unless withdrawn first)
    console.log('CONSENT', auto, JSON.stringify(q.message));
    if (auto === 'hold' || auto === 'slow') {
      await new Promise((done) => {
        if (q.signal) q.signal.addEventListener('abort', done);
        if (auto === 'slow') setTimeout(done, 3000);
      });
      if (q.signal && q.signal.aborted) { console.log('CONSENT withdrawn'); return { ok: false, checked: false }; }
      return { ok: true, checked: false };
    }
    if (auto === 'always') return { ok: true, checked: false, always: !!q.always };
    return { ok: auto === 'yes', checked: auto === 'yes' && !!q.checkbox };
  }
  if (HIDDEN) return { ok: hiddenAsk(q.message), checked: false };
  const w = (wc && !wc.isDestroyed() && BrowserWindow.fromWebContents(wc)) || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (!w) return { ok: false, checked: false };
  if (!w.isFocused() && process.platform === 'darwin') app.dock.bounce('informational');
  const sheet = {
    type: 'question', message: q.message, detail: q.detail || '', buttons: Array.isArray(q.buttons) && q.buttons.length === 2 ? q.buttons.map(String) : ['Allow', "Don't Allow"], defaultId: 1, cancelId: 1, // the second button is the safe one: Return and Esc press it
    ...(q.checkbox ? { checkboxLabel: q.checkbox, checkboxChecked: false } : {}),
    ...(q.signal ? { signal: q.signal } : {}), // closes the sheet if the asking command has gone
  };
  if (q.always) sheet.buttons = [...sheet.buttons, String(q.always)]; // third, never the default: allow and stop asking in this project
  const r = await dialog.showMessageBox(w, sheet);
  if (q.always && r.response === 2) { return { ok: true, checked: false, always: true }; }
  return { ok: r.response === 0, checked: !!r.checkboxChecked };
}

// Links never open inside Runcom: a page loaded in an app window would get the preload's access to every pane.
// http(s) links go to the default browser; every other new window and every navigation away from the app is refused.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (!HIDDEN && /^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const appPage = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
  wc.on('will-navigate', (ev, url) => { if (url.split(/[?#]/)[0] !== appPage) ev.preventDefault(); });
  if (app.isPackaged) wc.on('devtools-opened', () => wc.closeDevTools());
});

app.whenReady().then(async () => {
  if (!SINGLE) return;
  if (HIDDEN && process.platform === 'darwin') { try { app.setActivationPolicy('prohibited'); } catch {} try { app.dock.hide(); } catch {} } // again, now that the app is up
  if (SELFTEST) return runSelftest();
  if (await otherCopyRunning()) {
    console.log('OTHER-COPY-RUNNING exiting: a copy that predates the lock is running on this data folder');
    if (!HIDDEN) await dialog.showMessageBox({ type: 'warning', message: OTHER_COPY_MSG, detail: OTHER_COPY_DETAIL, buttons: ['OK'] });
    app.exit(0); return;
  }
  if (process.platform === 'darwin' && !app.isPackaged && !HIDDEN) app.dock.setIcon(path.join(__dirname, 'assets/icon.png'));
  app.setAboutPanelOptions({
    applicationName: app.getName(), applicationVersion: app.getVersion(), copyright: 'Copyright (c) 2026 venk-hub. Apache License 2.0.',
    credits: 'Runcom is free software under the Apache License, Version 2.0. It comes with no warranty (sections 7 and 8 of the licence). You use it at your own risk, and agents you run can act as you. Not a security product. Not affiliated with or endorsed by Anthropic, OpenAI, Apple or any agent vendor. Runcom was first published as GridTerm (versions 1.0 to 1.2). It is not affiliated with gridterm.com or its owner. Runcom collects no data. See Help > Legal.',
  });
  notice = control.makeNoticeGate({ file: path.join(app.getPath('userData'), 'notice.json'), ask: askNotice, ...(!app.isPackaged && Number(process.env.GRIDTERM_NOTICE_HOLD_MS) >= 0 && process.env.GRIDTERM_NOTICE_HOLD_MS !== '' ? { holdMs: Number(process.env.GRIDTERM_NOTICE_HOLD_MS) } : {}) }); // GRIDTERM_NOTICE_HOLD_MS: shortens the one-minute hold in development copies (tests)
  buildMenu();
  sockPath = path.join(app.getPath('userData'), `control-${process.pid}.sock`);
  const shellName = path.basename(shellPath());
  try {
    const features = featureHost.init({ ipcMain, panes, askRenderer, userData: () => app.getPath('userData'), windows: () => BrowserWindow.getAllWindows(), control: () => controlServer, previousJournal: () => journalPrev });
    // sealed with a Keychain key in the signed app; a development copy keeps it as plain text
    const sealed = app.isPackaged ? { seal: (t) => safeStorage.encryptString(t), unseal: (b) => safeStorage.decryptString(b) } : {};
    trustStore = createTrust({ file: path.join(app.getPath('userData'), 'trust.json'), ...sealed, onChange: () => setImmediate(trustChanged) });
    controlServer = control.start({ trust: trustStore, sockPath, panes, ask: askRenderer, shellName, cwdOf, consent: askConsent, savedTabs, savedProjects, safeCmd, branchOf: gitBranch, notice, ttyMode, shortCommand, features, sharedDrop: !process.env.GRIDTERM_USER_DATA && !process.env.GRIDTERM_APP_DATA });
  } catch (err) { console.error('control server:', err.message); sockPath = null; }
  installShim();
  // Every window that was open last time comes back with its own tabs; `w` is the first of them.
  const saved = NO_SESSION ? [] : readSession();
  journalStart(saved.length);
  const w = createWindow(saved[0]);
  saved.slice(1).forEach((s) => createWindow(s));
  // Debug hook: GRIDTERM_SHOT=/path.png captures the window after startup, then quits.
  if (process.env.GRIDTERM_SHOT) {
    if (!process.env.GRIDTERM_JS) setTimeout(() => {
      for (const p of ptys.values()) p.write('echo "hello from $$"\r');
    }, 2500);
    if (process.env.GRIDTERM_JS) runWhenReady(w, () => w.webContents.executeJavaScript(process.env.GRIDTERM_JS).then((v) => { if (v !== undefined) console.log('JS', v); }).catch((e) => console.log('JSERR', e.message)));
    // A window behind others stops painting; keep it painting so the capture is of the current frame.
    w.webContents.setBackgroundThrottling(false);
    setTimeout(async () => {
      w.webContents.invalidate();
      await new Promise((r) => setTimeout(r, 300));
      const img = await w.webContents.capturePage();
      require('fs').writeFileSync(process.env.GRIDTERM_SHOT, img.toPNG());
      app.quit();
    }, Number(process.env.GRIDTERM_SHOT_DELAY) || 4500);
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// The test hook's script starts as soon as the window is up and every shell has drawn its prompt, and after 3.2 s at
// the latest (a first launch with no shells waits that long). A fixed wait cost every test run about 2.5 s.
function runWhenReady(w, run) {
  const t0 = Date.now();
  const ready = "typeof allPanes === 'function' && !!window.features && allPanes().length > 0 && allPanes().every((p) => p.term.buffer.active.cursorX > 0 || p.term.buffer.active.cursorY > 0)";
  const look = async () => {
    let ok = false;
    try { ok = !w.webContents.isLoading() && await w.webContents.executeJavaScript(ready); } catch {}
    if (ok) return setTimeout(run, 500); // the prompt is there; let the window's first look at its panes finish
    if (Date.now() - t0 >= 3200) return run();
    setTimeout(look, 100);
  };
  setTimeout(look, 100);
}
// A hidden instance exists only for the test that started it. If that process goes away without stopping it (killed
// at a time limit, crashed), it quits by itself instead of staying for hours.
if (HIDDEN && !SELFTEST) {
  const startedBy = process.ppid;
  setInterval(() => { if (process.ppid !== startedBy) app.quit(); }, 2000).unref();
}

// Quitting (⌘Q, closing the last window, SIGTERM/SIGINT, the debug hooks) holds the app at will-quit until every
// shell has ended and its exit has been reported, then quits for real: no pty callback can run during teardown.
let ptysEnded = false;
const shutdown = () => { if (controlServer) { controlServer.close(); controlServer = null; } };
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', (e) => {
  if (ptysEnded) return shutdown();
  journalFinish(); // before the shells end: the record says what was running at the quit
  e.preventDefault();
  endAllPtys().then((left) => {
    if (left) console.error(`quit: ${left} shell(s) did not report their exit in time`);
    ptysEnded = true;
    app.quit();
  });
});
app.on('window-all-closed', () => app.quit());
// A plain kill (SIGTERM), Ctrl-C in the terminal that started Runcom (SIGINT) or that terminal closing (SIGHUP)
// quits the same careful way (every shell ended before exit), without asking about running programs: nobody may be
// there to answer. Chromium installs its own handlers for these signals during startup, which replace a listener
// registered earlier, and its handler starts an ordinary quit that does ask. So ours are (re)registered once the app
// is ready, and again a moment later, after Chromium's: removing and adding them re-installs Node's handler on top.
function takeQuitSignals() {
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.removeAllListeners(sig);
    process.on(sig, () => { forceQuit = true; quitting = true; app.quit(); });
  }
}
takeQuitSignals();
app.whenReady().then(() => { takeQuitSignals(); setTimeout(takeQuitSignals, 1000); });
