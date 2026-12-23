// SPDX-License-Identifier: Apache-2.0
// Before and after: keeps the "before" of result files (own copies, then git). Owner: the keeper part.
// See w1/proof-contract.md. Plain Node: the store folder and the clock are passed in.
// Project folders are untrusted: no links are followed, every read is bounded, and git is only asked for raw objects.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');

const KINDS = { '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.svg': 'image', '.html': 'html', '.htm': 'html' };
const SKIP = new Set(['node_modules', '.git', '.venv', '__pycache__']);
const DAY = 24 * 3600 * 1000;
const LIMITS = {
  image: 5 * 1024 * 1024, html: 2 * 1024 * 1024, files: 300, versions: 5, total: 200 * 1024 * 1024,
  deletedMs: 7 * DAY, unwatchedMs: 14 * DAY,
  windowMs: 30000, entries: 20000, depth: 8, named: 50, history: 30, gitMs: 5000,
};
const ID = /^[0-9a-f]{32}$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

const kindOf = (file) => KINDS[path.extname(file).toLowerCase()] || '';
const sha = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');
// git's own name for these bytes, so "same as HEAD" needs no blob to be read. Repos use sha1 or sha256.
const blobIds = (buf) => ['sha1', 'sha256'].map((a) => crypto.createHash(a).update(`blob ${buf.length}\0`).update(buf).digest('hex'));
const sigOf = (st) => `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}:${st.dev}`;
const under = (root, file) => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const relIn = (root, file) => path.relative(root, file).split(path.sep).join('/');

function makeKeeper({ dir, now = Date.now, home = os.homedir(), onChange = () => {}, pollMs = 2000, limits = {} }) {
  const L = { ...LIMITS, ...limits };
  const blobs = path.join(dir, 'blobs');
  const indexFile = path.join(dir, 'index.json');
  const windows = new Map(); // window id -> { roots: real root -> the root as that window gave it, at }
  const watched = new Map(); // the union of all windows' lists
  // a window that has not been heard from is gone, and its list with it
  function union() {
    for (const [win, w] of windows) if (now() - w.at > L.windowMs) windows.delete(win);
    watched.clear();
    for (const w of windows.values()) for (const [real, given] of w.roots) watched.set(real, given);
  }
  let index = null;
  let dirty = false;
  let timer = null;
  let closed = false;
  let tail = Promise.resolve();
  // one thing at a time: the poll and the window's calls share the index
  const serial = (fn) => { const run = tail.then(fn); tail = run.then(() => {}, () => {}); return run; };

  // ----- the store -----
  async function mkdirs() {
    for (const d of [dir, blobs]) { await fsp.mkdir(d, { recursive: true, mode: 0o700 }); await fsp.chmod(d, 0o700); }
  }
  async function load() {
    if (index) return;
    await mkdirs();
    let data = null;
    try { data = JSON.parse(await fsp.readFile(indexFile, 'utf8')); } catch {}
    index = { projects: new Map() };
    const known = new Set();
    for (const [root, p] of Object.entries((data && data.projects) || {})) {
      if (!p || typeof p !== 'object') continue;
      const files = new Map();
      for (const [rel, f] of Object.entries(p.files || {})) {
        if (!f || !Array.isArray(f.versions) || !kindOf(rel) || rel.split('/').some((s) => s === '..' || !s)) continue;
        f.versions = f.versions.filter((v) => v && ID.test(v.id));
        for (const v of f.versions) known.add(v.id);
        files.set(rel, f);
      }
      index.projects.set(root, { since: p.since || 0, markAt: p.markAt || 0, seenAt: p.seenAt || 0, files });
    }
    for (const n of await fsp.readdir(blobs)) if (!known.has(n)) await fsp.rm(path.join(blobs, n), { force: true, recursive: true });
  }
  function touch(p) {
    p.seenAt = now();
    if (p.seenAt - (p.savedAt || 0) > 3600 * 1000) { p.savedAt = p.seenAt; dirty = true; }
  }
  async function save() {
    if (!dirty) return;
    dirty = false;
    const projects = {};
    for (const [root, p] of index.projects) projects[root] = { since: p.since, markAt: p.markAt, seenAt: p.seenAt, files: Object.fromEntries(p.files) };
    const tmp = `${indexFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ version: 1, projects }), { mode: 0o600 });
    await fsp.rename(tmp, indexFile);
  }
  const drop = async (v) => { dirty = true; await fsp.rm(path.join(blobs, v.id), { force: true }); };
  async function dropFile(p, rel) {
    for (const v of p.files.get(rel).versions) await drop(v);
    p.files.delete(rel);
    dirty = true;
  }
  async function cleanup() {
    const t = now();
    for (const [root, p] of index.projects) {
      const stale = !watched.has(root) && t - p.seenAt > L.unwatchedMs;
      for (const [rel, f] of p.files) if (stale || (f.deletedAt && t - f.deletedAt > L.deletedMs)) await dropFile(p, rel);
      if (stale) { index.projects.delete(root); dirty = true; }
    }
  }

  // Which kept copy is "before": the newest not newer than the last mark; with no mark, the oldest.
  function chosen(p, f) {
    if (!p.markAt) return f.versions[0] || null;
    for (let i = f.versions.length - 1; i >= 0; i--) if (f.versions[i].at <= p.markAt) return f.versions[i];
    return null;
  }
  // 200 MB in all, oldest first; a copy that is somebody's "before" goes only when nothing else is left.
  async function trimTotal() {
    const all = [];
    let total = 0;
    for (const p of index.projects.values()) for (const f of p.files.values()) {
      const pin = chosen(p, f);
      for (const v of f.versions) { total += v.size; all.push({ f, v, pinned: v === pin }); }
    }
    all.sort((a, b) => a.pinned - b.pinned || a.v.at - b.v.at);
    for (const { f, v } of all) {
      if (total <= L.total) break;
      f.versions.splice(f.versions.indexOf(v), 1);
      total -= v.size;
      await drop(v);
    }
  }

  // ----- reading a project file -----
  // -> { buf, st } | { big, st } | { gone } | { unstable }
  async function readSafe(root, rel) {
    const file = path.join(root, rel);
    let h;
    try {
      h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch (err) {
      return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err.code) ? { gone: true } : { unstable: true };
    }
    try {
      const st = await h.stat();
      if (!st.isFile()) return { gone: true };
      // a folder on the way may be (or have just become) a link out of the project
      const at = await fsp.realpath(file);
      const there = await fsp.stat(at);
      if (!under(root, at) || there.ino !== st.ino || there.dev !== st.dev) return { gone: true };
      if (st.size > L[kindOf(rel)]) return { big: true, st };
      const buf = Buffer.alloc(st.size + 1);
      let n = 0;
      while (n < buf.length) {
        const { bytesRead } = await h.read(buf, n, buf.length - n, n);
        if (!bytesRead) break;
        n += bytesRead;
      }
      if (n !== st.size || sigOf(await h.stat()) !== sigOf(st) || !n) return { unstable: true }; // empty: being written
      return { buf: buf.subarray(0, n), st };
    } catch {
      return { unstable: true };
    } finally {
      await h.close().catch(() => {});
    }
  }
  const linkOrGone = async (root, rel) => {
    try {
      const file = path.join(root, rel);
      const st = await fsp.lstat(file);
      if (!st.isFile() || !under(root, await fsp.realpath(file))) return { gone: true };
      return { st };
    } catch (err) { return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err.code) ? { gone: true } : { unstable: true }; }
  };

  // Look at one file and keep a copy if its content is new. -> true if it appeared, changed or went.
  async function ingest(root, p, rel, { born, marking }) {
    let f = p.files.get(rel);
    const seen = await linkOrGone(root, rel);
    if (seen.unstable) return false;
    let r = seen;
    if (!seen.gone) {
      if (f && !f.deletedAt && f.sig === sigOf(seen.st)) return false;
      r = await readSafe(root, rel);
      if (r.unstable) return false;
    }
    // after a mark, nothing may count as older than it (the clock can stand still within a millisecond)
    const at = !marking && p.markAt ? Math.max(now(), p.markAt + 1) : now();
    if (r.gone) {
      if (!f || f.deletedAt) return false;
      f.deletedAt = at;
      f.sig = '';
      dirty = true;
      return true;
    }
    const isNew = !f;
    if (isNew) {
      const b = born(r.st);
      f = { versions: [], born: b ? at : 0 };
      p.files.set(rel, f);
    }
    const hash = r.big ? '' : sha('sha256', r.buf);
    const back = !!f.deletedAt;
    const differs = isNew || back || hash !== f.hash || (r.big && f.sig !== sigOf(r.st));
    Object.assign(f, { sig: sigOf(r.st), mtime: r.st.mtimeMs, size: r.st.size, big: !!r.big, hash, oids: r.big ? [] : blobIds(r.buf), deletedAt: 0 });
    dirty = true;
    const last = f.versions[f.versions.length - 1];
    if (!r.big && (!last || last.hash !== hash)) {
      const id = crypto.randomBytes(16).toString('hex');
      await fsp.writeFile(path.join(blobs, id), r.buf, { mode: 0o600, flag: 'wx' });
      f.versions.push({ id, at, hash, size: r.buf.length });
      // 5 a file: the one that is "before" stays
      const pin = chosen(p, f);
      while (f.versions.length > L.versions) await drop(f.versions.splice(f.versions.findIndex((v) => v !== pin), 1)[0]);
    }
    return differs;
  }

  // ----- finding the files -----
  async function walk(root) {
    const found = [];
    let looked = 0;
    let cut = false;
    const queue = [['', 1]]; // breadth first: what is near the top is seen first
    while (queue.length && !cut) {
      const [rel, depth] = queue.shift();
      const full = path.join(root, rel);
      if (full === dir) continue;
      let d;
      try {
        if (rel && (await fsp.lstat(full)).isSymbolicLink()) continue;
        d = await fsp.opendir(full);
        for await (const e of d) {
          if (++looked > L.entries) { cut = true; break; }
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) {
            if (depth < L.depth && !SKIP.has(e.name) && (!e.name.startsWith('.') || e.name === '.runcom')) queue.push([r, depth + 1]);
          } else if (e.isFile() && !e.name.startsWith('.') && kindOf(e.name)) found.push(r);
        }
      } catch {}
    }
    return { found: found.sort(), cut };
  }

  async function scan(root, { named = [], marking = false } = {}) {
    let p = index.projects.get(root);
    const first = !p;
    if (first) { p = { since: now(), markAt: 0, seenAt: now(), files: new Map() }; index.projects.set(root, p); dirty = true; }
    touch(p);
    const { found, cut } = await walk(root);
    const onDisk = new Set(found);
    let live = 0;
    for (const f of p.files.values()) if (!f.deletedAt) live++;
    const notes = [];
    const rels = new Set([...p.files.keys(), ...named]);
    let over = false;
    for (const rel of found) {
      if (rels.has(rel) && !p.files.get(rel)?.deletedAt) continue;
      if (live >= L.files) { over = true; continue; }
      rels.add(rel);
      live++;
    }
    if (over || live > L.files) notes.push(`Only the first ${L.files} files are watched.`);
    if (cut) notes.push('This project is very large, so only part of it is watched.');
    // With a partial view, "not seen before" does not mean new: only a file written since we started counts.
    const born = (st) => !first && (!(cut || over) || st.birthtimeMs >= p.since);
    let changed = false;
    for (const rel of rels) {
      const isNamedOnly = !p.files.has(rel) && !onDisk.has(rel);
      if (await ingest(root, p, rel, { born: isNamedOnly ? () => false : born, marking })) changed = true;
    }
    // deleted files are kept for a while, but not without end
    const gone = [...p.files].filter(([, f]) => f.deletedAt).sort((a, b) => b[1].deletedAt - a[1].deletedAt);
    for (const [rel] of gone.slice(L.files)) await dropFile(p, rel);
    await trimTotal();
    if (changed && !first && watched.has(root)) { try { onChange(watched.get(root)); } catch (err) { console.error('proof:', err.message); } }
    return { p, notes };
  }

  // ----- git: raw objects only, so no filter, hook, fsmonitor or fetch of the project's ever runs -----
  function git(cwd, args, { input, max = 1 << 20 } = {}) {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
    Object.assign(env, { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' });
    const full = ['--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', ...args];
    return new Promise((resolve) => {
      const child = execFile('git', full, { cwd, env, encoding: 'buffer', timeout: L.gitMs, killSignal: 'SIGKILL', maxBuffer: max }, (err, out) => resolve(err ? null : out));
      child.stdin.on('error', () => {});
      child.stdin.end(input || '');
    });
  }
  // The repository a file belongs to (a project may hold several). -> { repo, inRepo } or null
  async function repoOf(root, rel) {
    let d = path.dirname(path.join(root, rel));
    for (let i = 0; i < 40; i++, d = path.dirname(d)) {
      try { await fsp.lstat(path.join(d, '.git')); return { repo: d, inRepo: relIn(d, path.join(root, rel)) }; } catch {}
      if (d === path.dirname(d)) break;
    }
    return null;
  }
  // rel -> { oid, size, repo, inRepo } for every file HEAD has, with one git call a repository
  async function headBlobs(root, rels) {
    const repos = new Map();
    for (const rel of rels) {
      if (/[\r\n]/.test(rel)) continue;
      const r = await repoOf(root, rel);
      if (!r) continue;
      if (!repos.has(r.repo)) repos.set(r.repo, []);
      repos.get(r.repo).push({ rel, inRepo: r.inRepo });
    }
    const out = new Map();
    for (const [repo, list] of repos) {
      const res = await git(repo, ['cat-file', '--batch-check'], { input: list.map((x) => `HEAD:${x.inRepo}\n`).join(''), max: 4 << 20 });
      if (!res) continue;
      const lines = res.toString('utf8').split('\n');
      list.forEach((x, i) => {
        const m = /^([0-9a-f]+) blob (\d+)$/.exec(lines[i] || '');
        if (m) out.set(x.rel, { oid: m[1], size: Number(m[2]), repo, inRepo: x.inRepo });
      });
    }
    return out;
  }
  const blobAt = (repo, commit, inRepo, rel) => git(repo, ['cat-file', 'blob', `${commit}:${inRepo}`], { max: L[kindOf(rel)] });
  const lfsOid = (buf) => (buf && buf.length < 1024 && /^version https:\/\/git-lfs\./.test(buf.toString('latin1')) ? (/^oid sha256:([0-9a-f]{64})$/m.exec(buf.toString('latin1')) || [])[1] || '?' : '');
  // HEAD's version against what is on disk: 'same' | 'differs' | 'none'
  async function against(head, f, rel) {
    if (!head) return 'none';
    if (!f.deletedAt && f.oids && f.oids.includes(head.oid)) return 'same';
    if (head.size > L[kindOf(rel)]) return 'none';
    if (head.size < 1024) { // a git-lfs pointer is not a picture
      const oid = lfsOid(await blobAt(head.repo, 'HEAD', head.inRepo, rel));
      if (oid) return !f.deletedAt && oid === f.hash ? 'same' : 'none';
    }
    return 'differs';
  }
  // Earlier committed versions that differ from the file, newest first.
  async function history(root, rel, f, max) {
    const r = !/[\r\n]/.test(rel) && await repoOf(root, rel);
    if (!r) return [];
    const res = await git(r.repo, ['rev-list', '--timestamp', `--max-count=${L.history}`, 'HEAD', '--', r.inRepo]);
    if (!res) return [];
    const out = [];
    const seen = new Set();
    for (const line of res.toString('utf8').split('\n')) {
      const [secs, commit] = line.split(' ');
      if (out.length >= max || !COMMIT.test(commit || '')) continue;
      const buf = await blobAt(r.repo, commit, r.inRepo, rel);
      if (!buf || !buf.length || lfsOid(buf)) continue;
      const hash = sha('sha256', buf);
      if ((!f.deletedAt && hash === f.hash) || seen.has(hash)) continue;
      seen.add(hash);
      out.push({ id: `git:${commit}`, at: Number(secs) * 1000, from: 'git', hash, commit, ...r });
    }
    return out;
  }

  // ----- what changed -----
  const copyRef = (v) => v && { ...v, from: 'copy' };
  const headRef = (head) => ({ id: 'git:HEAD', from: 'git', commit: 'HEAD', repo: head.repo, inRepo: head.inRepo });
  async function commitTime(ref, seen = new Map()) {
    const key = `${ref.repo}\0${ref.commit}`;
    if (seen.has(key)) return seen.get(key);
    const res = await git(ref.repo, ['rev-list', '--timestamp', '--max-count=1', ref.commit]);
    const at = res ? Number(res.toString('utf8').split(' ')[0]) * 1000 || null : null;
    seen.set(key, at);
    return at;
  }
  // -> { state, before } ; state null: not worth listing (made and removed within this piece of work)
  async function judge(root, p, rel, f, head) {
    const before = chosen(p, f);
    if (f.deletedAt) {
      if (p.markAt && (f.deletedAt <= p.markAt || f.born > p.markAt)) return { state: null, before: null };
      if (before) return { state: 'deleted', before: copyRef(before) };
      return { state: 'deleted', before: (await against(head, f, rel)) === 'differs' ? headRef(head) : null };
    }
    if (f.big) return { state: 'toobig', before: copyRef(before) };
    if (p.markAt && before) return { state: before.hash === f.hash ? 'unchanged' : 'changed', before: copyRef(before) };
    if (!p.markAt) {
      if (before && before.hash !== f.hash) return { state: 'changed', before: copyRef(before) };
      if (f.versions.some((v) => v.hash !== f.hash)) return { state: 'unchanged', before: copyRef(before) };
    }
    const git1 = await against(head, f, rel);
    if (git1 === 'differs') return { state: 'changed', before: headRef(head) };
    if (f.born > p.markAt) return { state: 'new', before: null };
    if (!f.versions.length) {
      const [old] = await history(root, rel, f, 1);
      if (old) return { state: 'changed', before: old };
    }
    if (!p.markAt && before) return { state: 'unchanged', before: copyRef(before) };
    return { state: 'nobefore', before: null };
  }
  async function itemOf(root, rel, f, { state, before }, times) {
    return {
      path: path.join(root, rel), rel, kind: kindOf(rel), state,
      from: before ? before.from : null,
      beforeAt: !before ? null : before.at !== undefined ? before.at : await commitTime(before, times),
      afterAt: f.deletedAt ? null : f.mtime,
    };
  }

  // ----- what the window asks -----
  function watchedRoot(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('not a watched project folder');
    let real = '';
    try { real = fs.realpathSync.native(root); } catch {}
    union();
    if (!watched.has(real)) throw new Error('not a watched project folder');
    return real;
  }
  // A path the window sends -> rel inside root. Throws outside it or for a link. Null: nothing there that we know.
  async function relOf(root, p, file) {
    const bad = () => new Error('that file is not in the project folder');
    if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0')) throw bad();
    let head = path.resolve(file);
    const rest = [path.basename(head)];
    head = path.dirname(head);
    let real = '';
    for (;;) {
      try { real = await fsp.realpath(head); break; } catch {}
      if (head === path.dirname(head)) throw bad();
      rest.unshift(path.basename(head));
      head = path.dirname(head);
    }
    const full = path.join(real, ...rest);
    if (!under(root, full)) throw bad();
    let st = null;
    try { st = await fsp.lstat(full); } catch {}
    if (st && st.isSymbolicLink()) throw bad();
    const rel = relIn(root, full);
    if (!kindOf(rel) || rel.split('/').includes('.git') || (st && !st.isFile())) return null;
    return st || (p && p.files.has(rel)) ? rel : null;
  }

  async function watch({ roots, win } = {}) {
    let homeReal = home;
    try { homeReal = fs.realpathSync.native(home); } catch {}
    const fold = (s) => (process.platform === 'darwin' ? s.toLowerCase() : s);
    const refused = [];
    const next = new Map();
    for (const root of Array.isArray(roots) ? roots.slice(0, 100) : []) {
      const no = (why) => refused.push({ root: String(root), why });
      if (typeof root !== 'string' || !path.isAbsolute(root)) { no('That is not a full folder path.'); continue; }
      let real;
      try {
        real = await fsp.realpath(root);
        if (!(await fsp.stat(real)).isDirectory()) { no('That is not a folder.'); continue; }
      } catch { no('That folder cannot be opened.'); continue; }
      if (real === path.parse(real).root || fold(real) === fold(homeReal) || under(fold(real), fold(homeReal))) { no('Your home folder, or anything above it, is too big to watch.'); continue; }
      next.set(real, root);
    }
    return serial(async () => {
      await load();
      windows.set(String(win ?? ''), { roots: next, at: now() });
      union();
      for (const real of watched.keys()) if (index.projects.has(real)) touch(index.projects.get(real));
      await cleanup();
      for (const real of watched.keys()) if (!index.projects.has(real)) await scan(real); // first sight: copy each file
      await save();
      schedule(pollMs);
      return { ok: true, refused };
    });
  }

  const mark = ({ root } = {}) => serial(async () => {
    await load();
    const real = watchedRoot(root);
    const { p } = await scan(real, { marking: true });
    p.markAt = now();
    dirty = true;
    await save();
    return { at: p.markAt };
  });

  const changes = ({ root, named } = {}) => serial(async () => {
    await load();
    const real = watchedRoot(root);
    const wanted = new Set();
    for (const file of (Array.isArray(named) ? named.slice(0, L.named) : [])) {
      const rel = await relOf(real, index.projects.get(real), file);
      if (rel) wanted.add(rel);
    }
    const { p, notes } = await scan(real, { named: [...wanted] });
    const heads = await headBlobs(real, [...p.files].filter(([, f]) => !f.big).map(([rel]) => rel));
    const rows = [];
    let big = 0;
    for (const [rel, f] of p.files) {
      const j = await judge(real, p, rel, f, heads.get(rel));
      if (!j.state) continue;
      if (j.state === 'toobig') {
        big++;
        if (!wanted.has(rel) && !(f.born || f.mtime > (p.markAt || p.since))) continue;
      } else if (j.state !== 'changed' && j.state !== 'new' && j.state !== 'deleted' && !wanted.has(rel)) continue;
      rows.push({ j, rel, f, order: f.deletedAt || f.mtime });
    }
    if (big) notes.push(`${big === 1 ? 'One file is' : `${big} files are`} too big to keep a copy of.`);
    rows.sort((a, b) => b.order - a.order);
    const items = [];
    const times = new Map();
    for (const r of rows.slice(0, L.files + L.named)) items.push(await itemOf(real, r.rel, r.f, r.j, times));
    await save();
    return { items, notes };
  });

  const pair = ({ root, path: file, versionId } = {}) => serial(async () => {
    await load();
    const real = watchedRoot(root);
    const rel = await relOf(real, index.projects.get(real), file);
    if (!rel) throw new Error('there is no result file there');
    const { p } = await scan(real, { named: [rel] });
    const f = p.files.get(rel);
    if (!f) throw new Error('that file cannot be read yet: try again');
    const head = (await headBlobs(real, [rel])).get(rel);
    const j = await judge(real, p, rel, f, head);
    const earlier = f.versions.filter((v) => f.deletedAt || v.hash !== f.hash).map(copyRef).reverse();
    const have = new Set(earlier.map((v) => v.hash));
    for (const g of await history(real, rel, f, L.versions)) if (!have.has(g.hash)) earlier.push(g);
    earlier.sort((a, b) => b.at - a.at);
    let before = j.before;
    if (versionId !== undefined && versionId !== null) {
      before = earlier.find((v) => v.id === versionId) || (before && before.id === versionId ? before : null);
      if (!before) throw new Error('that earlier version is not there any more');
    }
    // a HEAD "before" is one of the commits listed: use its id, so the list can show which is chosen
    if (before && before.id === 'git:HEAD') {
      const buf = await blobAt(before.repo, 'HEAD', before.inRepo, rel);
      const same = buf && earlier.find((v) => v.hash === sha('sha256', buf));
      before = same || { ...before, at: await commitTime(before) };
    }
    const bytes = async (ref) => {
      try { return ref.from === 'copy' ? await fsp.readFile(path.join(blobs, ref.id)) : await blobAt(ref.repo, ref.commit, ref.inRepo, rel); } catch { return null; }
    };
    let outBefore = null;
    if (before) {
      const buf = await bytes(before);
      if (buf) outBefore = { id: before.id, at: before.at, from: before.from, base64: buf.toString('base64') };
    }
    let after = null;
    if (!f.deletedAt && !f.big) {
      const r = await readSafe(real, rel);
      if (r.buf) after = { at: r.st.mtimeMs, base64: r.buf.toString('base64') };
    }
    let state = j.state || 'deleted';
    if (versionId && outBefore && after) state = outBefore.base64 === after.base64 ? 'unchanged' : 'changed';
    const item = await itemOf(real, rel, f, { state, before });
    await save();
    return { item, before: outBefore, after, versions: earlier.map((v) => ({ id: v.id, at: v.at, from: v.from })) };
  });

  const clear = () => serial(async () => {
    await load();
    await fsp.rm(blobs, { recursive: true, force: true });
    await fsp.rm(indexFile, { force: true });
    index.projects.clear();
    dirty = false;
    await mkdirs();
    return { ok: true };
  });

  const poll = () => serial(async () => {
    await load();
    union();
    for (const root of [...watched.keys()]) {
      try { await scan(root); } catch (err) { console.error('proof:', err.message); }
    }
    await cleanup();
    await save();
  });
  // The next look comes after the last one ends, and later if looking is slow.
  function schedule(ms) {
    if (closed || timer || !pollMs || !watched.size) return;
    timer = setTimeout(async () => {
      const t = Date.now();
      try { await poll(); } catch (err) { console.error('proof:', err.message); }
      timer = null;
      schedule(Math.max(pollMs, (Date.now() - t) * 5));
    }, ms);
    if (timer.unref) timer.unref();
  }
  const close = () => { closed = true; clearTimeout(timer); return tail; };

  return { watch, mark, changes, pair, clear, poll, close };
}

module.exports = { makeKeeper, LIMITS };
