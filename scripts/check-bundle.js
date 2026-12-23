#!/usr/bin/env node
// Verifies a packaged Runcom.app against the allow-list and the per-architecture rules.
// Used by scripts/build.js (so a bad bundle fails the build) and runnable on its own:
//   node scripts/check-bundle.js dist/Runcom-darwin-arm64/Runcom.app arm64
// Exits non-zero, with every problem listed, if anything is wrong.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

// What may sit directly in Contents/Resources/app. Anything else fails the check.
const APP_TOP_LEVEL = ['package.json', 'main.js', 'preload.js', 'renderer.js', 'control.js', 'trust.js', 'journal.js', 'index.html', 'style.css', 'LICENSE', 'NOTICE', 'bin', 'assets', 'appearances', 'features', 'node_modules'];
const RUNTIME_ASSETS = ['icon.png', 'demo']; // demo: the first-run demo's sample project
// Files Runcom must ship next to the app code (licence notices and the legal texts Help > Legal opens).
const RESOURCE_NOTICES = ['LICENSE', 'NOTICE', 'LICENSE.electron', 'LICENSES.chromium.html', 'THIRD_PARTY_NOTICES.md', 'LEGAL.md', 'PRIVACY.md', 'SECURITY.md'];
// Must never appear anywhere in the app folder, at any depth.
const FORBIDDEN_NAMES = ['documents', 'experiments', 'scripts', '.github', 'dist', 'docs', '.git', 'AGENTS.md', 'CLAUDE.md'];
const ARCH_TO_MACHO = { arm64: 'arm64', x64: 'x86_64' };

// Production packages = every lockfile entry that is not dev-only. Keys look like "node_modules/@xterm/xterm".
function productionPackages() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  return Object.keys(lock.packages).filter((k) => k.startsWith('node_modules/') && !lock.packages[k].dev);
}

// Licences of the production dependencies must allow distribution inside an Apache-2.0 product: permissive ones only. An SPDX
// expression passes if one of its OR alternatives has only permissive AND parts. Anything else is listed (not guessed at).
const PERMISSIVE = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'Zlib']);
function permissive(expr) {
  if (typeof expr !== 'string') return false;
  return expr.replace(/[()]/g, '').split(/\s+OR\s+/).some((alt) => alt.split(/\s+AND\s+/).every((l) => PERMISSIVE.has(l.trim())));
}
function licenceProblems() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const out = {};
  for (const k of productionPackages()) {
    let l = lock.packages[k].license;
    if (l === undefined) { try { l = JSON.parse(fs.readFileSync(path.join(ROOT, k, 'package.json'), 'utf8')).license; } catch {} }
    if (!permissive(l)) out[k.replace(/^node_modules\//, '')] = typeof l === 'string' ? l : JSON.stringify(l || 'none declared');
  }
  return out;
}

function isMachO(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(4);
    if (fs.readSync(fd, b, 0, 4, 0) < 4) return false;
    const m = b.readUInt32BE(0);
    return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(m);
  } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function machOArchs(file) {
  return execFileSync('lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/).sort().join(' ');
}

function walk(dir, fn) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    fn(p, e);
    if (e.isDirectory() && !e.isSymbolicLink()) walk(p, fn);
  }
}

// Every Mach-O file under `dir` must be exactly the target architecture. Returns a list of problems.
function checkNativeArch(dir, arch) {
  const want = ARCH_TO_MACHO[arch];
  const problems = [];
  if (!want) return [`unknown architecture "${arch}" (use arm64 or x64)`];
  walk(dir, (p, e) => {
    if (!e.isFile() || !isMachO(p)) return;
    let got;
    try { got = machOArchs(p); } catch (err) { problems.push(`cannot read architecture of ${p}: ${err.message}`); return; }
    if (got !== want) problems.push(`WRONG ARCHITECTURE: ${path.relative(dir, p)} is "${got}", this is the ${arch} build (needs "${want}")`);
  });
  return problems;
}

// node-pty must ship exactly one native set, prebuilds/darwin-<arch>, with spawn-helper executable.
function checkNodePty(appDir, arch) {
  const problems = [];
  const pty = path.join(appDir, 'node_modules', 'node-pty');
  if (!fs.existsSync(pty)) return ['node-pty is missing from the bundle'];
  if (fs.existsSync(path.join(pty, 'build'))) problems.push('node-pty/build must not be shipped (it holds host-architecture binaries); use prebuilds/darwin-' + arch);
  const pre = path.join(pty, 'prebuilds');
  const dirs = fs.existsSync(pre) ? fs.readdirSync(pre) : [];
  if (dirs.join() !== `darwin-${arch}`) problems.push(`node-pty/prebuilds should contain only darwin-${arch}, found: ${dirs.join(', ') || 'nothing'}`);
  for (const f of ['pty.node', 'spawn-helper']) {
    const p = path.join(pre, `darwin-${arch}`, f);
    if (!fs.existsSync(p)) problems.push(`missing ${path.relative(appDir, p)}`);
    else if (f === 'spawn-helper' && !(fs.statSync(p).mode & 0o111)) problems.push(`${path.relative(appDir, p)} is not executable`);
  }
  // The app loads the prebuilds binary (it has no build/), and the one npm installs there is stock node-pty, which leaks
  // a terminal per tile. It must be the one compiled here from the patched source.
  const stale = require('./patch-node-pty').stale();
  const mine = path.join(ROOT, 'node_modules', 'node-pty', 'build', 'Release', 'pty.node');
  const theirs = path.join(pre, `darwin-${arch}`, 'pty.node');
  if (stale) problems.push(stale);
  else if (fs.existsSync(theirs) && !sameBinary(mine, theirs)) problems.push(`${path.relative(appDir, theirs)} is not the patched node_modules/node-pty/build/Release/pty.node`);
  return problems;
}

// Byte for byte; a Developer ID signature rewrites the file, so there the linker's UUID of the code must match instead.
function sameBinary(built, shipped) {
  if (fs.readFileSync(built).equals(fs.readFileSync(shipped))) return true;
  const signed = /TeamIdentifier=(?!not set)\S/.test(spawnSync('codesign', ['-dv', shipped], { encoding: 'utf8' }).stderr || '');
  const uuid = (f) => execFileSync('dwarfdump', ['--uuid', f], { encoding: 'utf8' }).split(' ')[1];
  return signed && uuid(built) === uuid(shipped);
}

// The legal texts: the licence is byte-identical to the repository's, LEGAL.md carries its full text, no draft marker or unfilled
// placeholder is left, no overclaiming words, THIRD_PARTY_NOTICES.md lists Electron and every production package, and the
// first-launch notice is short. (The token NAME was replaced by the product name in this tree; a bundle that still carries it is refused.)
function checkLegal(res, pkg) {
  const problems = [];
  const read = (f) => { try { return fs.readFileSync(path.join(res, f), 'utf8'); } catch { return null; } };
  const licence = read('LICENSE');
  if (licence === null || licence !== fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8')) problems.push('Contents/Resources/LICENSE is missing or is not identical to the repository LICENSE');
  // Runcom is licensed under the Apache License 2.0: LICENSE must be that text and NOTICE must travel with it (Apache section 4(d)).
  if (licence !== null && !(/^\s*Apache License\s+Version 2\.0, January 2004/.test(licence) && licence.includes('END OF TERMS AND CONDITIONS'))) problems.push('LICENSE is not the Apache License, Version 2.0');
  const noticeFile = read('NOTICE');
  if (noticeFile === null || noticeFile !== fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8')) problems.push('Contents/Resources/NOTICE is missing or is not identical to the repository NOTICE');
  else if (!/^Copyright \(c\) \d{4} \S/m.test(noticeFile)) problems.push('NOTICE has no copyright line');
  for (const [k, v] of Object.entries(licenceProblems())) problems.push(`${k}: licence "${v}" is not on the permissive list, so it may not be compatible with distribution under Apache-2.0 (a lawyer must look)`);
  const legal = read('LEGAL.md');
  if (legal !== null && licence !== null && !legal.includes(licence.trim())) problems.push('LEGAL.md does not contain the full text of LICENSE');
  const bad = [/DRAFT, NOT LEGAL ADVICE/, /\[DECISION/, /\[BRACKETS\]/, /\[VERSION\]/, /\[DATE\]/, /\[REPOSITORY URL\]/, /to be set/, /Open questions for counsel/, /\bNAME\b/];
  for (const f of ['LEGAL.md', 'PRIVACY.md', 'SECURITY.md']) {
    const t = read(f);
    if (t === null) continue; // reported as missing by check 4
    for (const re of bad) if (re.test(t)) problems.push(`${f} still contains a draft marker or placeholder: ${re}`);
  }
  // After a rename the name history must be in the bundle: LEGAL.md "The name" and the About panel (main.js). It is not required while the product still has its first name.
  const renamed = pkg.productName !== 'GridTerm'; // rename:keep
  if (renamed) {
    const history = `${pkg.productName} was first published as GridTerm (versions 1.0 to 1.2). It is not affiliated with gridterm.com or its owner.`;
    if (legal !== null && !legal.includes(history)) problems.push(`LEGAL.md lacks the name history: "${history}"`);
    const mainJs = read('app/main.js');
    if (mainJs !== null && !mainJs.includes(history)) problems.push('app/main.js (the About panel) lacks the name history');
  }
  const claims = [/watertight/i, /100% safe/i, /not liable for anything/i, /guarantee that/i];
  for (const [f, t] of [['LEGAL.md', legal], ['README.md', fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')]]) {
    if (t === null) continue;
    const plain = t.replace(/no guarantee that/gi, '');
    for (const re of claims) if (re.test(plain)) problems.push(`${f} makes a claim the project does not make: ${re}`);
  }
  const third = read('THIRD_PARTY_NOTICES.md');
  if (third !== null) {
    if (!/^## Electron /m.test(third)) problems.push('THIRD_PARTY_NOTICES.md has no Electron section');
    for (const k of productionPackages()) { const name = k.replace(/^node_modules\//, ''); if (!third.includes(`## ${name} `)) problems.push(`THIRD_PARTY_NOTICES.md lacks ${name}`); }
  }
  const words = require('../control').NOTICE.text.trim().split(/\s+/).length;
  if (words > 60) problems.push(`the first-launch notice is ${words} words (limit 60)`);
  try { // a nudge, not a failure: the privacy text should be re-read when code that writes to disk has changed since
    const m = (f) => fs.statSync(path.join(ROOT, f)).mtimeMs;
    if (['main.js', 'control.js', 'trust.js', 'journal.js'].some((f) => m(f) - m('PRIVACY.md') > 3600e3)) console.warn('note: PRIVACY.md is more than an hour older than main.js/control.js/journal.js: re-read it against the code');
  } catch {}
  return problems;
}

function checkApp(appPath, arch) {
  const problems = [];
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const res = path.join(appPath, 'Contents', 'Resources');
  const app = path.join(res, 'app');
  if (!fs.existsSync(app)) return [`${app} does not exist`];

  // 1. Allow-list at the top of the app folder, and in assets/.
  for (const name of fs.readdirSync(app)) if (!APP_TOP_LEVEL.includes(name)) problems.push(`not on the allow-list: app/${name}`);
  // appearances/ is required only once it exists in the source, so a tree without it still builds.
  for (const name of APP_TOP_LEVEL) {
    if (name === 'appearances' && !fs.existsSync(path.join(ROOT, 'appearances'))) continue;
    if (!fs.existsSync(path.join(app, name))) problems.push(`missing from the bundle: app/${name}`);
  }
  if (!fs.existsSync(path.join(app, 'assets', 'demo', 'demo-agent'))) problems.push('missing from the bundle: app/assets/demo/demo-agent (the guided demo)');
  else if (!(fs.statSync(path.join(app, 'assets', 'demo', 'demo-agent')).mode & 0o111)) problems.push('app/assets/demo/demo-agent is not executable');
  const assets = path.join(app, 'assets');
  if (fs.existsSync(assets)) for (const name of fs.readdirSync(assets)) if (!RUNTIME_ASSETS.includes(name)) problems.push(`not on the allow-list: app/assets/${name}`);

  const ap = path.join(app, 'appearances');
  if (fs.existsSync(ap)) for (const name of fs.readdirSync(ap)) if (!/^[a-z0-9-]+\.(css|json)$/.test(name)) problems.push(`not on the allow-list: app/appearances/${name}`);

  // 2. Nothing internal anywhere, at any depth (a package may legitimately own a README.md or a "docs" dir inside node_modules).
  walk(app, (p, e) => {
    const rel = path.relative(app, p);
    // node_modules packages and the guided demo's sample project (assets/demo, which has its own docs/ and README)
    // may use names such as "docs" or "scripts"; AGENTS.md, CLAUDE.md and .DS_Store are forbidden even there.
    const exempt = rel.startsWith('node_modules' + path.sep) || rel.startsWith(path.join('assets', 'demo') + path.sep);
    if (!exempt && FORBIDDEN_NAMES.includes(e.name)) problems.push(`must never ship: app/${rel}`);
    if (e.name === 'AGENTS.md' || e.name === 'CLAUDE.md' || e.name === '.DS_Store') problems.push(`must never ship: app/${rel}`);
  });
  if (fs.existsSync(path.join(app, 'README.md'))) problems.push('must never ship: app/README.md');

  // 3. node_modules holds only production packages (no @electron, @malept, @types ... from the dev tooling).
  const prod = productionPackages();
  const nm = path.join(app, 'node_modules');
  if (fs.existsSync(nm)) {
    const found = [];
    for (const n of fs.readdirSync(nm)) {
      if (n.startsWith('.')) { if (n === '.bin') problems.push('node_modules/.bin must not ship'); continue; }
      if (n.startsWith('@')) for (const s of fs.readdirSync(path.join(nm, n))) found.push(`node_modules/${n}/${s}`);
      else found.push(`node_modules/${n}`);
    }
    for (const f of found) if (!prod.includes(f)) problems.push(`not a production dependency: app/${f}`);
    for (const k of prod) if (!found.includes(k)) problems.push(`production dependency missing: app/${k}`);
  }

  // 4. Licence notices, inside the app (Resources), not next to it.
  for (const f of RESOURCE_NOTICES) if (!fs.existsSync(path.join(res, f))) problems.push(`licence notice missing: Contents/Resources/${f}`);

  problems.push(...checkLegal(res, pkg));

  // 5. Architecture: node-pty layout, then every Mach-O file in the whole .app.
  problems.push(...checkNodePty(app, arch));
  problems.push(...checkNativeArch(appPath, arch));

  // 6. Versions agree with package.json.
  try {
    const plist = path.join(appPath, 'Contents', 'Info.plist');
    const v = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist], { encoding: 'utf8' }).trim();
    if (v !== pkg.version) problems.push(`Info.plist CFBundleShortVersionString is ${v}, package.json says ${pkg.version}`);
    const bundled = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).version;
    if (bundled !== pkg.version) problems.push(`bundled package.json version is ${bundled}, source says ${pkg.version}`);
  } catch (err) { problems.push(`could not read versions: ${err.message}`); }
  return problems;
}

module.exports = { licenceProblems, permissive, checkApp, checkNativeArch, checkNodePty, productionPackages, APP_TOP_LEVEL, RUNTIME_ASSETS, RESOURCE_NOTICES };

if (require.main === module) {
  const [appPath, arch] = process.argv.slice(2);
  if (!appPath || !ARCH_TO_MACHO[arch]) { console.error('usage: node scripts/check-bundle.js <Runcom.app> <arm64|x64>'); process.exit(2); }
  const problems = checkApp(path.resolve(appPath), arch);
  if (problems.length) { console.error(`BUNDLE CHECK FAILED for ${appPath} (${arch}):\n  - ` + problems.join('\n  - ')); process.exit(1); }
  console.log(`bundle check passed: ${appPath} (${arch})`);
}
