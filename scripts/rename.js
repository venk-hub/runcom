#!/usr/bin/env node
// Applies a new product name and command name everywhere a person sees them, and keeps the plumbing working.
//
//   node scripts/rename.js <ProductName> <cliname> [--dry-run] [--root <dir>] [--wordmark "<html>"] [--repo <slug>]
//
//   ProductName   the app's name as people read it: Foo, FooBar (one word, starts with a capital letter, letters and digits)
//   cliname       the command: foo (lower case; the old command, gridterm, stays as an alias)
//   --dry-run     print every change and the report, write nothing
//   --wordmark    the toolbar wordmark's HTML, if the default split of the name is not what the brand wants ("foo<b>bar</b>")
//   --repo <slug> also change the GitHub repository name in links (venk-hub/gridterm -> venk-hub/<slug>): run it AFTER the
//                 maintainer has renamed the repository on GitHub; until then the links keep working through GitHub's redirect
//
// How it works (so it can be run again after other branches are merged, and is safe to run twice):
//   - it works on patterns, never on line numbers, over a checked list of files (LISTED below), and needs no git;
//   - in each file it first sets aside the PLUMBING (names that other programs, files and releases already on people's
//     machines depend on: see PROTECTED), then changes GridTerm / GRIDTERM / gridterm in what is left;
//   - a line carrying the words "rename:keep" is left alone whole;
//   - released CHANGELOG sections (those with a date) are history and are never rewritten; a new top entry is added once;
//   - a few things are added once, recognised by their text: the "the old name still works" notes, bin/<cliname>,
//     package.json gridterm.cliNames, the toolbar wordmark;
//   - it then reports what still says the old name: kept on purpose (counted by reason), and anything it did not expect
//     (a file that is not on the list, text it could not place, a use of the name that looks like a path or an id).
// Exit status: 0 = done and nothing unexpected; 1 = done, but something needs a person's decision (see the report);
// 2 = bad arguments, nothing changed.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const OLD = { product: 'GridTerm', cli: 'gridterm', upper: 'GRIDTERM' };

// ---------- the checked list: every file where a person (or an agent) can read the name ----------
// Entries ending /* are the files of a folder; /** is the folder and everything below it. Anything else is one file.
const LISTED = [
  'package.json', 'package-lock.json', 'NOTICE', 'LEGAL.md', 'PRIVACY.md', 'index.html', 'style.css', 'main.js', 'control.js', 'journal.js', 'preload.js', 'renderer.js',
  'README.md', 'SECURITY.md', 'CHANGELOG.md', 'bin/*', 'scripts/*', 'appearances/*', 'assets/demo/**', '.github/workflows/*',
];
// Never rewritten and never scanned: this tool and its test (they spell the old name on purpose), the dependencies, build
// output, history, and the maintainers' working papers. AGENTS.md and CLAUDE.md are local, git-ignored files: reported, not changed.
const SELF = ['scripts/rename.js', 'scripts/test-rename.js'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'documents', 'experiments']); // (.git is a file in a worktree: see walk)
const LOCAL_ONLY = ['AGENTS.md', 'CLAUDE.md'];
const BINARY = /\.(png|jpe?g|gif|icns|ico|dmg|zip|woff2?|ttf|pdf)$/i;
// Where a person sees the old name in something this tool cannot edit.
const MANUAL_ASSETS = ['assets/icon.png', 'assets/icon.icns', 'assets/icon.svg', 'docs/screenshot.png', 'docs/zoom.png'];

// ---------- the plumbing that keeps its old name (each with the reason) ----------
// Order matters: the first pattern to match a piece of text takes it. `why` is what the report prints.
const protectedPatterns = (ctx) => [
  // Texts this tool writes itself come first, whole, so no shorter pattern can cut them up.
  { why: 'the upgrade section and the screenshot notes this tool adds (they talk about the old app)', re: /^### Upgrading from GridTerm\n[\s\S]*?(?=^#{1,3} )|\*This screenshot was taken before the rename: the app shows as "GridTerm"\./gm },
  { why: 'the "old name still works" notes this tool adds', re: new RegExp(ctx.aliasTexts.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') },
  { why: 'GRIDTERM_* environment variables (an internal interface: launchers already on disks read them)', re: /GRIDTERM_[A-Z0-9_]*/g },
  { why: 'what 1.1 printed in its own launcher (quoted in the README so people can tell the launchers apart)', re: /# installed by GridTerm: runs the app's\s+own gridterm command/g },
  { why: 'the name history in the legal texts ("first published as GridTerm (versions 1.0 to 1.2)", gridterm.com)', re: /(?:[Ff]ormerly|previously|first) published as GridTerm|Formerly GridTerm|new name of GridTerm|GridTerm(?= \(versions| \(1\.0)|gridterm\.com/g },
  { why: 'released versions keep the name they had ("GridTerm 1.1", "GridTerm 1.2.0": history)', re: /GridTerm(?= 1\.\d)/g },
  { why: 'launcher marks (matching keys: the app replaces only files that carry them)', re: /# installed by GridTerm|# GridTerm launcher \(1\.2 or later\)/g },
  { why: 'init markers in users\' AGENTS.md and CLAUDE.md (so a re-run finds and replaces the old section)', re: /gridterm:(?:start|end)/g },
  { why: 'mail-drop folder name (1.1 and sandboxed CLIs write there)', re: /gridterm-mail-/g },
  { why: 'the user-data folder name (Application Support/GridTerm: people\'s data is in it)', re: /Application Support(?:\/|', ')GridTerm/g },
  { why: 'bundle id (notification and privacy permissions are tied to it)', re: /com\.venkhub\.gridterm/g },
  { why: 'drag-and-drop type names (in-process only)', re: /x-gridterm-/g },
  { why: 'file names of the CLI (bin/gridterm.js is what every launcher on disk runs; bin/gridterm is the old command)', re: /bin\/gridterm|gridterm\.js/g },
  { why: 'the package.json config key "gridterm" (build.js, make-dmg.sh and the workflows read it)', re: /"gridterm"(?=\s*:|\.")|(?<=[A-Za-z0-9_)\]])\.gridterm\b/g },
  { why: 'package.json gridterm.cliNames (written by this tool: the new command first, the old one kept)', re: /"cliNames":\s*\[[^\]]*\]/g },
  { why: 'paths in the maintainers\' working folders (comments)', re: /Projects\/gridterm/g },
  { why: 'a code comment saying the old command stays on the cliNames list', re: /"gridterm" stays on/g },
  ...(ctx.repo ? [] : [{ why: 'the GitHub repository name (until the maintainer renames the repository; GitHub redirects the old links)', re: /venk-hub\/gridterm|^cd gridterm$/gm }]),
];
// Uses of the old name that are not text for people but look like it: still changed, but listed for a human to look at.
const SAFE_IDENT = /gridterm-(?:selftest|notices|exec)-|gridterm launcher:/; // temporary-folder prefixes and a log label
const IDENT_LIKE = /[A-Za-z0-9~_-]\/gridterm|[-_]gridterm|gridterm[\-_.][A-Za-z0-9]/; // (the project folder .gridterm/ is renamed on purpose: not listed)

// ---------- arguments ----------
function usage(msg) {
  if (msg) console.error(`rename: ${msg}\n`);
  console.error('usage: node scripts/rename.js <ProductName> <cliname> [--dry-run] [--root <dir>] [--wordmark "<html>"] [--repo <slug>]\n  e.g. node scripts/rename.js Foo foo --dry-run');
  process.exit(2);
}
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const valued = new Set(['--root', '--wordmark', '--repo']);
const pos = argv.filter((a, i) => !a.startsWith('--') && !valued.has(argv[i - 1]));
if (pos.length !== 2) usage(pos.length < 2 ? 'a product name and a command name are both needed' : 'too many arguments');
const [PRODUCT, CLI] = pos;
const DRY = flag('--dry-run');
const ROOT = path.resolve(opt('--root') || path.join(__dirname, '..'));
const REPO = opt('--repo');
if (!/^[A-Z][A-Za-z0-9]{1,29}$/.test(PRODUCT)) usage(`product name "${PRODUCT}": one word, starting with a capital letter, letters and digits only (a space or a hyphen would need every build path quoted: ask for that first)`);
if (!/^[a-z][a-z0-9-]{1,29}$/.test(CLI)) usage(`command name "${CLI}": lower case letters, digits and hyphens, starting with a letter`);
if (PRODUCT === OLD.product || CLI === OLD.cli) usage('the new names must differ from GridTerm / gridterm (the old command stays as an alias, so it cannot also be the new one)');
if (REPO !== undefined && !/^[A-Za-z0-9._-]+$/.test(REPO)) usage(`--repo "${REPO}": a repository name such as foo`);
if (!fs.existsSync(path.join(ROOT, 'package.json'))) usage(`${ROOT} has no package.json`);

// The toolbar wordmark: "grid<b>term</b>" in the old design. Split a CamelCase name before its last capital, else in the middle.
function defaultWordmark(name) {
  const low = name.toLowerCase();
  let at = -1;
  for (let i = 1; i < name.length; i++) if (/[A-Z]/.test(name[i])) at = i;
  if (at < 0) at = Math.ceil(low.length / 2);
  return `${low.slice(0, at)}<b>${low.slice(at)}</b>`;
}
const WORDMARK = opt('--wordmark') || defaultWordmark(PRODUCT);
// The version this tree will be released as: package.json says it (the release workflow and the DMG name come from it), and the
// CHANGELOG entry is headed with it. It must not be a version that already has a dated CHANGELOG section (GridTerm 1.2.0 is
// published: a Runcom-1.2.0 DMG and tag would collide with it).
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
const HAS_LOCK = (() => { try { return /requestSingleInstanceLock/.test(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8')); } catch { return false; } })();

// The one-line notes that tell a reader the old command still works (added once; recognised by their exact text).
const ALIAS = {
  // The only place besides this note where the app's own texts name the old command is the README's "Upgrading from GridTerm". PRIVACY.md
  // must still say truthfully which files the app writes outside its own folder, and the old launcher is one of them.
  privacy: ` It also writes a launcher named \`gridterm\` there, which only runs \`${CLI}\`: older projects and running agents still call that name.`,
  readme: `> **${PRODUCT} was called GridTerm before version ${VERSION}.** Coming from GridTerm? Your sessions, saved tabs and settings carry over: see [Upgrading from GridTerm](#upgrading-from-gridterm).`,
};
// The name history, added once to LEGAL.md (section "The name"), the README, the About panel and the release notes.
const HISTORY = `${PRODUCT} was first published as GridTerm (versions 1.0 to 1.2). It is not affiliated with gridterm.com or its owner.`;
// Sentences the pattern change gets wrong or leaves half right (found by reading the result): [file, text after the change, what it should say].
// Applied after the change, once: if neither text is there, the tool says so (the sentence has moved: fix it by hand).
const FIXES = [
  ['PRIVACY.md', `- \`~/.local/bin/gridterm\`: a small launcher script`, `- \`~/.local/bin/${CLI}\`: a small launcher script`],
];
const ctx = { aliasTexts: [...Object.values(ALIAS), HISTORY, ...FIXES.map((f) => f[2]).filter((t) => /gridterm/i.test(t))], repo: REPO };

// ---------- the change ----------
function transformText(text, file, rep) {
  // Lines marked rename:keep pass through untouched.
  const lines = text.split('\n');
  const keep = lines.map((l) => /rename:keep/.test(l));
  let body = lines.map((l, i) => (keep[i] ? `\uE100${i}\uE101` : l)).join('\n');
  if (REPO) body = body.replace(/venk-hub\/gridterm/g, `venk-hub/${REPO}`).replace(/^cd gridterm$/gm, `cd ${REPO}`);
  const stash = [];
  for (const p of protectedPatterns(ctx)) {
    body = body.replace(p.re, (m) => { stash.push(m); rep.kept[p.why] = (rep.kept[p.why] || 0) + 1; return `\uE000${stash.length - 1}\uE001`; });
  }
  // Code that spells the old name like a path or an id (not a sentence for a person): changed like the rest, but listed for a look.
  if (/\.(js|sh|yml|json|html|css)$/.test(file)) {
    body.split('\n').forEach((l, i) => { const c = l.replace(SAFE_IDENT, '').replace(/^\s*(\/\/|\*|#).*$/, ''); if (/gridterm/.test(c) && IDENT_LIKE.test(c)) rep.review.push(`${file}:${i + 1}: ${lines[i].trim().slice(0, 130)}`); });
  }
  if (/\.md$/.test(file)) body = body.replace(/\bNAME\b/g, PRODUCT); // the placeholder in LEGAL.md, PRIVACY.md and the README line
  body = body.replace(/GridTerm/g, PRODUCT).replace(/GRIDTERM/g, PRODUCT.toUpperCase()).replace(/gridterm/g, CLI);
  body = body.replace(/\uE000(\d+)\uE001/g, (_, n) => stash[Number(n)]);
  const out = body.split('\n').map((l, i) => (keep[i] ? lines[i] : l));
  // After the change, nothing may still read as the old name outside what was set aside on purpose (checked on the result).
  return out.join('\n');
}

const specials = []; // things that need a person: [file, message]

function transformFile(rel, text, rep) {
  let t = text;
  if (rel === 'CHANGELOG.md') {
    // Released sections (their heading carries a date) are history: untouched. The rename entry is written once, as the first
    // block of the newest unreleased section (which becomes "[1.3.0] - unreleased"; one is created if there is none). The entry
    // itself sits between <!-- rename-entry --> and <!-- /rename-entry --> and is never rewritten; the rest of the section is.
    const ENTRY = [
      '<!-- rename-entry -->', '### Renamed', '',
      `- **GridTerm is now ${PRODUCT}.** ${HISTORY} New app name, window title, menus, DMG name and command (\`${CLI}\`). Same code and licence, no warranty, and agents you run can act as you: see LEGAL.md. GridTerm 1.0 to 1.2 stay available as published.`,
      `- **Upgrading from GridTerm:** quit GridTerm, install ${PRODUCT} (a new app, so it does not replace GridTerm.app), open it once, then drag GridTerm from Applications to the Trash. ${HAS_LOCK ? `Do not run both: they share one set of tabs and settings. A second copy on the same data folder no longer starts (the running one comes to the front and says why), and a GridTerm that is still running is detected, and you are asked to quit it first.` : 'Do not run both: they share one set of tabs and settings, and the second one to quit overwrites the first.'} macOS asks again before the first open (Open Anyway), and may ask again for notifications. See the README, "Upgrading from GridTerm".`,
      `- **Nothing to migrate.** Your tabs, saved projects, saved tabs, journal and settings carry over: the data folder keeps its old name on purpose. In a project you set up before, run \`${CLI} init\` once: it rewrites the note in AGENTS.md and CLAUDE.md to use \`${CLI}\`, and moves a \`.gridterm/\` folder to \`.${CLI}/\`, keeping what is in it.`,
      `- Internal names that did not change, because files and programs on your Mac already use them: the \`GRIDTERM_*\` environment variables, the message folder \`/tmp/gridterm-mail-<uid>/\`, the \`<!-- gridterm:start -->\` markers in AGENTS.md and CLAUDE.md, the data folder and the app's bundle id. Not a missed rename.`,
      `- The screenshots in the README were taken under the old name and still show "GridTerm".`,
      '<!-- /rename-entry -->', '',
    ].join('\n');
    if (new RegExp(`^## \\[?${VERSION.replace(/\./g, '\\.')}\\]?.*\\d{4}-\\d{2}-\\d{2}`, 'm').test(t)) specials.push([rel, `package.json says ${VERSION}, which already has a dated (released) section: the renamed app would be ${PRODUCT}-${VERSION}-arm64.dmg and collide with the published release. Bump the version in package.json and package-lock.json first`]);
    const parts = t.split(/^(?=## )/m);
    let placed = /<!-- rename-entry -->/.test(t);
    t = parts.map((s) => {
      if (!/^## /.test(s)) return transformText(s, rel, rep); // the title and intro
      if (/^## .*\d{4}-\d{2}-\d{2}/.test(s)) { rep.frozen++; return s; }
      const m = s.match(/<!-- rename-entry -->[\s\S]*?<!-- \/rename-entry -->\n?/);
      if (m) { const i = s.indexOf(m[0]); return transformText(s.slice(0, i), rel, rep) + m[0] + transformText(s.slice(i + m[0].length), rel, rep); }
      if (placed) return transformText(s, rel, rep);
      placed = true;
      const nl = s.indexOf('\n');
      const rest = transformText(s.slice(nl).replace(/^\n+/, ''), rel, rep);
      rep.notes.push(`CHANGELOG.md: added the rename entry at the top of the newest unreleased section, headed [${VERSION}] (released sections left as they were)`);
      return `## [${VERSION}] - unreleased\n\n${ENTRY}\n${rest}`;
    }).join('');
    if (!placed) {
      const at = t.search(/^## /m);
      const block = `## [${VERSION}] - unreleased\n\n${ENTRY}\n`;
      t = at < 0 ? `${t.replace(/\s*$/, '\n\n')}${block}` : `${t.slice(0, at)}${block}${t.slice(at)}`;
      rep.notes.push(`CHANGELOG.md: added a [${VERSION}] rename entry at the top (released sections left as they were)`);
    }
    return t;
  }
  t = transformText(t, rel, rep);

  if (rel === 'package.json') {
    const r = /"cliNames":\s*\[[^\]]*\]/;
    if (!r.test(t)) specials.push([rel, 'no "cliNames" in the "gridterm" config: the new command would not be installed in ~/.local/bin']);
    else t = t.replace(r, `"cliNames": ["${CLI}", "gridterm"]`); // rename:keep
  }
  if (rel === 'index.html') {
    if (t.includes('grid<b>term</b>')) t = t.replace('grid<b>term</b>', () => WORDMARK);
    else if (!t.includes(`<span>${WORDMARK}</span>`)) specials.push([rel, 'the toolbar wordmark (grid<b>term</b>) is not where it was: set it by hand']);
  }
  for (const [f, from, to] of FIXES) {
    if (f !== rel) continue;
    if (t.includes(from)) { t = t.replace(from, () => to); rep.notes.push(`${rel}: corrected "${from.slice(0, 50)}"`); }
    else if (!t.includes(to)) specials.push([rel, `a sentence this tool corrects has moved: expected "${from}" (or the corrected "${to}"); read the file there`]);
  }
  // The name history (once): LEGAL.md "The name", the README's licence line, the About panel's credits.
  const history = (anchor, what) => {
    if (t.includes(HISTORY)) return;
    if (!anchor.test(t)) { specials.push([rel, `could not add the name history to ${what} (the sentence it replaces has changed): add this by hand: ${HISTORY}`]); return; }
    t = t.replace(anchor, () => HISTORY); rep.notes.push(`${rel}: added the name history to ${what}`);
  };
  if (rel === 'LEGAL.md') history(new RegExp(`${PRODUCT} is not affiliated with gridterm\\.com or its owner\\.`), 'section "The name"');
  if (rel === 'README.md') history(/Not affiliated with gridterm\.com\./, 'the licence paragraph');
  if (rel === 'main.js') history(/Not affiliated with gridterm\.com\./, 'the About panel');
  if (rel === 'PRIVACY.md' && !t.includes(ALIAS.privacy)) {
    const anchor = new RegExp(`(only over a file ${PRODUCT} itself wrote\\.)`);
    if (anchor.test(t)) { t = t.replace(anchor, (m, a) => `${a}${ALIAS.privacy}`); rep.notes.push('PRIVACY.md: added the old launcher name'); }
    else specials.push([rel, 'could not add the old launcher name to the "Things NAME writes outside its own folder" list: add it by hand']);
  }
  if (rel === 'README.md') {
    // The upgrade section for people who have GridTerm installed. It replaces the old "Upgrading from 1.1" section (about launchers
    // of 1.1 and 1.2 that nobody should need to read any more). It holds the ONE line of the README that names the old command.
    // Also a note under each screenshot that still shows the old name. Added once, recognised by their headings / text.
    if (!/^### Upgrading from GridTerm$/m.test(t)) {
      const at = /^### Upgrading from 1\.1\n[\s\S]*?(?=^#{1,3} )/m;
      const sect = [
        '### Upgrading from GridTerm', '',
        `${PRODUCT} is GridTerm renamed (${VERSION} is the first version under the new name). It is a new app file, so it does **not** replace \`GridTerm.app\`:`, '',
        `1. Quit GridTerm (⌘Q).`,
        `2. Install ${PRODUCT} as described above (download, check, drag **${PRODUCT}** into **Applications**) and **open it once**. macOS asks again before the first open (**Open Anyway**), and may ask again for notifications.`,
        `3. Drag **GridTerm** from Applications to the Trash.`, '',
        `${HAS_LOCK ? `Do not run both. They share one set of tabs and settings, so a second copy on the same data folder does not start (the running one comes to the front and says why), and a GridTerm that is still running is detected and you are asked to quit it first.` : `Do not run both. They share one set of tabs and settings, and the second one to quit overwrites the first.`}`, '',
        `**What carries over.** Your tabs, saved tabs, saved projects, history, appearance and settings, because the data folder (\`~/Library/Application Support/GridTerm\`) keeps its name on purpose: nothing is copied or moved. The first-launch notice you accepted stays accepted.`, '',
        `**Projects and agents you already have.** The old command name \`gridterm\` still works, silently: it just runs \`${CLI}\`, so projects, scripts and running agents that call it keep working. Run \`${CLI} init\` once in a project you set up before: it rewrites the note in AGENTS.md and CLAUDE.md to use \`${CLI}\` (it replaces the old section, it does not add a second one), and moves a \`.gridterm/\` folder there to \`.${CLI}/\`, keeping what is in it. \`${CLI} init --remove\` still takes it all out again.`, '', '',
      ].join('\n');
      if (at.test(t)) { t = t.replace(at, () => sect); rep.notes.push('README.md: replaced "Upgrading from 1.1" by "Upgrading from GridTerm"'); }
      else specials.push([rel, 'no "### Upgrading from 1.1" section to replace by "Upgrading from GridTerm": add the section by hand near the install steps']);
    }
    const CAPTION = '*This screenshot was taken before the rename: the app shows as "GridTerm". Only the name differs.*';
    for (const img of ['docs/screenshot.png', 'docs/zoom.png']) {
      const line = new RegExp(`^(!\\[[^\\]]*\\]\\(${img.replace('.', '\\.')}\\))$`, 'm');
      if (line.test(t) && !new RegExp(`\\(${img.replace('.', '\\.')}\\)\\n\\n\\*This screenshot was taken before the rename`).test(t)) { t = t.replace(line, (m, a) => `${a}\n\n${CAPTION}`); rep.notes.push(`README.md: noted under ${img} that it shows the old name`); }
    }
    if (!t.includes(ALIAS.readme)) {
      if (/^> \*\*Apple silicon Macs only/m.test(t)) { t = t.replace(/^(> \*\*Apple silicon Macs only)/m, (m, a) => `${ALIAS.readme}\n\n${a}`); rep.notes.push('README.md: added the "was called GridTerm" line above the install notice'); }
      else specials.push([rel, 'could not place the "was called GridTerm" line (no install notice to put it above): add it near the top by hand']);
    }
  }
  return t;
}

// ---------- the files ----------
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); } else if (e.isFile() && e.name !== '.git') out.push(path.relative(ROOT, path.join(dir, e.name)));
  }
  return out;
}
function listed() {
  const all = walk(ROOT).filter((f) => !BINARY.test(f) && !SELF.includes(f) && !LOCAL_ONLY.includes(f) && f !== '.DS_Store' && !f.endsWith('/.DS_Store'));
  const isListed = (f) => LISTED.some((g) => g.endsWith('/**') ? f.startsWith(g.slice(0, -2)) : g.endsWith('/*') ? path.dirname(f) === g.slice(0, -2) : f === g);
  return { yes: all.filter(isListed), no: all.filter((f) => !isListed(f)) };
}

const rep = { kept: {}, notes: [], frozen: 0, changed: [], review: [] };
const { yes, no } = listed();
const results = new Map();
console.log(`${DRY ? 'DRY RUN: ' : ''}renaming GridTerm -> ${PRODUCT}, gridterm -> ${CLI}  (root ${ROOT})\n`);

for (const rel of yes) {
  const file = path.join(ROOT, rel);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
  if (text.includes('\u0000')) continue; // binary
  const next = transformFile(rel, text, rep);
  results.set(rel, { text, next });
  if (next === text) continue;
  const a = text.split('\n'), b = next.split('\n');
  let n = 0;
  if (a.length === b.length) {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; console.log(`${rel}:${i + 1}\n  - ${a[i].trim().slice(0, 150)}\n  + ${b[i].trim().slice(0, 150)}`); }
  } else {
    const bs = new Set(b), as = new Set(a);
    a.forEach((l, i) => { if (!bs.has(l)) { n++; console.log(`${rel}:${i + 1}\n  - ${l.trim().slice(0, 150)}`); } });
    b.forEach((l) => { if (!as.has(l)) console.log(`  + ${l.trim().slice(0, 150)}`); });
  }
  rep.changed.push([rel, n]);
}

// bin/<cliname>: the command in every pane (bin/ is on each pane's PATH). A copy of the old command's shim, which stays.
const shimSrc = results.get('bin/gridterm');
const shimTarget = `bin/${CLI}`;
const shimNow = fs.existsSync(path.join(ROOT, shimTarget)) ? fs.readFileSync(path.join(ROOT, shimTarget), 'utf8') : null;
if (!shimSrc) specials.push(['bin/gridterm', `the old command's shim is missing: ${shimTarget} was not created`]);
else if (shimNow !== shimSrc.next) { console.log(`${shimTarget}  ${shimNow === null ? 'NEW FILE' : 'UPDATED'} (the command in every pane; bin/gridterm stays as the alias)`); rep.changed.push([shimTarget, 1]); }

// ---------- residue: what still says the old name ----------
const unexpected = [];
for (const [rel, r] of results) {
  if (rel === 'CHANGELOG.md') continue; // released history keeps the old name; counted below
  const masked = (() => { let s = r.next.split('\n').filter((l) => !/rename:keep/.test(l)).join('\n'); for (const p of protectedPatterns({ ...ctx, repo: undefined })) s = s.replace(p.re, ''); return s; })();
  masked.split('\n').forEach((l, i) => { if (/gridterm/i.test(l)) unexpected.push(`${rel}: still says the old name outside the plumbing: ${l.trim().slice(0, 130)}`); });
}
for (const f of no) {
  let t = ''; try { t = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
  if (/gridterm/i.test(t)) unexpected.push(`${f}: not on the checked list, and it says the old name (${(t.match(/gridterm/gi) || []).length} times): add it to LISTED in scripts/rename.js, or change it by hand`);
}
for (const [f, msg] of specials) unexpected.push(`${f}: ${msg}`);
for (const f of rep.review) unexpected.push(`REVIEW (a path or id, changed anyway): ${f}`);

console.log('\n=== Report ===');
console.log(`files changed: ${rep.changed.length}${rep.changed.length ? '  (' + rep.changed.map(([f, n]) => `${f} ${n}`).join(', ') + ')' : ''}`);
rep.notes.forEach((n) => console.log(`added once: ${n}`));
if (rep.frozen) console.log(`CHANGELOG.md: ${rep.frozen} released section(s) left as history`);
console.log('\nStill says "gridterm" ON PURPOSE (the plumbing; the reason, and how many places):');
for (const [why, n] of Object.entries(rep.kept)) console.log(`  ${String(n).padStart(4)}  ${why}`);
const keepLines = [...results.values()].reduce((n, r) => n + r.next.split('\n').filter((l) => /rename:keep/.test(l)).length, 0);
console.log(`  ${String(keepLines).padStart(4)}  lines marked rename:keep in the code (the alias list, the pinned data folder, the old launcher marks)`);
console.log('\nMust be done by hand (this tool cannot): ' + MANUAL_ASSETS.join(', ') + '; the GitHub repository (name, description, topics, social preview), the Releases page and old release notes, Homebrew, domains.');
const localHits = LOCAL_ONLY.filter((f) => fs.existsSync(path.join(ROOT, f)) && /gridterm/i.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
if (localHits.length) console.log(`Local files (git-ignored, not shipped) that still say the old name: ${localHits.join(', ')}. They keep working through the alias; run "${CLI} init" in the project to refresh them.`);

if (unexpected.length) {
  console.log(`\nNEEDS A DECISION (${unexpected.length}):`);
  unexpected.forEach((u) => console.log(`  ! ${u}`));
} else console.log('\nNothing unexpected still says the old name.');

if (DRY) { console.log('\nDry run: nothing was written.'); process.exit(0); }
for (const [rel, r] of results) if (r.next !== r.text) fs.writeFileSync(path.join(ROOT, rel), r.next);
if (shimSrc && shimNow !== shimSrc.next) fs.writeFileSync(path.join(ROOT, shimTarget), shimSrc.next, { mode: 0o755 });
if (shimSrc) fs.chmodSync(path.join(ROOT, shimTarget), 0o755);
// A name another program already uses on this machine: informational only (nothing is registered or contacted).
try { const hit = execFileSync('/bin/sh', ['-c', `command -v ${CLI} || true`], { encoding: 'utf8' }).trim(); if (hit && !hit.startsWith(path.join(ROOT, 'bin'))) console.log(`\nNote: "${CLI}" is already a command on this machine (${hit}). Pick another name if it is not yours.`); } catch {}
console.log(`\nDone. ${rep.changed.length} file(s) written.`);
process.exit(unexpected.length ? 1 : 0);
