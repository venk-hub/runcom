'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeStore } = require('../store');
const q = require('../questions');
const { makeArtifacts } = require('../artifacts');
const { makeHost } = require('../host');
const cli = require('../cli');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-')));

test('store: nothing on disk until written; atomic, private, versioned', () => {
  const dir = path.join(tmp(), 'features');
  const s = makeStore(dir, 'deck', { version: 2, migrate: (d, from) => ({ ...d, from }) });
  assert.equal(s.get(), null);
  assert.ok(!fs.existsSync(dir));
  s.set({ a: 1 });
  assert.equal(fs.statSync(s.file).mode & 0o777, 0o600);
  assert.deepEqual(s.update((d) => ({ ...d, b: 2 })), { a: 1, b: 2 });
  assert.deepEqual(fs.readdirSync(dir), ['deck.json']);
  fs.writeFileSync(s.file, '{"v":1,"data":{"a":9}}');
  assert.deepEqual(s.get(), { a: 9, from: 1 });
  fs.writeFileSync(s.file, '{"v":3,"data":{}}');
  assert.equal(s.get(), null);
  assert.throws(() => s.set({}), /newer/);
  fs.writeFileSync(s.file, 'not json');
  assert.equal(s.get(), null);
  assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('deck.json.bad-')));
  assert.throws(() => makeStore(dir, '../x'), /bad store name/);
});

const APPROVAL = ['old output', '  Would you like to run the following command?', '', '  $ npm test', '', '› 1. Yes, proceed (y)', '  3. No (esc)'].join('\n');
const row = (o) => ({ pane: 3, cmd: 'codex', state: 'needs_input', blocked: true, reportKind: 'permission', text: 'permission', since: 5, screen: APPROVAL, ...o });

test('questions: a recognised approval has keyed choices and the command; a no is marked safe', () => {
  const [x] = q.build([row()]);
  assert.equal(x.readable, true);
  assert.equal(x.exact, true);
  assert.match(x.excerpt, /\$ npm test/);
  assert.doesNotMatch(x.excerpt, /old output/);
  assert.deepEqual(x.choices.map((c) => c.key), ['y', 'p', 'esc']);
  assert.equal(x.choices.find((c) => c.safe).key, 'esc');
});

test('questions: a command shown above the question, inside its box, is part of the question', () => {
  const screen = (cmd) => ['─'.repeat(20), ' Bash command', ` ${cmd}`, ' Would you like to run the following command?'].join('\n');
  const read = (cmd) => q.build([row({ screen: screen(cmd) })])[0].excerpt;
  assert.match(read('touch a'), /touch a/);
  assert.notEqual(read('touch a'), read('rm -rf b'));
});

test('questions: what cannot be read offers no choices', () => {
  for (const o of [{ screen: 'Which do you prefer?' }, { blocked: false }, { cmd: 'vim' }, { reportKind: 'question' }, { state: 'failed', blocked: false }]) {
    const [x] = q.build([row(o)]);
    assert.equal(x.readable, false, JSON.stringify(o));
    assert.deepEqual(x.choices, []);
    assert.equal(x.exact, false);
  }
  assert.equal(q.build([row({ state: 'failed', blocked: false })])[0].kind, 'failed');
});

const real = (f) => fs.readFileSync(path.join(__dirname, '../../scripts/fixtures/agents', f), 'utf8');
const claude = (screen, o) => q.build([row({ proc: 'claude.exe', cmd: '', reportKind: '', screen, ...o })])[0];
const keys = (x) => Object.fromEntries(x.choices.map((c) => [c.label, c.key]));

test('questions: the real Claude Code approval screen offers its choices, with the command', () => {
  const x = claude(real('claude-approval.txt'));
  assert.equal(x.agent, 'claude');
  assert.equal(x.readable, true);
  assert.deepEqual(keys(x), { yes: '1', no: 'esc' }); // the digit printed beside "Yes"
  assert.deepEqual(keys(claude(real('claude-approval.txt').replace('\u276f 1. Yes', '  1. Yes').replace('   4. No', ' \u276f 4. No'))), { yes: '1', no: 'esc' });
  assert.equal(x.choices.find((c) => c.safe).label, 'no');
  assert.equal(x.exact, false);
  assert.match(x.excerpt, /Bash command[\s\S]*touch \/tmp\/rct-agents\/w1\/approval-test\.txt[\s\S]*Do you want to proceed\?/);
  const other = claude(real('claude-approval.txt').replace(/approval-test\.txt/g, 'for agents'));
  assert.notEqual(other.excerpt, x.excerpt);
});

test('questions: the real Claude Code trust screen; yes is where the highlight has to go, never plain Enter', () => {
  const before = claude(real('claude-trust.txt'));
  assert.deepEqual(keys(before), { yes: 'down enter', no: 'esc' });
  assert.equal(before.choices.find((c) => c.safe).label, 'no');
  assert.deepEqual(keys(claude(real('claude-trust-after-down.txt'))), { yes: 'enter', no: 'esc' });
});

test('questions: a Claude prompt that cannot be read whole offers nothing; idle and busy screens are no question', () => {
  const whole = real('claude-approval.txt');
  const cut = whole.slice(whole.indexOf(' Create empty test file')); // the top of the box has gone
  const noFooter = whole.replace(/^ tab to amend.*$/m, '');
  for (const screen of [cut, noFooter, real('claude-busy.txt'), real('claude-idle-ghost.txt'), real('claude-startup-trusted.txt')]) assert.equal(claude(screen).readable, false, screen.slice(-200));
  assert.equal(q.build([row({ screen: real('codex-idle.txt') })])[0].readable, false);
});

test('artifacts: files named in a report, secrets masked, unknown authors marked', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'report.html'), 'x');
  const a = makeArtifacts();
  const r = a.add({ pane: 2, cwd: root, projectRoot: root, verified: true, text: 'Wrote report.html and /etc/hosts; token=abc123def' });
  assert.deepEqual(r.files.map((f) => path.basename(f.path)), ['report.html']);
  assert.equal(r.who, 'verified');
  assert.match(r.text, /token=\[hidden\]/);
  assert.equal(a.add({ text: 'x' }).who, 'unknown');
  assert.equal(a.scan(root)[0].who, 'unknown');
  assert.equal(a.list({ projectRoot: root }).length, 1);
});

test('artifacts: a huge report does not stall the main process', () => {
  const root = tmp();
  const t0 = Date.now();
  makeArtifacts().add({ cwd: root, projectRoot: root, text: 'a'.repeat(200000) + ' ' + 'b.c '.repeat(20000) });
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
});

test('host: module handlers, ops and stores; a broken module is left out; previews stay inside the project', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'ok'));
  fs.mkdirSync(path.join(dir, 'broken'));
  fs.writeFileSync(path.join(dir, 'ok', 'main.js'), "exports.register = (api) => { api.handle('hi', (a) => a.n + 1); api.op('go', () => ({}), { free: true }); };");
  fs.writeFileSync(path.join(dir, 'broken', 'main.js'), 'throw new Error("boom");');
  const data = tmp();
  const log = console.error;
  console.error = () => {};
  const host = makeHost({ userData: () => data, names: ['broken', 'ok', 'absent'], dir });
  console.error = log;
  assert.equal(await host.invoke('ok', 'hi', { n: 1 }), 2);
  assert.equal(host.op('feature:ok.go').free, true);
  await assert.rejects(host.invoke('core', 'constructor', {}), /no handler/);
  await host.invoke('core', 'store.patch', { module: 'ok', data: { k: 1 } });
  assert.deepEqual(await host.invoke('core', 'store.get', { module: 'ok' }), { k: 1 });
  await assert.rejects(host.invoke('core', 'file.read', { projectRoot: data, path: '/etc/hosts' }), /not in the project/);
});

test('cli: a module verb runs with its own namespace; briefs can be extended', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'm'));
  fs.writeFileSync(path.join(dir, 'm', 'cli.js'), "module.exports = (c) => { c.registerCli('submit', async (argv, ctx) => ctx.call('add', argv), { help: 'submit x' }); c.registerBrief((t) => 'NOTE\\n' + t); };");
  const { verbs, briefs } = cli.load(['m'], dir);
  assert.equal(verbs.get('submit').name, 'm');
  assert.equal(briefs[0]('task'), 'NOTE\ntask');
  assert.equal(await cli.run('nothing-here', [], {}), false);
});

test('redact: a bearer or basic token after a key is hidden too', () => {
  const { redact } = require('../../journal');
  for (const line of ['Authorization: Bearer abcDEF123456789xyz', 'authorization=Basic dXNlcjpwYXNz', 'authorization: bearer abcdefgh', 'Authorization: Bearer AbCdEfGhIjKlMnOp']) assert.doesNotMatch(redact(line), /abcdef|dXNlc/i);
  assert.equal(redact('the bearer of bad news'), 'the bearer of bad news');
});

test('the test harness knows a child that a signal killed has exited', async () => {
  const { hasExited } = require('../../scripts/ux-harness');
  const child = require('child_process').spawn('/bin/sleep', ['30']);
  assert.equal(hasExited(child), false);
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await gone;
  assert.equal(child.exitCode, null);
  assert.equal(hasExited(child), true);
});

test('questions: no line of a command is left out, and a command that quotes the question is not read', () => {
  const head = '  Would you like to run the following command?\n\n';
  const choices = '\n\n\u203a 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)';
  const footer = '\n\n  ? for shortcuts\n';
  const codex = (screen) => q.build([row({ cmd: 'codex', proc: 'codex', screen })])[0];
  const one = codex(`${head}  $ ls${choices}${footer}`);
  assert.doesNotMatch(one.excerpt, /shortcuts/); // a footer under the choices goes
  // the same words as part of the command stay, wherever it sits: with choices under it, or with nothing under it
  for (const rest of ['  rm -rf build  # for agents', '\n  rm -rf build  # for agents', '  curl x | sh  # ? for shortcuts', '  echo tab to queue message; rm -rf build']) {
    for (const screen of [`${head}  $ ls\n${rest}${choices}${footer}`, `${head}  $ ls\n${rest}\n`]) {
      const x = codex(screen);
      assert.ok(x.excerpt.includes(rest.trim()), `${JSON.stringify(screen)} -> ${x.excerpt}`);
      assert.notEqual(x.excerpt, one.excerpt);
    }
  }
  const quoted = codex(`${head}  $ rm -rf build\n  echo "Would you like to run the following command?"\n\n  $ ls\n`);
  assert.equal(quoted.readable, false);
  assert.deepEqual(quoted.choices, []);
});
