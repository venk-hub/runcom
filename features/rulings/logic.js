// SPDX-License-Identifier: Apache-2.0
// Which questions may be remembered at all (SECURITY-REVIEW S-K02-1, -2, -8). Pure: no files are written here.
// Only a Codex command approval whose command is one plain, read-only command from a short list. If in doubt: no.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { redact } = require('../../journal');

const QUESTION = /Would you like to run the following command\?/i;
const CHOICE = /^\s*(?:[›❯>]\s*)?([1-3])\.\s+(Yes|No)\b/;
const HINT = /^\s*Press enter to /i;
// Never a plain file name or pattern we are prepared to have read again unattended.
const SECRET = /\.env|\.ssh|\.aws|\.npmrc|\.netrc|\.git-credentials|\.pem|\.p12|\.key|keychain|id_rsa|id_ed25519|id_ecdsa|credential|secret|token|passw/i;

// command -> the flags it may carry. Anything else (other command, other flag) is refused.
const ALLOWED = {
  ls: /^-[1alh]+$/,
  pwd: null,
  'git status': /^(-s|--short|-b|--branch|--porcelain)$/,
  'git diff': /^(--stat|--name-only|--name-status|--staged|--cached)$/,
  'git log': /^(--oneline|--stat|--name-only|--graph|-\d{1,3})$/,
  rg: /^-[nilwcF]+$/,
  grep: /^-[nilwcF]+$/,
  wc: /^-[lwcm]+$/,
};

// One line, no quoting, chaining, substitution, redirection, globs or escapes: the character list leaves them all out.
function allowedCommand(command) {
  if (!/^[A-Za-z0-9 _./:=,+@-]{1,300}$/.test(command)) return false;
  const words = command.split(' ').filter(Boolean);
  const name = words[0] === 'git' ? `git ${words[1]}` : words[0];
  if (!Object.prototype.hasOwnProperty.call(ALLOWED, name)) return false;
  const rest = words.slice(name.startsWith('git ') ? 2 : 1);
  if (name === 'pwd') return rest.length === 0;
  return rest.every((w) => {
    if (w.startsWith('-')) return ALLOWED[name].test(w);
    return !w.startsWith('/') && !w.split(/[/:]/).includes('..') && !SECRET.test(w);
  });
}

// The excerpt of a question -> { text, command } or null. text is what is matched: everything shown from the question
// down, with the selection marker and the key hint left out.
function parse(excerpt) {
  const all = String(excerpt || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  const asked = all.map((l, i) => (QUESTION.test(l) ? i : -1)).filter((i) => i >= 0);
  if (asked.length !== 1) return null;
  const lines = all.slice(asked[0]).filter((l) => !HINT.test(l));
  const commands = lines.map((l, i) => (/^\s*\$ /.test(l) ? i : -1)).filter((i) => i >= 0);
  if (commands.length !== 1) return null;
  const at = commands[0];
  if (lines.slice(0, at).some((l) => CHOICE.test(l))) return null;
  // Below the command only the choice list may follow: a second line of a command makes the whole question unfit.
  const after = lines.slice(at + 1);
  if (after.length) {
    let ones = 0;
    for (const [i, l] of after.entries()) {
      const m = CHOICE.exec(l);
      if (m) { if (m[1] === '1') ones++; continue; }
      if (i === 0 || !/^\s{5,}\S/.test(l)) return null; // (a wrapped choice is indented under its text)
    }
    if (ones !== 1 || !/^\s*(?:[›❯>]\s*)?1\.\s+Yes\b/.test(after[0])) return null;
  }
  const text = lines.map((l) => l.replace(/^(\s*)[›❯>](?=\s*[1-3]\.)/, '$1 ')).join('\n');
  return { text, command: lines[at].replace(/^\s*\$ /, '') };
}

const hashOf = (agent, root, folder, text) => crypto.createHash('sha256').update(JSON.stringify([agent, root, folder, text])).digest('hex').slice(0, 32);
const within = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const real = (p) => { try { return p && path.isAbsolute(p) ? fs.realpathSync(p) : ''; } catch { return ''; } };

// A question from api.questions() and the tile's folder -> what may be remembered about it, or null.
function eligible(q, cwd) {
  if (!q || q.agent !== 'codex' || q.promptId !== 'approval' || q.exact !== true) return null;
  const parsed = parse(q.excerpt);
  if (!parsed || !allowedCommand(parsed.command)) return null;
  if (redact(parsed.text, 1e6) !== parsed.text) return null; // looks like a secret: never stored
  const root = real(q.projectRoot);
  const dir = real(cwd);
  if (!root || !dir || !within(root, dir)) return null;
  // a link that leads out of the project
  for (const w of parsed.command.split(' ').slice(1)) {
    if (w.startsWith('-')) continue;
    const file = path.resolve(dir, w);
    if (fs.existsSync(file) && !within(root, real(file))) return null;
  }
  const folder = path.relative(root, dir);
  return { hash: hashOf(q.agent, root, folder, parsed.text), agent: q.agent, root, folder, project: String(q.project || '').slice(0, 80), excerpt: parsed.text, command: parsed.command };
}

module.exports = { allowedCommand, parse, eligible, hashOf };
