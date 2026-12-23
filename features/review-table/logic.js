// SPDX-License-Identifier: Apache-2.0
// Review (module "review-table"): the rules with no window in them. Which files may be handed in, what counts as a
// secret, and the exact message the lead gets. Used by main.js and by test.js.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_BYTES = 2 << 20;
const MAX_TEXT = 300;

// Control, line-break and direction-override characters never reach the screen or a tile (S-ALL-9, S-K04-5).
const clean = (s, max = MAX_TEXT) => {
  const t = String(s == null ? '' : s).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

const SECRET_NAME = /^(id_(rsa|dsa|ecdsa|ed25519).*|.*_rsa|.*\.(pem|key|p12|pfx|keystore|jks|env|kdbx|ppk)|(credentials?|secrets?)(\.(json|ya?ml|toml|ini|txt|env))?)$/i;
const SECRET_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,})/,
  /(password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|(?:[-_]|\b)token)["']?\s*[:=]\s*["']?(?=[A-Za-z0-9+/_.-]*\d)[A-Za-z0-9+/_.-]{6,}/i,
  /:\/\/[^\s/:@]+:[^\s/@]{3,}@/,
  /\bBearer\s+(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
];
const looksSecret = (text) => SECRET_TEXT.some((re) => re.test(text));

const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
// -> { kind: 'html'|'image'|'diff'|'text'|'none', mime }
function kindOf(name, buf) {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (IMAGES[ext] && buf.length) return { kind: 'image', mime: IMAGES[ext] };
  if (buf.includes(0)) return { kind: 'none', mime: '' };
  if (ext === 'html' || ext === 'htm') return { kind: 'html', mime: 'text/html' };
  if (ext === 'diff' || ext === 'patch') return { kind: 'diff', mime: 'text/plain' };
  return { kind: 'text', mime: 'text/plain' };
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const realOf = (p) => { try { return fs.realpathSync(p); } catch { return ''; } };

// The one check, run at submit and at every later read (S-K04-1, S-K04-2). Throws a sentence for the person.
// -> { real, buf, hash }
function readSafe(root, file, home = os.homedir()) {
  const r = root ? realOf(root) : '';
  if (!r) throw new Error('this pane has no project folder');
  const h = realOf(home) || home;
  if (r === path.parse(r).root || r === h || h.startsWith(r + path.sep)) throw new Error('the project folder is your home folder or above it; open a project folder first');
  const real = realOf(file);
  if (!real) { const e = new Error('there is no such file'); e.code = 'GONE'; throw e; }
  if (!real.startsWith(r + path.sep)) throw new Error('that file is not in the project folder');
  const parts = path.relative(r, real).split(path.sep);
  const given = path.basename(file);
  if (parts.some((p) => p.startsWith('.') && p !== '.runcom') || given.startsWith('.')) throw new Error('dot files and dot folders cannot be submitted');
  if (SECRET_NAME.test(parts[parts.length - 1]) || SECRET_NAME.test(given)) throw new Error('that looks like a key or secret file');
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(real)) throw new Error('that file name has control characters in it');
  if (!fs.statSync(real).isFile()) throw new Error('that is not a regular file'); // before open: a pipe would block
  const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('that is not a regular file');
    if (st.size > MAX_BYTES) throw new Error('that file is too big (over 2 MB)');
    const buf = fs.readFileSync(fd);
    if (buf.length > MAX_BYTES) throw new Error('that file is too big (over 2 MB)');
    if (!buf.includes(0) && looksSecret(buf.toString('utf8'))) throw new Error('that file looks like it holds a password or key');
    return { real, buf, hash: sha(buf) };
  } finally { fs.closeSync(fd); }
}

// What the file on disk is now, compared with what was submitted: 'same' | 'changed' | 'gone' | 'refused'.
function diskState(item, home) {
  try {
    const { hash } = readSafe(item.projectRoot, item.path, home);
    return { state: hash === item.hash ? 'same' : 'changed', hash };
  } catch (e) {
    return e.code === 'GONE' ? { state: 'gone', hash: 'gone' } : { state: 'refused', hash: 'refused', why: e.message };
  }
}

// One value inside the lead's message: one line, and it cannot close its own quote or add a field.
const field = (s) => clean(s).replace(/"/g, "'").replace(/\|/g, '/');
// entries: [{ mark: 'keep'|'back', path, claim, claimSource, note, closed, changed }]
function message(entries) {
  return ['Review decisions from the person:', ...entries.map((e) => {
    let line = `${e.mark === 'keep' ? 'Keep' : 'Ask for changes'} | ${clean(e.path, 1000).replace(/\|/g, '/')} | helper's ${e.claimSource === 'report' ? 'report' : 'claim'}: "${field(e.claim)}"`;
    if (e.mark === 'back') line += ` | note: "${field(e.note)}"`;
    if (e.changed) line += ' | the file has changed since it was submitted';
    if (e.closed) line += ' | pane closed';
    return line;
  })].join('\n');
}

// The result of sendText -> what the marks become.
const outcome = (result) => (['working', 'done', 'blocked', 'error'].includes(result) ? 'sent' : ['typed', 'unconfirmed', 'unreported'].includes(result) ? 'unconfirmed' : 'failed');

module.exports = { MAX_BYTES, MAX_TEXT, clean, looksSecret, kindOf, readSafe, diskState, message, outcome, sha };
