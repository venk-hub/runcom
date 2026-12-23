// SPDX-License-Identifier: Apache-2.0
// Git and journal reading. Owner: data engineer.
// Git only ever reads: no shell, no network, no optional locks, no fsmonitor hook, and every command has a time limit.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const journal = require('../../journal');

const TIMEOUT = 4000;
const MAX_ROOTS = 8;
const MAX_FOLDERS = 40;
const MAX_COMMITS = 50;
const MAX_LOG = 500;
const MAX_STATS = 2000;

// execFile with a hard limit of its own: a grandchild that holds the pipes open must not hold the answer.
function run(file, args, { cwd, timeout = TIMEOUT, env } = {}) {
  return new Promise((resolve) => {
    let child;
    let timer;
    const done = (r) => { clearTimeout(timer); resolve(r); };
    try {
      child = execFile(file, args, { cwd, env, timeout, killSignal: 'SIGKILL', maxBuffer: 4 << 20, encoding: 'utf8' },
        (err, stdout) => done({ ok: !err, out: stdout || '', timedOut: !!(err && err.killed), tooBig: !!(err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') }));
    } catch { return done({ ok: false, out: '', timedOut: false }); }
    timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      for (const s of [child.stdout, child.stderr]) if (s) s.destroy();
      done({ ok: false, out: '', timedOut: true });
    }, timeout + 500);
  });
}

const runnable = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };

// The git to run, or ''. /usr/bin/git is Apple's stand-in: without the command line tools it opens an install dialog,
// so it is never run. `xcode-select -p` says where the real one is.
async function findGit({ platform = process.platform, pathVar = process.env.PATH || '', select = '/usr/bin/xcode-select', timeout = TIMEOUT } = {}) {
  const dirs = [...pathVar.split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin'].filter((d) => path.isAbsolute(d));
  if (platform !== 'darwin') dirs.push('/usr/bin');
  for (const d of dirs) {
    if (platform === 'darwin' && path.resolve(d) === '/usr/bin') continue;
    const f = path.join(d, 'git');
    if (runnable(f)) return f;
  }
  if (platform !== 'darwin') return '';
  const r = await run(select, ['-p'], { timeout });
  const f = r.ok && r.out.trim() ? path.join(r.out.trim(), 'usr', 'bin', 'git') : '';
  return f && f !== '/usr/bin/git' && runnable(f) ? f : '';
}

function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_EXTERNAL_DIFF']) delete env[k];
  return env;
}
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false'];

// One repository: commits since `since` (with what each touched), and uncommitted files changed after it.
async function readRepo(git, root, { since, timeout, maxLog, problems }) {
  const call = (...args) => run(git, [...SAFE, ...args], { cwd: root, timeout, env: gitEnv() });
  const label = path.basename(root) || root;
  const bad = (r) => problems.add(r.timedOut ? `Git did not answer in time in ${label}: some changes there may be missing.` : `Git could not read ${label}: some changes there may be missing.`);
  const repo = { root, label, branch: '', commits: [], loose: [], cut: false }; // loose: not committed

  const head = await call('rev-parse', '-q', '--verify', 'HEAD');
  if (head.timedOut) bad(head);
  if (head.ok) {
    repo.branch = (await call('branch', '--show-current')).out.trim() || 'detached';
    // Filtered here by commit time: `git log --since` stops at the first older commit, and dates can be out of order.
    const log = await call('log', '-z', '--no-renames', '--name-status', `--max-count=${maxLog}`, '--format=%x01%H%x00%h%x00%ct%x00%s%x00', 'HEAD', '--');
    if (!log.ok) bad(log);
    else {
      const chunks = log.out.split('\x01').slice(1);
      // cut only if the limit was reached while still among recent commits
      if (chunks.length >= maxLog && Number(chunks[chunks.length - 1].split('\0')[2]) * 1000 >= since) repo.cut = true;
      for (const chunk of chunks) {
        const [id, short, ct, subject, ...rest] = chunk.split('\0');
        const at = Number(ct) * 1000;
        if (at < since) continue;
        const touched = rest.filter(Boolean); // status, path, status, path …
        const files = [];
        for (let i = 0; i + 1 < touched.length; i += 2) files.push({ path: touched[i + 1], change: touched[i].trim() === 'D' ? 'deleted' : 'committed', at });
        repo.commits.push({ id, hash: short, subject: journal.redact(subject, 120), at, files });
      }
    }
  }

  const status = await call('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty');
  if (!status.ok) bad(status);
  else {
    const parts = status.out.split('\0');
    let looked = 0;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].length < 4) continue;
      const xy = parts[i].slice(0, 2);
      const file = parts[i].slice(3);
      if (/[RC]/.test(xy)) i++; // the old name follows
      if (file.endsWith('/')) continue; // a repository inside this one
      if (xy.includes('D')) { repo.loose.push({ path: file, change: 'deleted', at: 0 }); continue; }
      if (++looked > MAX_STATS) { repo.cut = true; break; }
      let st;
      try { st = fs.lstatSync(path.join(root, file)); } catch { continue; }
      if (st.mtimeMs >= since) repo.loose.push({ path: file, change: 'not committed', at: Math.round(st.mtimeMs) });
    }
  }
  return repo;
}

// What is shown of one repository. seen: commits already listed under an earlier one (worktrees share history).
function listed({ root, label, branch, commits, loose, cut }, seen) {
  const own = commits.filter((c) => !seen.has(c.id));
  for (const c of own) seen.add(c.id);
  const files = new Map(); // path -> the newest thing that happened to it; not committed wins
  for (const c of own) for (const f of c.files) if (!files.has(f.path)) files.set(f.path, f);
  for (const f of loose) files.set(f.path, f);
  return {
    root, label, branch, commits: own.slice(0, MAX_COMMITS).map(({ hash, subject, at }) => ({ hash, subject, at })),
    files: [...files.values()].sort((a, b) => b.at - a.at), total: files.size, cut: cut || own.length > MAX_COMMITS,
  };
}

// folders: the project root first, then tile folders (worktrees). -> { repos, problems: [string] }
async function collectFiles({ folders, projectRoot, since, git, timeout = TIMEOUT, maxLog = MAX_LOG }) {
  const problems = new Set();
  const out = () => ({ repos, problems: [...problems] });
  let repos = [];
  const dirs = [...new Set(folders.filter((d) => d && path.isAbsolute(d)))].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
  if (!dirs.length) return out();
  if (!git) { problems.add('Git is not available (the Apple command line tools are not installed), so changed files are not listed.'); return out(); }
  if (dirs.length > MAX_FOLDERS) { dirs.length = MAX_FOLDERS; problems.add('There are too many folders to look at: changed files in some are not listed.'); }
  const tops = await Promise.all(dirs.map(async (dir) => {
    const r = await run(git, [...SAFE, 'rev-parse', '--show-toplevel'], { cwd: dir, timeout, env: gitEnv() });
    if (r.ok) return r.out.replace(/\n$/, '');
    if (r.timedOut) problems.add(`Git did not answer in time in ${path.basename(dir)}: changed files there are not listed.`);
    else if (dir === projectRoot) problems.add(`${path.basename(dir)} is not a git folder (or git cannot read it), so changed files there are not listed.`);
    return '';
  }));
  const roots = [...new Set(tops.filter(Boolean))];
  if (roots.length > MAX_ROOTS) { roots.length = MAX_ROOTS; problems.add('There are too many repositories to look at: changes in some are not listed.'); }
  const read = await Promise.all(roots.map((root) => readRepo(git, root, { since, timeout, maxLog, problems })));
  const seen = new Set();
  repos = read.map((r) => listed(r, seen));
  return out();
}

// The agent tiles that were still busy when the run before ended. closed: did that run quit, or just stop?
function stoppedTiles(file) {
  const doc = journal.readDoc(file);
  if (!doc) return [];
  const out = [];
  for (const [jid, e] of Object.entries(doc.panes)) {
    const kind = e && e.state && e.state.kind;
    if (!journal.JID.test(jid) || !e.agent || (kind !== 'working' && kind !== 'blocked')) continue;
    out.push({
      jid, pane: Number(e.id) || 0, name: String(e.name || ''), project: String(e.project || ''), tab: String(e.tab || ''), agent: String(e.agent),
      cwd: String(e.cwd || ''), waiting: kind === 'blocked', quit: doc.closed === 'quit', savedAt: Number(doc.savedAt) || 0,
    });
  }
  return out;
}

module.exports = { run, findGit, collectFiles, stoppedTiles, TIMEOUT };
