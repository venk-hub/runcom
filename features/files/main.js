// SPDX-License-Identifier: Apache-2.0
// File viewer, main process. Read-only. Only files inside an open project's folder are read; symlinks are resolved first.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const MAX = 2 * 1024 * 1024;
const LONG_LINE = 10000;
const LIST_MAX = 20000;
const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml' };
const LANG = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', json: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', rb: 'ruby', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', swift: 'swift', c: 'cpp', h: 'cpp', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', m: 'objective-c', cs: 'csharp', php: 'php', sh: 'shell', bash: 'shell', zsh: 'shell',
  html: 'html', htm: 'html', xml: 'xml', svg: 'xml', plist: 'xml', css: 'css', scss: 'scss', less: 'less', md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini',
  sql: 'sql', lua: 'lua', pl: 'perl', r: 'r', dart: 'dart', scala: 'scala', clj: 'clojure', ex: 'elixir', exs: 'elixir', ps1: 'powershell', proto: 'protobuf', graphql: 'graphql', tf: 'hcl' };

const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const under = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// The one safety check. Gives { real, root } or throws with words for the person.
async function resolveInside(file, roots) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('not a file path');
  let real;
  try { real = await fs.promises.realpath(file); } catch (e) { throw Object.assign(new Error(e.code === 'ENOENT' || e.code === 'ELOOP' ? 'This file is not there any more.' : `This file cannot be read (${e.code}).`), { code: e.code }); }
  for (const r of Array.isArray(roots) ? roots : []) {
    if (typeof r !== 'string' || !path.isAbsolute(r)) continue;
    let root;
    try { root = await fs.promises.realpath(r); } catch { continue; }
    if (under(root, real)) return { real, root };
  }
  let link = false; // the file itself, or a folder on the way to it, leads elsewhere
  try { link = (await fs.promises.lstat(file)).isSymbolicLink(); } catch {}
  throw Object.assign(new Error(link ? 'This is a link to a file outside the open projects, so it is not shown.' : 'This file is not in an open project’s folder, so it is not shown.'), { code: 'OUTSIDE' });
}

// Bytes of a regular file of at most MAX. Never blocks on a pipe or a device.
async function readRegular(real) {
  const fh = await fs.promises.open(real, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = await fh.stat();
    if (!st.isFile()) return { st, buf: null };
    if (st.size > MAX) return { st, buf: null };
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < buf.length) { const { bytesRead } = await fh.read(buf, n, buf.length - n, n); if (!bytesRead) break; n += bytesRead; }
    return { st, buf: buf.subarray(0, n) };
  } finally { await fh.close(); }
}

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  if (buf.subarray(0, 8000).includes(0)) return null;
  const s = new TextDecoder('utf-8').decode(buf);
  let bad = 0;
  for (let i = 0; i < Math.min(s.length, 8000); i++) if (s.charCodeAt(i) === 0xfffd) bad++;
  return bad > 80 ? null : s;
}

const longest = (s) => { let max = 0, from = 0; for (;;) { const i = s.indexOf('\n', from); const len = (i < 0 ? s.length : i) - from; if (len > max) max = len; if (i < 0) return max; from = i + 1; } };

// ----- git: only commands that run nothing the repository configures (no status, no diff, no filters) -----
let gitOk;
function hasGit() {
  if (gitOk !== undefined) return gitOk;
  try {
    const where = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim();
    if (where === '/usr/bin/git' && process.platform === 'darwin') execFileSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore' }); // else macOS asks to install tools
    gitOk = true;
  } catch { gitOk = false; }
  return gitOk;
}
function git(cwd, args, max = MAX + 1024) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  env.GIT_OPTIONAL_LOCKS = '0';
  return new Promise((resolve) => execFile('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, env, timeout: 5000, maxBuffer: max, encoding: 'buffer' },
    (err, out) => resolve({ ok: !err, code: err ? err.code : 0, killed: !!(err && err.killed), out })));
}
const lf = (b) => b.toString('latin1').replace(/\r\n/g, '\n');
// { repo, changed, isNew }, and the committed bytes when asked for.
async function gitState(real, buf) {
  const none = { repo: false, changed: false, isNew: false, rev: '' };
  if (!hasGit()) return { state: none, head: null };
  const cwd = path.dirname(real), name = `./${path.basename(real)}`;
  if (!(await git(cwd, ['rev-parse', '--is-inside-work-tree'])).out.toString().startsWith('true')) return { state: none, head: null };
  const rev = await git(cwd, ['rev-parse', '--verify', '-q', `HEAD:${name}`]);
  if (rev.killed) return { state: { ...none, repo: true }, head: null }; // git too slow: say nothing rather than "new"
  if (rev.ok) {
    const id = rev.out.toString().trim();
    const blob = await git(cwd, ['cat-file', 'blob', id]);
    if (blob.ok) return { state: { repo: true, changed: !!buf && lf(blob.out) !== lf(buf), isNew: false, rev: id }, head: blob.out };
    const tooBig = blob.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'; // any other failure: unknown, not "changed"
    return { state: { repo: true, changed: tooBig, isNew: false, rev: id }, head: null };
  }
  const ignored = (await git(cwd, ['check-ignore', '-q', '--', name])).ok;
  return { state: { repo: true, changed: !ignored, isNew: !ignored, rev: '' }, head: null };
}

// What the window gets for one file (files-contract.md describes each field).
async function openFile({ path: asked, roots }) {
  let at;
  try { at = await resolveInside(asked, roots); } catch (e) { return { refused: e.message, code: e.code || '' }; }
  const { real, root } = at;
  let st, buf;
  try {
    st = await fs.promises.stat(real);
    if (st.isFile()) ({ st, buf } = await readRegular(real));
  } catch (e) { return { refused: `This file cannot be read (${e.code || e.message}).`, code: e.code || '' }; }
  const ext = extOf(real);
  const file = { path: real, asked, root, rel: path.relative(root, real) || path.basename(real), name: path.basename(asked), ext, size: st.size, mtime: st.mtimeMs, ino: st.ino,
    kind: 'binary', text: null, dataUrl: null, language: LANG[ext] || 'plaintext', lines: 0, longLine: false, runs: !!(st.mode & 0o111) && st.isFile() || /^(command|tool|app|terminal|workflow|scpt|pkg|dmg)$/.test(ext),
    git: { repo: false, changed: false, isNew: false, rev: '' } };
  if (st.isDirectory()) return { ...file, kind: 'folder' };
  if (!st.isFile()) return { ...file, kind: 'special' };
  if (!buf) return { ...file, kind: 'large' };
  if (IMAGES[ext]) {
    file.kind = 'image';
    file.dataUrl = `data:${IMAGES[ext]};base64,${buf.toString('base64')}`;
    if (ext === 'svg') file.text = decode(buf);
  } else {
    file.text = decode(buf);
    if (file.text !== null) file.kind = ext === 'md' || ext === 'markdown' ? 'markdown' : 'text';
  }
  if (file.text !== null) {
    if (/^#!.*\b(ba|z)?sh\b/.test(file.text) && file.language === 'plaintext') file.language = 'shell';
    file.lines = file.text.split('\n').length;
    file.longLine = longest(file.text) > LONG_LINE;
  }
  file.git = (await gitState(real, buf)).state;
  return file;
}

async function listFiles({ root }) {
  const real = await fs.promises.realpath(root);
  if (hasGit()) {
    const r = await git(real, ['ls-files', '-co', '--exclude-standard', '-z'], 16 << 20);
    if (r.ok) { const all = r.out.toString().split('\0').filter(Boolean); if (all.length) return { root: real, files: all.slice(0, LIST_MAX), capped: all.length > LIST_MAX }; }
  }
  const files = [], queue = [''], until = Date.now() + 3000;
  let capped = false;
  while (queue.length) {
    if (files.length >= LIST_MAX || Date.now() > until) { capped = true; break; }
    const dir = queue.shift();
    let ents;
    try { ents = await fs.promises.readdir(path.join(real, dir), { withFileTypes: true }); } catch { continue; }
    for (const d of ents) {
      const rel = dir ? `${dir}/${d.name}` : d.name;
      if (d.isDirectory()) { if (!['.git', 'node_modules', 'Library', '.Trash'].includes(d.name)) queue.push(rel); }
      else if (files.length < LIST_MAX) files.push(rel);
    }
  }
  return { root: real, files, capped };
}

const hidden = () => process.env.GRIDTERM_HIDDEN === '1' || process.argv.includes('--selftest');

exports.register = (api) => {
  let lastAct = null; // hidden test runs: what would have been done outside the app
  const act = (what, p, fn) => { lastAct = { what, path: p }; if (!hidden()) fn(require('electron')); return { done: true }; };
  api.handle('open', openFile);
  // cheap look for a change on disk
  api.handle('stat', async ({ path: p, roots }) => {
    try { const { real } = await resolveInside(p, roots); const st = await fs.promises.stat(real); return { real, mtime: st.mtimeMs, size: st.size, ino: st.ino }; } catch (e) { return { gone: true, code: e.code || '' }; }
  });
  api.handle('gitState', async ({ path: p, roots }) => {
    const { real } = await resolveInside(p, roots);
    const st = await fs.promises.stat(real);
    if (!st.isFile() || st.size > MAX) return { repo: false, changed: false, isNew: false, rev: '' };
    return (await gitState(real, (await readRegular(real)).buf)).state;
  });
  // the committed text: { text } ('' for a new file), { text: null } when there is none to show
  api.handle('head', async ({ path: p, roots }) => {
    const { real } = await resolveInside(p, roots);
    const { state, head } = await gitState(real, null);
    if (state.isNew) return { text: '' };
    return { text: head && head.length <= MAX ? decode(head) : null };
  });
  // a picture a Markdown file refers to, relative to it, under the same check
  api.handle('asset', async ({ from, rel, roots }) => {
    if (typeof rel !== 'string' || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(rel)) return { dataUrl: null };
    try {
      const base = (await resolveInside(from, roots)).real;
      const { real } = await resolveInside(path.resolve(path.dirname(base), rel), roots);
      const type = IMAGES[extOf(real)];
      const { buf } = type ? await readRegular(real) : { buf: null };
      return { dataUrl: buf ? `data:${type};base64,${buf.toString('base64')}` : null };
    } catch { return { dataUrl: null }; }
  });
  api.handle('list', listFiles);
  api.handle('openDefault', async ({ path: p, roots }) => { const { real } = await resolveInside(p, roots); return act('open', real, (e) => e.shell.openPath(real)); });
  api.handle('reveal', ({ path: p }) => act('reveal', String(p), (e) => e.shell.showItemInFolder(String(p))));
  api.handle('copyPath', ({ path: p }) => act('copy', String(p), (e) => e.clipboard.writeText(String(p))));
  api.handle('lastAct', () => lastAct);
};
exports.resolveInside = resolveInside;
exports.openFile = openFile;
exports.listFiles = listFiles;
