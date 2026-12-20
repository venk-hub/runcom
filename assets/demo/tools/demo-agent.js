// demo-agent: a scripted stand-in for an AI coding agent, used by Runcom's guided demo when no agent is installed
// (or when you pick it). There is no AI here and nothing goes over the network. It reports its state the way real
// agents do (OSC 7501: working / blocked / done), and the driver uses the real `runcom` command to start the two
// workers, so every badge, coach mark and permission question in the demo is the real thing.
// It only reads and writes files inside the demo folder it was started in.
//
//   ./demo-agent driver <tests pane id> <docs pane id>   waits for a request (typed for you), then drives the workers
//   ./demo-agent work --tests <id> --docs <id> --driver <id> --token <t>   a worker; its role comes from the pane it
//                                           runs in; <t> is the reply token runcom send made for this task
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..'); // the demo folder
// This program as a shell command that works from any folder (a login profile may cd elsewhere, and another folder
// may hold its own demo-agent), yet stays short on screen: ~/"Runcom Demo"/demo-agent. Double quotes, because the
// driver shows the line it sends inside single quotes.
const shq = (s) => (/^[\w.\/-]+$/.test(s) ? s : `"${s.replace(/["\\$`]/g, '\\$&')}"`);
const HOME = os.homedir();
const SELF = `${ROOT.startsWith(HOME + '/') ? `~/${shq(ROOT.slice(HOME.length + 1))}` : shq(ROOT)}/demo-agent`;
const out = (s = '') => process.stdout.write(s + '\n');
const C = { dim: '\x1b[90m', g: '\x1b[32m', c: '\x1b[36m', y: '\x1b[33m', r: '\x1b[31m', b: '\x1b[1m', x: '\x1b[0m' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
// OSC 7501: what this program is doing, for the pane's badge.
function report(state, msg, extra = '') {
  process.stdout.write(`\x1b]7501;state=${state}:app=demo-agent${msg ? `:msg=${b64(msg)}` : ''}${extra}\x07`);
}

// The real runcom CLI of the Runcom this pane belongs to (no node needed: Runcom's own binary runs it).
function runcom(args, quiet = false) {
  if (!quiet) out(`${C.c}  $ runcom ${args.map((a, i) => (args[i - 1] === '--token' ? '<task token>' : /[\s'{}]/.test(a) ? `'${a}'` : a)).join(' ')}${C.x}`);
  return new Promise((resolve) => {
    const exe = process.env.GRIDTERM_EXE || process.execPath;
    const cli = process.env.GRIDTERM_CLI;
    if (!cli) { out(`${C.r}    not in a Runcom pane${C.x}`); return resolve({ code: 1, text: '' }); }
    execFile(exe, [cli, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15 * 60 * 1000 }, (err, so, se) => {
      const text = `${so || ''}${se || ''}`.trim();
      if (!quiet) text.split('\n').filter(Boolean).forEach((l) => out(`${C.dim}    ${l}${C.x}`));
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, text });
    });
  });
}

// How a worker shows the driver that its report answers this task: the token that `runcom send` put into its
// command line (where the brief says {token}). A pane that can prove who it is is marked (verified) anyway.
const tokenArgs = (t) => (t ? ['--token', t] : []);

// One line of input, typed by the person (or by Runcom for them), with the cursor at the end.
// onReady runs once keys are read one by one (raw mode), so text typed after it is echoed once, by us.
function readLine(prompt, onReady) {
  return new Promise((resolve) => {
    let buf = '';
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdout.write(prompt);
    const onData = (d) => {
      for (const ch of d) {
        if (ch === '\x03') { out('^C'); process.exit(130); }
        if (ch === '\r' || ch === '\n') {
          if (!buf.trim()) continue;
          process.stdin.off('data', onData);
          process.stdin.pause();
          if (process.stdin.isTTY) process.stdin.setRawMode(false);
          out('');
          return resolve(buf);
        }
        if (ch === '\x7f' || ch === '\b') { if (buf) { buf = buf.slice(0, -1); process.stdout.write('\b \b'); } continue; }
        if (ch === '\x15') { process.stdout.write('\b \b'.repeat(buf.length)); buf = ''; continue; }
        if (ch < ' ' || ch === '\x1b') continue;
        buf += ch;
        process.stdout.write(ch);
      }
    };
    process.stdin.on('data', onData);
    process.stdin.resume();
    if (onReady) onReady();
  });
}
// One key: y (or Enter) allows, n refuses.
function readYesNo() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    const onData = (d) => {
      const k = d[0];
      if (k === '\x03') { out('^C'); process.exit(130); }
      const yes = k === 'y' || k === 'Y' || k === '\r' || k === '1';
      const no = k === 'n' || k === 'N' || k === '\x1b' || k === '2';
      if (!yes && !no) return;
      process.stdin.off('data', onData);
      process.stdin.pause();
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      resolve(yes);
    };
    process.stdin.on('data', onData);
    process.stdin.resume();
  });
}

// ----- the sample project's tests, run in-process (the same five checks as test/cart.test.js) -----
function runTests() {
  const file = path.join(ROOT, 'src', 'cart.js');
  delete require.cache[require.resolve(file)];
  const { subtotal, total } = require(file);
  const items = [{ name: 'mug', price: 20, qty: 2 }, { name: 'tea', price: 10, qty: 1 }];
  const checks = [
    ['subtotal adds up price times quantity', () => subtotal(items), 50],
    ['total without a code is the subtotal', () => total(items), 50],
    ['WELCOME10 takes 10% off', () => total(items, 'WELCOME10'), 45],
    ['VIP25 takes 25% off', () => total(items, 'VIP25'), 37.5],
    ['an unknown code changes nothing', () => total(items, 'NOPE'), 50],
  ];
  return checks.map(([name, f, want]) => { let got; try { got = f(); } catch (e) { got = e.message; } return { name, ok: got === want, got, want }; });
}

async function tests(driver, token = '') {
  report('working', 'Running the test suite', ':progress=10');
  out(`${C.g}●${C.x} Running the test suite`);
  out(`${C.dim}  $ npm test${C.x}`);
  await sleep(1500);
  let res = runTests();
  res.forEach((t) => out(`  ${t.ok ? `${C.g}✔` : `${C.r}✖`}${C.x} ${t.name}${t.ok ? '' : `${C.dim}  (got ${t.got}, expected ${t.want})${C.x}`}`));
  const failed = res.filter((t) => !t.ok).length;
  out(`  ${res.length - failed} passed, ${failed ? `${C.r}${failed} failed${C.x}` : '0 failed'}`);
  await sleep(1500);
  if (failed) {
    report('working', 'Reading src/cart.js', ':progress=40');
    out(`${C.g}●${C.x} Reading src/cart.js`);
    await sleep(2000);
    out(`  A discount code is a percentage, but total() subtracts it as an amount: ${C.y}sub - off${C.x}`);
    report('working', 'Fixing total() in src/cart.js', ':progress=60');
    out(`${C.g}●${C.x} Editing src/cart.js ${C.dim}(+1 −1)${C.x}`);
    const file = path.join(ROOT, 'src', 'cart.js');
    const src = fs.readFileSync(file, 'utf8');
    const fixed = src.replace('return Math.round((sub - off) * 100) / 100;', 'return Math.round(sub * (100 - off)) / 100;');
    if (fixed !== src) fs.writeFileSync(file, fixed);
    await sleep(2000);
    report('working', 'Running the tests again', ':progress=90');
    out(`${C.g}●${C.x} Running the tests again`);
    await sleep(1200);
    res = runTests();
  }
  const ok = res.filter((t) => t.ok).length;
  out(`  ${C.g}${ok} passed${C.x}, ${res.length - ok} failed`);
  const summary = res.length === ok ? `${ok} passed` : `${res.length - ok} still failing`;
  report('done', summary);
  await runcom(['msg', String(driver), '--from', process.env.GRIDTERM_PANE || '', ...tokenArgs(token), `tests: total() took a percentage code off as an amount; fixed src/cart.js, ${summary}`]);
  out(`${C.dim}(demo-agent finished: this pane is a normal shell again)${C.x}`);
}

const CART_MD = `# How the cart works

\`src/cart.js\` has three things:

- **subtotal(items)**: adds up price × quantity for every line.
- **total(items, code)**: the subtotal, less the discount code's percentage, rounded to cents.
- **CODES**: the discount codes and the percentage each one takes off.

| Code | Takes off |
|---|---|
| WELCOME10 | 10% |
| VIP25 | 25% |

Example: a cart of two mugs at 20 and one tea at 10 has a subtotal of 50.
With WELCOME10 the total is 45; with VIP25 it is 37.5. An unknown code changes nothing.
`;

async function docs(driver, token = '') {
  report('working', 'Reading src/cart.js', ':progress=20');
  out(`${C.g}●${C.x} Reading src/cart.js`);
  await sleep(3500);
  report('working', 'Drafting docs/cart.md', ':progress=50');
  out(`${C.g}●${C.x} Drafting docs/cart.md`);
  await sleep(5000);
  out('');
  out(`${C.y}Allow edit to docs/cart.md?${C.x}`);
  out(`  ${C.g}y${C.x}  Yes`);
  out(`  ${C.g}n${C.x}  No`);
  report('blocked', 'Allow edit to docs/cart.md?', ':kind=permission');
  const yes = await readYesNo();
  let summary;
  if (yes) {
    report('working', 'Writing docs/cart.md', ':progress=90');
    out(`${C.g}●${C.x} Writing docs/cart.md`);
    fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'docs', 'cart.md'), CART_MD);
    await sleep(1200);
    summary = 'Wrote docs/cart.md';
  } else {
    out('  Not allowed: nothing was written.');
    summary = 'Not allowed to write docs/cart.md';
  }
  report('done', summary);
  await runcom(['msg', String(driver), '--from', process.env.GRIDTERM_PANE || '', ...tokenArgs(token), `docs: ${summary}`]);
  out(`${C.dim}(demo-agent finished: this pane is a normal shell again)${C.x}`);
}

// What the driver trusts in its inbox: a report from inside its worker's pane (verified), or one that shows the task
// token it gave that worker ("task token matches"). It must also come from that worker's pane. Anything else is set
// aside (see runcom brief).
const TRUSTED = /^\((verified|unverified sender, task token matches)\)$/;
async function collectReports(panes, seconds = 120) { // panes: { tests: <id>, docs: <id> }
  const got = { accepted: [], aside: 0 };
  const end = Date.now() + seconds * 1000;
  while (Object.keys(panes).some((w) => !got.accepted.some((r) => r.who === w)) && Date.now() < end) {
    const box = await runcom(['inbox', '--wait', '--count', '1', '--timeout', String(Math.max(1, Math.ceil((end - Date.now()) / 1000)))], true);
    const parts = box.text.split(/^--- from pane (\S+) (\(.*\)) ---$/m); // [before, from, mark, text, from, mark, text, …]
    let seen = 0;
    for (let i = 1; i + 2 < parts.length; i += 3) {
      seen++;
      const from = parts[i];
      const mark = parts[i + 1];
      const text = parts[i + 2].trim();
      const who = /^(tests|docs):/.exec(text);
      if (TRUSTED.test(mark) && who && String(from) === String(panes[who[1]]) && !got.accepted.some((r) => r.who === who[1])) got.accepted.push({ who: who[1], text, mark });
      else got.aside++;
    }
    if (!seen) break;
  }
  return got;
}

async function driver(testsId, docsId) {
  out(`${C.b}demo-agent${C.x} ${C.dim}· a scripted stand-in for a coding agent: no AI, no account, works only in ${ROOT}${C.x}`);
  out('');
  await readLine(`${C.g}>${C.x} `, () => report('idle'));
  report('working', 'Briefing the workers');
  out(`${C.g}●${C.x} I'll start a worker in pane ${testsId} (tests) and one in pane ${docsId} (docs), then wait for both.`);
  out(`${C.dim}  Runcom asks you first, because this pane did not open those panes.${C.x}`);
  await sleep(800);
  const sent = await runcom(['send', `${testsId},${docsId}`, `${SELF} work --tests ${testsId} --docs ${docsId} --driver {driver} --token {token}`]);
  if (sent.code !== 0 && !/sent/.test(sent.text)) {
    report('error', 'Could not start the workers');
    out(`${C.r}✗${C.x} The workers were not started. Run ${SELF} driver ${testsId} ${docsId} to try again.`);
    return;
  }
  report('working', `Waiting on #${testsId} and #${docsId}`);
  out(`${C.g}●${C.x} Waiting for both workers.`);
  // `runcom wait` returns early when a pane asks something; say so, and keep waiting until both are done.
  let told = false;
  for (let i = 0; i < 400; i++) {
    const w = await runcom(['wait', `${testsId},${docsId}`, '--timeout', '600'], told);
    if (w.code === 3) { if (!told) out(`${C.y}●${C.x} A worker is asking you something. I'll keep waiting.`); told = true; await sleep(2000); continue; }
    if (w.code === 0 || w.code === 4) break;
    await sleep(1000);
  }
  const got = await collectReports({ tests: testsId, docs: docsId });
  await sleep(600);
  out('');
  out(`${C.g}●${C.x} ${C.b}Both workers finished.${C.x}`);
  for (const r of got.accepted) out(`  ${r.text} ${C.dim}· ${r.mark}${C.x}`);
  if (got.aside) out(`${C.y}●${C.x} I set aside ${got.aside} message${got.aside === 1 ? '' : 's'} that did not show a matching task token: a claim, not a report.`);
  report('done', 'Both workers finished');
  out(`${C.dim}(demo-agent finished: this pane is a normal shell again)${C.x}`);
}

async function main() {
  const [role, ...args] = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : ''; };
  const okId = (v) => /^\d{1,6}$/.test(String(v));
  const okTok = (v) => /^[\w-]{8,200}$/.test(String(v || ''));
  if (role === 'driver' && okId(args[0]) && okId(args[1])) return driver(args[0], args[1]);
  if (role === 'work' && okId(opt('tests')) && okId(opt('docs')) && okId(opt('driver'))) {
    const me = process.env.GRIDTERM_PANE;
    const tok = okTok(opt('token')) ? opt('token') : '';
    if (me === opt('tests')) return tests(opt('driver'), tok);
    if (me === opt('docs')) return docs(opt('driver'), tok);
    out('demo-agent: this pane is neither the tests pane nor the docs pane');
    return;
  }
  out('usage: ./demo-agent driver <tests pane> <docs pane>');
  process.exitCode = 2;
}
main().catch((err) => { report('error', 'demo-agent failed'); out(`demo-agent: ${err.message}`); process.exitCode = 1; });
