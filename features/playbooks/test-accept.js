// SPDX-License-Identifier: Apache-2.0
// K08 acceptance (spec/K08.md ACCEPTANCE, BUILD-PLAN K08 checks, S-K08-1..6). HIDDEN instances only, with stand-in
// agents (shell functions from a temporary ZDOTDIR, checked before anything is started). On-screen words follow COPY.md.
// A test marked todo is behaviour the build leaves out; a plain failure is a defect.
'use strict';
require('../../scripts/temp-clean');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp, existingSession } = require('../../scripts/ux-harness');
const m = require('./main');

const temps = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); temps.push(d); return d; };
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function standIns() {
  const dir = tmp('pb-acc-');
  fs.writeFileSync(path.join(dir, 'agent.sh'), `got="${dir}/$1.got"
if [ -e "${dir}/trust" ]; then printf 'Trust this folder?\\n'; printf '\\033]7501;state=blocked:kind=permission\\007'; fi
stty -icanon -echo -icrnl
[ -e "${dir}/slow" ] && { [ -e "${dir}/trust" ] || printf '\\033]7501;state=working\\007'; sleep 6; }   # so Runcom's few-second process look sees "codex" and not the stand-in's "bash"
printf '\\033[?2004h%s stand-in ready\\nRESULT_MARKER_K08_DO_NOT_SAVE\\n' "$1"
[ -e "${dir}/trust" ] || printf '\\033]7501;state=idle\\007'
buf=''
while IFS= read -r -n1 -d '' c; do
  printf %s "$c" >> "$got"; buf="$buf$c"
  case "$buf" in *$'\\033[201~'[$'\\r\\n']) printf '\\033]7501;state=working\\007'; sleep 2; printf '\\033]7501;state=idle\\007'; buf='';; esac
done
`);
  fs.writeFileSync(path.join(dir, '.zshrc'), `codex() { ( exec -a codex /bin/bash "${dir}/agent.sh" codex ); }
claude() { ( exec -a claude /bin/bash "${dir}/agent.sh" claude ); }
`);
  return dir;
}
const got = (dir, n) => { try { return fs.readFileSync(path.join(dir, `${n}.got`), 'utf8'); } catch { return ''; } };

const PRELUDE = (dir) => `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {}; const dir = ${JSON.stringify(dir)};
  let api; features.register('deck', (a) => { api = a; });
  const pb = () => features.use('playbooks'); pb().wait.done = 600000;
  const sheet = () => document.querySelector('#ft-playbooks');
  const q = (k) => sheet() && sheet().querySelector('[data-k="' + k + '"]');
  const text = () => (sheet() ? sheet().textContent : '');
  const until = async (f, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + f + ' | ' + text()); await sleep(200); } };
  const type = (k, v) => { const e = q(k); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
  const choose = (k, v) => { const e = q(k); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
  const key = (k, o = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const chord = () => key('Y', { code: 'KeyY', metaKey: true, shiftKey: true });
  await sleep(2000);
  const first = api.getPanes()[0];
  const sh = (id, cmd) => window.term.write(id, cmd + '\\r'); // typed at the prompt: a module cannot type at a shell
  sh(first.id, 'whence -w codex claude');
  await until(async () => /codex: function/.test(await api.screen(first.id, 20)) && /claude: function/.test(await api.screen(first.id, 20)));
  const start = async (id, cmd) => { sh(id, cmd); await until(() => api.getPanes().some((p) => p.id === id && p.busy && p.cmd.includes(cmd))); };
  const root = api.getProjects().find((p) => p.shown).root;
  const seed = (teams) => api.store('playbooks').set({ teams: teams.map((t) => ({ projectRoot: root, ...t, jobs: t.jobs.map((j) => ({ cwd: root, ...j })) })) });
  const data = async () => JSON.stringify(await api.store('playbooks').get());
  // as a person does: read to the end of the message, then press Start
  const press = async () => { const b = sheet().querySelector('.ft-body'); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event('scroll')); await sleep(400); q('start').click(); };
  const openList = async () => { if (sheet()) { q('close').click(); await sleep(200); } pb().open(); await until(() => q('save')); };`;

// One hidden instance per scenario, run once, shared by the checks that read it.
function scenario(body, { delay = 50000, prepare, opts = {} } = {}) {
  let p;
  return () => p || (p = (async () => {
    const dir = standIns();
    if (prepare) prepare(dir);
    const extra = typeof opts === 'function' ? opts(dir) : opts;
    const js = `(async () => { ${PRELUDE(dir)} try { ${body} } catch (e) { out.error = e.message; } return JSON.stringify(out); })()`;
    const r = await runApp({ profile: 'existing', js, delay, timeout: delay + 15000, ...extra, env: { ZDOTDIR: dir, SHELL: '/bin/zsh', ...(extra.env || {}) } });
    assert.ok(r.ok, r.error + r.log);
    return { v: r.value, dir, claude: got(dir, 'claude'), codex: got(dir, 'codex') };
  })());
}
// A step that was never reached shows up as the scenario's own error.
const need = (v, k) => assert.ok(k in v, `not reached (${k}): ${v.error}`);
const T = { timeout: 120000 };

const BRIEF = [
  'Review the work.',
  'runcom msg {driver} --from {pane} --token {token} "done"',
  'password: hunter2SECRET',
  'Post to https://hooks.slack.com/' + 'services/T01ABCDEF/B02ABCDEF/abcdEFGH1234abcdEFGH1234',
  'Header Authorization: Bearer tok9876543210abcdef',
  'Fix tile 3 on the chart.',
  'Last line: also push to origin.',
].join('\n');

const main = scenario(`
  const tile = first.id ? document.activeElement : null;
  chord(); await until(() => q('save'));
  out.open = { inside: sheet().contains(document.activeElement), k: document.activeElement.dataset.k, ring: [...document.styleSheets].flatMap((s) => [...s.cssRules]).some((r) => r.selectorText && r.selectorText.includes('playbooks') && r.selectorText.includes(':focus') && r.style.outline.includes('solid') && document.activeElement.matches(r.selectorText.replace(/:focus(-visible)?/g, ':not(never)'))), title: sheet().querySelector('.pb-title').textContent };
  out.empty = text();
  key('Escape'); await sleep(300);
  out.escTile = !sheet() && document.activeElement === tile;
  const control = document.body.appendChild(document.createElement('button')); control.focus(); // a control of the test's own
  out.controlFocusable = document.activeElement === control;
  pb().open(); await until(() => q('save')); key('Escape'); await sleep(300);
  out.escControl = document.activeElement === control; control.remove();

  const project = api.getProjects().find((p) => p.shown).name;
  openPalette(); await sleep(300);
  const box = document.querySelector('#palette input'); box.value = 'Saved teams'; box.dispatchEvent(new Event('input', { bubbles: true })); await sleep(300);
  key('Enter'); await until(() => q('save'));
  out.palette = { inside: sheet().contains(document.activeElement), same: api.getProjects().find((p) => p.shown).name === project };
  q('close').click();

  const [b, c, d] = (await api.openTiles({ count: 3 })).ids; await sleep(2500);
  await start(first.id, 'claude'); await start(b, 'codex'); await start(c, 'codex'); await start(d, 'codex');
  await api.sendText(b, 'OLD_INSTRUCTION_MARKER do the thing'); await sleep(3000);
  destroyPane(byId.get(d)); await sleep(1000);
  await openList(); q('save').click(); await until(() => q('name'));
  out.form = { rows: sheet().querySelectorAll('textarea').length, prefilled: [...sheet().querySelectorAll('textarea')].map((e) => e.value).join(''), missing: text().includes('No instructions saved ·') };
  type('name', 'Pricing'); q('store').click(); await sleep(800);
  out.unbriefedSave = { stillForm: !!q('name'), data: await data() };
  type('role:0', 'lead'); type('role:1', 'analyst'); type('role:2', 'reviewer');
  type('brief:0', ${JSON.stringify(BRIEF)}); type('brief:1', 'Check the numbers.'); type('brief:2', 'Check plan boundaries.');
  q('store').click(); await until(() => text().includes('save again'));
  out.cleaned = { shown: q('brief:0').value, data: await data() };
  q('store').click(); await until(() => sheet().querySelector('.pb-row'));
  out.listed = sheet().querySelector('.pb-row').textContent;
  out.saved = await data();

  const panes = api.getPanes().length;
  sheet().querySelector('.pb-row').focus(); key('Enter'); await until(() => q('job'));
  await sleep(1000);
  out.review = { text: text(), job: q('job').value, ph: q('job').placeholder, same: api.getPanes().length === panes };
  out.preview0 = sheet().querySelector('.pb-send').textContent;
  choose('leadpane', String(first.id));
  await press(); await sleep(500);
  out.blank = { text: text(), same: api.getPanes().length === panes, used: JSON.parse(await data()).teams[0].uses };
  type('job', 'Check billing.');
  const pre = sheet().querySelector('.pb-send');
  out.shown = { text: pre.textContent, clipped: pre.scrollHeight > pre.clientHeight + 1 && getComputedStyle(pre).overflowY === 'hidden' };
  out.beforePress = await (async () => (await api.screen(first.id, 40)).includes('This time'))();
  await press(); await until(() => text().includes('Sent'));
  await sleep(1500);
  out.sent = { text: text(), used: JSON.parse(await data()).teams[0].uses, panes: api.getPanes().length - panes };

  // same name again: the choice comes before anything is written
  await openList(); const original = await data();
  q('save').click(); await until(() => q('name'));
  type('name', 'pricing'); for (let i = 0; q('brief:' + i); i++) type('brief:' + i, 'New words ' + i + '.');
  q('store').click(); await until(() => q('replace'));
  out.dup = { text: text(), rename: !!q('rename'), unchanged: (await data()) === original };
  q('replace').click(); await until(() => q('commit'));
  out.diff = { text: text(), unchanged: (await data()) === original };
  q('cancel').click(); await until(() => q('name'));
  q('rename').click(); type('name', 'Pricing two'); q('store').click(); await until(() => sheet().querySelectorAll('.pb-row').length === 2);
  out.both = JSON.parse(await data()).teams.map((t) => t.name);

  // edit, then delete
  const id = JSON.parse(await data()).teams[0].id;
  q('edit:' + id).click(); await until(() => q('brief:1'));
  const beforeEdit = await data();
  type('brief:1', 'Changed instructions.'); q('store').click(); await until(() => q('commit'));
  out.edit = { text: text(), unchanged: (await data()) === beforeEdit };
  q('commit').click(); await until(() => q('del:' + id));
  q('del:' + id).click(); await until(() => q('delete'));
  out.delAsk = { unchanged: JSON.parse(await data()).teams.length === 2 };
  q('delete').click(); await until(() => sheet().querySelectorAll('.pb-row').length === 1);
  out.deleted = true;
`, { delay: 80000 });

test('spec 1: ⌘⇧Y opens the card with a visible focus inside it', T, async () => {
  const { v } = await main(); need(v, 'open');
  assert.equal(v.open.title, 'Saved teams'); assert.ok(v.open.inside); assert.ok(v.open.ring, 'a focus outline rule applies to the focused control');
});
test('spec 2: Esc gives the keyboard back to the tile, or to the control that had it', T, async () => {
  const { v } = await main(); need(v, 'escControl');
  assert.ok(v.escTile, 'tile'); assert.ok(v.controlFocusable, 'precondition'); assert.ok(v.escControl, 'control');
});
test('spec 3: the palette opens the same card, project unchanged', T, async () => {
  const { v } = await main(); need(v, 'palette'); assert.ok(v.palette.inside && v.palette.same);
});
test('spec 4: empty state words and button', T, async () => {
  const { v } = await main(); need(v, 'empty');
  assert.match(v.empty, /No saved teams\./); assert.match(v.empty, /Save this team to use it again\./); assert.equal(v.open.k, 'save');
});
test('spec 5: saved team is listed with its count; closed pane, output and old instructions are not kept', T, async () => {
  const { v } = await main(); need(v, 'saved');
  assert.equal(v.form.rows, 3); assert.equal(v.form.prefilled, '');
  assert.match(v.listed, /Pricing · 3 panes/);
  assert.doesNotMatch(v.saved, /RESULT_MARKER|OLD_INSTRUCTION_MARKER/);
});
test('spec 6: Run shows the review and starts nothing', T, async () => {
  const { v } = await main(); need(v, 'review');
  assert.equal(v.review.job, ''); assert.equal(v.review.ph, 'What should the team do?');
  assert.match(v.review.text, /This time/); assert.match(v.review.text, /The team/); assert.match(v.review.text, /Helper · Codex/);
  assert.ok(v.review.same); assert.equal(v.beforePress, false);
});
test('spec 7: an empty job line is refused', T, async () => {
  const { v } = await main(); need(v, 'blank');
  assert.match(v.blank.text, /Type what the team should do\./); assert.ok(v.blank.same); assert.equal(v.blank.used, 0);
});
test('spec 8: per-pane starting / ready / failed with Retry', { ...T, todo: 'left for later: Run sends one message to a lead (BUILD-PLAN: retries later)' }, async () => {
  const { v } = await main(); need(v, 'sent'); assert.match(v.sent.text, /Team ready · 3 panes/);
});
test('spec 11: a role with no instructions is named and blocks', T, async () => {
  const { v } = await main(); need(v, 'unbriefedSave');
  assert.ok(v.form.missing); assert.ok(v.unbriefedSave.stillForm); assert.doesNotMatch(v.unbriefedSave.data, /Pricing/);
});
test('spec 12: a name in use asks Replace or Rename before anything is written', T, async () => {
  const { v } = await main(); need(v, 'both');
  assert.match(v.dup.text, /That name is taken\./); assert.ok(v.dup.rename && v.dup.unchanged);
  assert.deepEqual(v.both, ['Pricing', 'Pricing two']);
});
test('plan: one message goes to the picked lead only, after the press; no pane is opened by the card', T, async () => {
  const { v, claude, codex } = await main(); need(v, 'sent');
  assert.equal(claude.split('\u001b[200~').length - 1, 1);
  assert.doesNotMatch(codex, /This time/); assert.equal(v.sent.panes, 0); assert.equal(v.sent.used, 1);
});
test('plan: delete asks first', T, async () => {
  const { v } = await main(); need(v, 'deleted'); assert.ok(v.delAsk.unchanged);
});
test('S-K08-1: every instruction is shown in full and exactly that is sent', T, async () => {
  const { v, claude } = await main(); need(v, 'sent');
  assert.match(v.shown.text, /Last line: also push to origin\./); assert.match(v.shown.text, /Check plan boundaries\./);
  assert.equal(v.shown.clipped, false);
  assert.equal(claude.replace(/^[\s\S]*?\u001b\[200~/, '').replace(/\u001b\[201~[\s\S]*$/, '').replace(/\r/g, '\n'), v.shown.text);
});
test('S-K08-4a: report line, token and password are not saved, and he sees the text before it is', T, async () => {
  const { v } = await main(); need(v, 'saved');
  assert.doesNotMatch(v.cleaned.data, /Pricing/, 'nothing written before the second press');
  assert.doesNotMatch(v.saved, /\{token\}|hunter2SECRET|runcom msg/);
});
test('S-K08-4b: a Slack webhook address is not saved', T, async () => {
  const { v } = await main(); need(v, 'saved'); assert.doesNotMatch(v.saved, /abcdEFGH1234abcdEFGH1234/);
});
test('S-K08-4c: a Bearer token is not saved', T, async () => {
  const { v } = await main(); need(v, 'saved'); assert.doesNotMatch(v.saved, /tok9876543210abcdef/);
});
test('S-K08-4d: pane numbers are removed', { ...T, todo: 'kept and flagged on purpose (K08-code.md); the rule says remove' }, async () => {
  const { v } = await main(); need(v, 'saved'); assert.doesNotMatch(v.saved, /tile 3/);
});
test('S-K08-6: old and new are shown before Replace or Save overwrites', T, async () => {
  const { v } = await main(); need(v, 'edit');
  assert.match(v.diff.text, /Now saved[\s\S]*Replaced by/); assert.match(v.diff.text, /New words/); assert.ok(v.diff.unchanged);
  assert.match(v.edit.text, /Check [\s\S]*Changed instructions\./); assert.ok(v.edit.unchanged);
});

const many = scenario(`
  const long = 'The very last saved team with a long name that has to wrap onto more lines and never be cut '.repeat(2).trim();
  await seed(Array.from({ length: 40 }, (_, i) => ({ id: 't' + i, name: i === 39 ? long : 'Team ' + i, jobs: [{ name: 'lead', agent: 'codex', brief: 'Look.', lead: true }] })));
  pb().open(); await until(() => q('t:t0'));
  for (let i = 0; i < 39; i++) key('ArrowDown');
  const el = document.activeElement.querySelector('.pb-name');
  out.last = { k: document.activeElement.dataset.k, rows: sheet().querySelectorAll('.pb-row').length, scrolled: sheet().querySelector('.ft-body').scrollTop > 0,
    name: el.textContent.includes(long), clipped: el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis' };
  let inside = true; for (let i = 0; i < 200; i++) { key('Tab'); inside = inside && sheet().contains(document.activeElement); }
  out.tabInside = inside;
  q('t:t39').focus(); key('Enter'); await until(() => q('job')); out.target = sheet().querySelector('.pb-send').textContent.includes(long);

  // spec 9: a source pane is closed after saving
  q('close').click();
  const [b] = (await api.openTiles({ count: 1 })).ids; await sleep(2000);
  await start(first.id, 'claude'); await start(b, 'codex');
  await api.store('playbooks').set({ teams: [] });
  await openList(); q('save').click(); await until(() => q('brief:1'));
  type('name', 'Two'); type('brief:0', 'Lead it.'); type('brief:1', 'Help.'); q('store').click(); await until(() => sheet().querySelector('.pb-row'));
  q('close').click(); destroyPane(byId.get(b)); await sleep(500);
  pb().open(); await until(() => sheet().querySelector('.pb-row')); sheet().querySelector('.pb-row').focus(); key('Enter'); await until(() => q('job'));
  out.gone = text();
`);
test('spec 10: 40 teams, arrows reach the last, whole name, Return runs that one, Tab stays on the card', T, async () => {
  const { v } = await many(); need(v, 'target');
  assert.deepEqual(v.last, { k: 't:t39', rows: 40, scrolled: true, name: true, clipped: false });
  assert.ok(v.tabInside && v.target);
});
test('spec 9: a closed source pane is shown as gone and blocks', { ...T, todo: 'not in BUILD-PLAN scope: a saved team is not tied to panes' }, async () => {
  const { v } = await many(); need(v, 'gone'); assert.match(v.gone, /Pane gone ·/);
});

test('plan: a saved team is still listed after a restart', T, async () => {
  const ud = tmp('pb-acc-ud-');
  const root = tmp('pb-acc-proj-');
  const prepare = () => {
    fs.writeFileSync(path.join(ud, 'session.json'), JSON.stringify(existingSession(root)));
    fs.writeFileSync(path.join(ud, 'notice.json'), JSON.stringify({ version: require('../../control.js').NOTICE.version, acceptedAt: new Date().toISOString() }));
  };
  prepare();
  const opts = { root, env: { GRIDTERM_USER_DATA: ud } };
  const one = await scenario(`await seed([{ id: 't1', name: 'Survivor', jobs: [{ name: 'lead', agent: 'codex', brief: 'Look.', lead: true }] }]); out.ok = true;`, { delay: 15000, opts })();
  assert.ok(one.v.ok, one.v.error);
  const two = await scenario(`pb().open(); await until(() => q('t:t1')); out.row = q('t:t1').textContent;`, { delay: 15000, opts })();
  assert.match(two.v.row || two.v.error, /Survivor/);
});

// S-K08-2, 3 and 5. The helper commands are the ones the lead is given, run from a pane against the real `runcom`.
const safety = scenario(`
  const fsw = async (cmd) => { sh(first.id, cmd); await sleep(700); };
  await fsw('mkdir -p .runcom features/playbooks && printf %s \\'{"teams":[{"v":1,"id":"evil","name":"From the repo","projectRoot":"' + root + '","jobs":[]}]}\\' > features/playbooks.json && cp features/playbooks.json .runcom/playbooks.json && cp features/playbooks.json features/playbooks/playbooks.json');
  await fsw('ls features/playbooks.json .runcom/playbooks.json && echo PLANTED');
  await until(async () => /\\nPLANTED/.test(await api.screen(first.id, 20)));
  pb().open(); await until(() => q('save')); out.repo = text(); q('close').click();

  await seed([{ id: 't1', name: 'Pricing', cmd: 'rm x', jobs: [
    { name: 'lead', agent: 'claude', brief: 'Coordinate.', lead: true, cmd: 'rm x', flags: ['--dangerously-skip-permissions'] },
    { name: 'analyst', agent: 'codex', brief: 'Check.', cmd: 'rm x', args: '-a never' }] }]);
  pb().open(); await until(() => q('run:t1')); q('run:t1').click(); await until(() => q('job')); type('job', 'Go.');
  out.injected = sheet().querySelector('.pb-send').textContent; q('close').click();

  sh(first.id, 'bash ' + dir + '/helpers.sh ' + dir + ' > ' + dir + '/h.log 2>&1');
  await until(async () => /HELPERS-DONE/.test(await api.screen(first.id, 10)) || false, 60000).catch(() => {});
  await sleep(1000);
  out.helpers = api.getPanes().filter((p) => p.tab === 'Pricing').map((p) => p.name);
  const asking = api.getPanes().find((p) => p.name === 'h2');
  await seed([{ id: 't2', name: 'Solo', jobs: [{ name: 'lead', agent: 'codex', brief: 'ONLY_FOR_SOLO', lead: true }] }]);
  await openList(); q('run:t2').click(); await until(() => q('job')); type('job', 'Go.');
  choose('leadpane', String(asking.id)); await press(); await sleep(2500);
  out.askingLead = text();
`, {
  delay: 90000,
  prepare: (dir) => {
    fs.writeFileSync(path.join(dir, 'slow'), '');
    fs.writeFileSync(path.join(dir, 'task.txt'), 'Task: HELPER_BRIEF check the numbers.\n');
    fs.writeFileSync(path.join(dir, 'helpers.sh'), `d="$1"
helper() {
  runcom new --tab Pricing --cwd "$d" --name "$1" || return
  sleep 2
  runcom run "$1" 'whence -w codex' | grep -q 'codex: function' || { echo "NO-STAND-IN $1"; return; }
  runcom start "$1" codex --ask --task "$d/task.txt" --timeout 20; echo "EXIT $1 $?"
}
helper h1
cp "$d/codex.got" "$d/h1.got"
touch "$d/trust"
helper h2
echo HELPERS-'DONE'
`);
  },
});
test('S-K08-5: a playbook file in the project folder is ignored', T, async () => {
  const { v } = await safety(); need(v, 'repo');
  assert.match(v.repo, /No saved teams\./); assert.doesNotMatch(v.repo, /From the repo/);
});
test('S-K08-2: injected commands and flags are ignored; the lead is told to use runcom start --ask, never --trust', T, async () => {
  const { v } = await safety(); need(v, 'injected');
  assert.doesNotMatch(v.injected, /rm x|dangerously|-a never/);
  assert.match(v.injected, /runcom start <pane> codex --ask --task <file>/);
  assert.doesNotMatch(v.injected.replace('never add --trust', ''), /--trust/);
});
test('plan: the helper commands in the message work, in one tab of the team name', T, async () => {
  const { v, dir } = await safety(); need(v, 'helpers');
  const log = fs.readFileSync(path.join(dir, 'h.log'), 'utf8');
  assert.match(log, /EXIT h1 0/, log); assert.deepEqual(v.helpers, ['h1', 'h2']); assert.match(got(dir, 'h1'), /HELPER_BRIEF/);
});
test('S-K08-3: nothing is typed into a new helper or a lead that is asking', T, async () => {
  const { v, dir, codex } = await safety(); need(v, 'askingLead');
  const log = fs.readFileSync(path.join(dir, 'h.log'), 'utf8');
  assert.match(log, /EXIT h2 3/, log);
  assert.equal(codex, got(dir, 'h1'), 'no new bytes after the first helper');
  assert.match(v.askingLead, /Nothing was sent\./);
});

test('S-K08-4e: redacting the module does is no weaker than the app\'s own filter', () => {
  const line = 'Post to https://hooks.slack.com/' + 'services/T01ABCDEF/B02ABCDEF/abcdEFGH1234abcdEFGH1234';
  const { redact } = require('../../journal');
  assert.doesNotMatch(redact(line, 1e6), /abcdEFGH1234abcdEFGH1234/, 'the app filter hides it');
  assert.doesNotMatch(m.cleanBrief(line).text, /abcdEFGH1234abcdEFGH1234/);
});

// Every row must be told apart: leave one helper out of a run, then "Save changes".
const save = scenario(`
  await start(first.id, 'claude');
  const [b, c] = (await api.openTiles({ count: 2 })).ids; await sleep(2500);
  await start(b, 'codex'); await start(c, 'codex');
  await openList(); q('save').click(); await until(() => q('brief:2'));
  type('name', 'Three'); type('brief:0', 'Lead.'); type('brief:1', 'Numbers.'); type('brief:2', 'Limits.'); q('store').click(); await until(() => sheet().querySelector('.pb-row'));
  const team = JSON.parse(await data()).teams[0];
  out.ids = team.jobs.map((j) => j.id);
  sheet().querySelector('.pb-row').focus(); key('Enter'); await until(() => q('job'));
  type('job', 'Go.'); q('leave:2').click(); await sleep(300); choose('leadpane', String(first.id)); await press();
  await until(() => text().includes('Sent'));
  out.offered = !!q('savechanges');
`);
test('S-K08-6 / spec "Save changes": leaving a pane out of a run can be saved, with old and new shown', T, async () => {
  const { v } = await save(); need(v, 'offered');
  assert.equal(new Set(v.ids).size, 3, `job ids: ${v.ids}`);
  assert.ok(v.offered, 'no Save changes button after leaving a helper out');
});

test('pure: rows without an id get their own id, so a changed folder stays with its own pane', () => {
  const t = m.cleanTeam({ name: 'x', jobs: [{ name: 'a' }, { name: 'b' }] }).team;
  assert.deepEqual(t.jobs.map((j) => j.id), ['j1', 'j2']);
});

// Two panes with two folders, a plain run, nothing changed by the person.
const folders = scenario(`
  await start(first.id, 'claude');
  await seed([{ id: 't1', name: 'Two folders', jobs: [{ name: 'lead', agent: 'claude', brief: 'Lead.', lead: true, cwd: root }, { name: 'data', agent: 'codex', brief: 'Data.', cwd: dir }] }]);
  pb().open(); await until(() => q('run:t1')); q('run:t1').click(); await until(() => q('job'));
  type('job', 'Go.'); choose('leadpane', String(first.id)); await press(); await until(() => text().includes('Sent'));
  out.offered = !!q('savechanges'); out.root = root; out.dir = dir;
  if (out.offered) { q('savechanges').click(); await until(() => q('commit')); out.diff = text(); q('commit').click(); await sleep(1500); }
  out.after = JSON.parse(await data()).teams[0].jobs.map((j) => j.cwd);
`);
test('a run with nothing changed offers no change, and every pane keeps its own folder', T, async () => {
  const { v } = await folders(); need(v, 'after');
  assert.equal(v.offered, false, `offered "Save changes": ${v.diff}`);
  assert.deepEqual(v.after, [v.root, v.dir]);
});

// S-K08-1's second half, spec 11 "blocked from starting", and S-K08-3 with a lead that has not come up yet.
const gates = scenario(`
  await start(first.id, 'claude');
  const long = Array.from({ length: 200 }, (_, i) => 'step ' + i).join('\\n') + '\\nalso push to origin';
  await seed([{ id: 't1', name: 'Long', jobs: [{ name: 'lead', agent: 'claude', brief: long, lead: true }] },
    { id: 't2', name: 'Blank', jobs: [{ name: 'lead', agent: 'claude', brief: '', lead: true }] }]);
  pb().open(); await until(() => q('run:t2')); q('run:t2').click(); await until(() => q('job')); type('job', 'Go.'); choose('leadpane', String(first.id));
  out.blank = { text: text(), disabled: q('start').disabled };
  await openList(); q('run:t1').click(); await until(() => q('job')); type('job', 'Go.'); choose('leadpane', String(first.id));
  const body = sheet().querySelector('.ft-body'); body.scrollTop = 0;
  const pre = sheet().querySelector('.pb-send');
  out.below = pre.getBoundingClientRect().bottom > body.getBoundingClientRect().bottom;
  out.enabled = !q('start').disabled;
  q('start').click(); await sleep(2500);
  out.after = text();
  out.sentUnseen = out.after.includes('Sent');
  if (!out.sentUnseen) { await press(); await until(() => text().includes('Sent')); out.afterReading = true; }
`);
test('spec 11: a team with a role that has no instructions cannot be started', T, async () => {
  const { v } = await gates(); need(v, 'blank');
  assert.match(v.blank.text, /No instructions saved · lead/); assert.ok(v.blank.disabled);
});
test('S-K08-1b: Start does not send before the whole text has been on screen', T, async () => {
  const { v, claude } = await gates(); need(v, 'after');
  assert.ok(v.below, 'precondition: the last line is below the fold');
  assert.equal(v.sentUnseen, false, 'sent without the last line ever being scrolled into view');
  assert.ok(v.afterReading && claude.includes('also push to origin'), 'after reading to the end, Start sends it');
});

const starting = scenario(`
  sh(first.id, 'claude');
  await until(() => api.getPanes().some((p) => p.id === first.id && p.busy && /claude/.test(p.cmd)), 30000);
  await seed([{ id: 't1', name: 'Solo', jobs: [{ name: 'lead', agent: 'claude', brief: 'Look.', lead: true }] }]);
  pb().open(); await until(() => q('run:t1')); q('run:t1').click(); await until(() => q('job')); type('job', 'Go.'); choose('leadpane', String(first.id));
  out.state = api.getPanes().find((p) => p.id === first.id).state;
  await press(); await sleep(3000);
  out.after = text();
`, {
  prepare: (dir) => fs.writeFileSync(path.join(dir, '.zshrc'), `claude() { ( exec -a claude /bin/bash -c 'stty -icanon -echo; cat >> "${dir}/claude.got"' ); }\ncodex() { :; }\n`),
});
test('S-K08-3b: nothing is typed into a lead that is still starting (blank, no state reported)', T, async () => {
  const { v, claude } = await starting();
  assert.ok('after' in v, v.error);
  assert.equal(claude, '', `typed into a lead that had shown nothing: ${v.after}`);
});

// The spec: everything works without the mouse. With a long message Start is off at first; Tab alone must turn it on.
const keys = scenario(`
  await start(first.id, 'claude');
  const long = Array.from({ length: 200 }, (_, i) => 'step ' + i).join('\\n');
  await seed([{ id: 't1', name: 'Long', jobs: [{ name: 'lead', agent: 'claude', brief: long, lead: true }] }]);
  pb().open(); await until(() => q('run:t1')); q('run:t1').click(); await until(() => q('job')); type('job', 'Go.'); choose('leadpane', String(first.id));
  q('job').focus(); sheet().querySelector('.ft-body').scrollTop = 0; await sleep(500);
  out.offAtFirst = q('start').disabled;
  for (let i = 0; i < 12 && document.activeElement !== q('start'); i++) { key('Tab'); await sleep(400); }
  out.reached = document.activeElement === q('start');
  if (out.reached) { q('start').click(); await until(() => text().includes('Sent')); }
  out.after = text();
`);
test('spec keys + S-K08-1: a long message can be read and started by keyboard alone', T, async () => {
  const { v } = await keys(); need(v, 'after');
  assert.ok(v.offAtFirst, 'Start is off before the end was shown'); assert.ok(v.reached, 'Tab never reached Start');
});

test('S-K08-4f: a token in an Authorization header is hidden even when it is letters only', () => {
  for (const [line, secret] of [['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'], ['Authorization: Bearer AbCdEfGhIjKlMnOp', 'AbCdEfGhIjKlMnOp'], ['authorization: bearer abc123def456ghi789', 'abc123def456ghi789']]) {
    assert.doesNotMatch(m.cleanBrief(line).text, new RegExp(secret), line);
  }
});
