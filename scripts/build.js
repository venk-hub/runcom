#!/usr/bin/env node
// Packages Runcom for macOS, one architecture at a time, from an allow-list.
//   node scripts/build.js [--arch arm64|x64|all] [--out dist]
// `--arch all` means the release architectures: package.json "gridterm"."releaseArchs" (Apple Silicon only while Intel is paused;
// add "x64" there to bring Intel back everywhere: this script, make-dmg.sh and the workflows read that one list).
// `--arch x64` still builds an Intel app on request.
// The version comes from package.json (the only place it is written).
// Signing and notarization run only when the Apple credentials are in the environment:
//   APPLE_SIGNING_IDENTITY   e.g. "Developer ID Application: Name (TEAMID)"   -> sign (hardened runtime)
//   ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID   App Store Connect API key       -> notarize (needs the identity)
// Without them the build is unsigned and says so.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { checkApp, checkNativeArch, productionPackages, APP_TOP_LEVEL, RUNTIME_ASSETS } = require('./check-bundle');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ARCHS = ['arm64', 'x64']; // architectures this script can build
const PRODUCT = pkg.productName; // the app's name (Foo.app, Contents/MacOS/Foo): written in package.json only
const RELEASE_ARCHS = (pkg.gridterm && pkg.gridterm.releaseArchs) || ['arm64']; // what "all" builds

function fail(msg) { console.error(`\nBUILD FAILED: ${msg}`); process.exit(1); }

function parseArgs(argv) {
  const o = { arch: 'arm64', out: 'dist' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--arch') o.arch = argv[++i];
    else if (argv[i] === '--out') o.out = argv[++i];
    else fail(`unknown argument ${argv[i]}`);
  }
  if (o.arch !== 'all' && !ARCHS.includes(o.arch)) fail(`--arch must be arm64, x64 or all (all = the release architectures in package.json; got "${o.arch}")`);
  return o;
}

// ---------- the allow-list ----------
// Returns true for paths that must NOT be copied. `p` is relative to the project root, with a leading "/".
// Directories are tested too, so every parent of an allowed file must answer false.
function makeIgnore(arch) {
  const prod = productionPackages();
  const top = new Set(APP_TOP_LEVEL);
  const hasPrefix = (rel) => prod.some((k) => k.startsWith(rel + '/'));
  return function ignore(p) {
    if (p === '') return false;
    const segs = p.split('/').slice(1);
    if (!top.has(segs[0])) return true;
    if (segs[0] === 'assets') return segs.length > 1 && !RUNTIME_ASSETS.includes(segs[1]);
    if (segs[0] === 'features' && (segs[1] === 'test' || /^test.*\.js$|\.test\.js$/.test(segs[segs.length - 1]))) return true; // module tests
    if (segs[0] === 'appearances') return segs.length > 1 && !/^[a-z0-9-]+\.(css|json)$/.test(segs[1]); // appearances/<id>.css + .json, not the README
    if (segs[0] !== 'node_modules') return false; // package.json, LICENSE, main.js ..., bin/**
    // node_modules: walk "node_modules/<pkg>[/node_modules/<pkg>...]" and find the owning package.
    let i = 0, owner = null;
    while (i < segs.length && segs[i] === 'node_modules') {
      const name = segs[i + 1];
      if (name === undefined) break;
      const len = name.startsWith('@') ? 2 : 1;
      if (i + 1 + len > segs.length) break; // path ends inside a scope dir: "node_modules/@xterm"
      owner = segs.slice(0, i + 1 + len).join('/');
      i += 1 + len;
    }
    const rel = segs.join('/');
    if (owner === null) return !(rel === 'node_modules' || hasPrefix(rel)); // "node_modules" or a scope dir
    if (!prod.includes(owner)) return true;
    const inside = segs.slice(owner.split('/').length); // path within the package
    if (owner === 'node_modules/node-pty') {
      const [a, b] = inside;
      if (['bin', 'build', 'src', 'deps', 'third_party', 'scripts', 'typings', 'node-addon-api', 'binding.gyp'].includes(a)) return true;
      if (a === 'prebuilds' && b !== undefined && b !== `darwin-${arch}`) return true;
      if (/\.test\.js(\.map)?$/.test(p)) return true;
    }
    return false;
  };
}

// Fail the build if the app's own code needs a file the allow-list would drop (a new `require('./x')`,
// a new asset, a new <script src>). Cheaper than finding out from a packaged app that crashes on launch.
function checkReferences(ignore) {
  const problems = [];
  const need = (from, rel) => {
    const base = path.posix.normalize(rel);
    const cands = [base, base + '.js', base + '/index.js']; // a file, a module, or a folder (the folder itself is checked)
    const hit = cands.find((c) => fs.existsSync(path.join(ROOT, c)));
    if (!hit) { problems.push(`${from} refers to "${rel}", which does not exist`); return; }
    const segs = hit.split('/');
    for (let n = 1; n <= segs.length; n++) if (ignore('/' + segs.slice(0, n).join('/'))) { problems.push(`${from} needs ${hit}, but the allow-list would not ship it`); return; }
  };
  for (const f of ['main.js', 'preload.js', 'control.js', 'renderer.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) need(f, m[1]);
    for (const m of src.matchAll(/__dirname\s*,\s*'([^']+)'/g)) need(f, m[1]);
  }
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="([^"#:]+)"/g)) need('index.html', m[1]);
  return problems;
}

// ---------- licence notices, written to a temp folder and copied into Contents/Resources before signing ----------
function writeNotices(dir) {
  const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
  // Electron downloads its binary (and the licence files next to it) the first time it runs, not during
  // `npm ci`, so a fresh checkout that has not started Electron yet has no dist folder. Fetch it now.
  if (!fs.existsSync(path.join(electronDist, 'LICENSE'))) {
    console.log('Electron is not downloaded yet: running its installer…');
    require('child_process').execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'electron', 'install.js')], { stdio: 'inherit' });
    if (!fs.existsSync(path.join(electronDist, 'LICENSE'))) throw new Error('Electron\'s licence files are missing from node_modules/electron/dist after running its installer');
  }
  const electronVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  // LICENSE and the legal texts the Help > Legal menu opens (see main.js LEGAL_ITEMS) ride along in Contents/Resources.
  for (const f of ['LICENSE', 'NOTICE', 'LEGAL.md', 'PRIVACY.md', 'SECURITY.md']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.copyFileSync(path.join(electronDist, 'LICENSE'), path.join(dir, 'LICENSE.electron'));
  fs.copyFileSync(path.join(electronDist, 'LICENSES.chromium.html'), path.join(dir, 'LICENSES.chromium.html'));
  let md = `# Runcom third-party notices\n\nRuncom ${pkg.version} is licensed under the Apache License, Version 2.0 (see LICENSE and NOTICE). It includes the following third-party software.\nGenerated by scripts/build.js from package-lock.json and the installed packages.\n\n`;
  md += `## Electron ${electronVersion}\n\nMIT. Includes Chromium and Node.js: the Electron licence is in LICENSE.electron and the Chromium and other third-party licences are in LICENSES.chromium.html (both in this folder).\n\n`;
  for (const key of productionPackages().sort()) {
    const d = path.join(ROOT, key);
    const p = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
    md += `## ${p.name} ${p.version}\n\nLicence: ${typeof p.license === 'string' ? p.license : JSON.stringify(p.license || 'see package')}\n\n`;
    const files = fs.readdirSync(d).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f) && fs.statSync(path.join(d, f)).isFile());
    if (!files.length) md += `(no licence file in the package)\n\n`;
    for (const f of files) md += `### ${f}\n\n\`\`\`\n${fs.readFileSync(path.join(d, f), 'utf8').trim()}\n\`\`\`\n\n`;
  }
  fs.writeFileSync(path.join(dir, 'THIRD_PARTY_NOTICES.md'), md);
}

// ---------- signing and notarization (only when credentials are present) ----------
function signingConfig() {
  const identity = process.env.APPLE_SIGNING_IDENTITY || '';
  const keys = ['ASC_KEY_PATH', 'ASC_KEY_ID', 'ASC_ISSUER_ID'];
  const have = keys.filter((k) => process.env[k]);
  if (have.length && have.length < keys.length) fail(`notarization credentials are incomplete: set all of ${keys.join(', ')} (missing: ${keys.filter((k) => !process.env[k]).join(', ')})`);
  const notarize = have.length === keys.length;
  if (notarize && !identity) fail('notarization credentials are set but APPLE_SIGNING_IDENTITY is not: an app cannot be notarized unsigned');
  if (notarize && !fs.existsSync(process.env.ASC_KEY_PATH)) fail(`ASC_KEY_PATH does not exist: ${process.env.ASC_KEY_PATH}`);
  const out = { identity, notarize };
  if (!identity) {
    console.log('\n*** SIGNING SKIPPED: APPLE_SIGNING_IDENTITY is not set. This build is unsigned and not notarized; macOS Gatekeeper will block it on other Macs. ***');
  } else {
    console.log(`\nSigning with "${identity}" (hardened runtime).`);
    console.log(notarize ? 'Notarization: on (App Store Connect API key).' : '*** NOTARIZATION SKIPPED: ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID are not all set. The app is signed but not notarized. ***');
  }
  return out;
}

async function buildOne(packager, arch, outDir, sign, noticesDir) {
  console.log(`\n=== ${PRODUCT} ${pkg.version} for darwin-${arch} ===`);
  const ignore = makeIgnore(arch);
  const refProblems = checkReferences(ignore);
  if (refProblems.length) fail('the allow-list and the code disagree:\n  - ' + refProblems.join('\n  - '));
  const opts = {
    dir: ROOT,
    name: PRODUCT,
    platform: 'darwin',
    arch,
    out: outDir,
    overwrite: true,
    asar: false, // the pane shell runs bin/ from disk, so the app stays an unpacked folder
    icon: path.join(ROOT, 'assets', 'icon'), // packager adds the .icns itself
    appBundleId: 'com.venkhub.gridterm',
    appVersion: pkg.version,
    prune: true,
    ignore,
    extraResource: ['LICENSE', 'NOTICE', 'LICENSE.electron', 'LICENSES.chromium.html', 'THIRD_PARTY_NOTICES.md', 'LEGAL.md', 'PRIVACY.md', 'SECURITY.md'].map((f) => path.join(noticesDir, f)),
    // Electron fuses, flipped before signing. Off: NODE_OPTIONS and --inspect / --inspect-brk in the packaged app.
    // RunAsNode stays ON on purpose: bin/gridterm and the launcher run the CLI as
    // `ELECTRON_RUN_AS_NODE=1 Runcom gridterm.js`, so disabling it would break the runcom command.
    afterCopy: [async ({ buildPath }) => {
      const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
      await flipFuses(path.resolve(buildPath, '..', '..', '..'), {
        version: FuseVersion.V1,
        resetAdHocDarwinSignature: arch === 'arm64',
        [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
        [FuseV1Options.EnableNodeCliInspectArguments]: false,
      });
    }],
    // Runs before signing: a wrong-architecture or missing native module stops the build here.
    afterPrune: [async ({ buildPath }) => {
      // Ship the node-pty compiled here from the patched source, not the stock prebuilt one. Before signing.
      for (const f of ['pty.node', 'spawn-helper']) {
        const to = path.join(buildPath, 'node_modules', 'node-pty', 'prebuilds', `darwin-${arch}`, f);
        fs.copyFileSync(path.join(ROOT, 'node_modules', 'node-pty', 'build', 'Release', f), to);
        fs.chmodSync(to, 0o755);
      }
      const problems = checkNativeArch(buildPath, arch);
      if (problems.length) throw new Error('native modules do not match darwin-' + arch + ':\n  - ' + problems.join('\n  - '));
    }],
  };
  if (sign.identity) {
    opts.osxSign = {
      identity: sign.identity,
      continueOnError: false, // packager's default is to warn and ship an unsigned app
      optionsForFile: () => ({ hardenedRuntime: true, entitlements: path.join(__dirname, 'entitlements.mac.plist') }),
    };
    if (sign.notarize) opts.osxNotarize = { appleApiKey: process.env.ASC_KEY_PATH, appleApiKeyId: process.env.ASC_KEY_ID, appleApiIssuer: process.env.ASC_ISSUER_ID };
  }
  const paths = await packager(opts);
  const appPath = path.join(paths[0], `${PRODUCT}.app`);
  const problems = checkApp(appPath, arch);
  if (problems.length) fail(`bundle check failed for ${appPath}:\n  - ` + problems.join('\n  - '));
  console.log(`bundle check passed: ${appPath}`);
  if (arch === process.arch) execFileSync(process.execPath, [path.join(__dirname, 'test-pty-packaged.js'), appPath, '--leak-only'], { stdio: 'inherit', timeout: 60000 });
  return appPath;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const stale = require('./patch-node-pty').stale();
  if (stale) fail(stale);
  const outDir = path.resolve(ROOT, o.out);
  const { packager } = await import('@electron/packager');
  const sign = signingConfig();
  const noticesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runcom-notices-'));
  try {
    writeNotices(noticesDir);
    for (const arch of o.arch === 'all' ? RELEASE_ARCHS : [o.arch]) await buildOne(packager, arch, outDir, sign, noticesDir);
  } finally {
    fs.rmSync(noticesDir, { recursive: true, force: true });
  }
  console.log('\nDone.');
}

main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
