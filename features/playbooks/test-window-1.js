// SPDX-License-Identifier: Apache-2.0
// "Saved teams" in a hidden window, part 1 of 4: npm test gives each file 120 s.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');
const { standIns, PAGE, inWindow } = require('./test-harness');

test('in a hidden window: focus, save, review, and one message to the picked lead only', { timeout: 120000 }, async () => {
  const dir = standIns();
  const js = `(async () => { ${PAGE(dir)}
    const before = document.activeElement;
    key('Y', { code: 'KeyY', metaKey: true, shiftKey: true });
    await until(() => q('save'));
    out.empty = sheet().textContent.includes('No saved teams.');
    out.inside = document.activeElement === q('save');
    key('Escape'); await sleep(300);
    out.restored = !sheet() && document.activeElement === before;

    const [codexPane] = (await api.openTiles({ count: 2 })).ids;
    await sleep(2000);
    run(first.id, 'claude');
    run(codexPane, 'codex');
    await until(() => api.getPanes().filter((p) => p.busy && /claude|codex/.test(p.cmd)).length === 2);
    pb().open(); await until(() => q('save')); q('save').click();
    await until(() => q('name'));
    out.shellLeftOut = !!q('brief:1') && !q('brief:2');
    type('name', 'Pricing');
    type('brief:0', 'Review the work.\\nAsk before changing scope.');
    type('brief:1', 'Check plan boundaries.');
    q('store').click();
    await until(() => sheet().querySelector('.pb-row'));
    out.kept = JSON.stringify(await api.store('playbooks').get());
    const panes = api.getPanes().length;
    sheet().querySelector('.pb-row').focus(); key('Enter');
    await until(() => q('start'));
    await press(); await sleep(300);
    out.blank = sheet().textContent.includes('Type what the team should do.');
    type('job', 'Check the billing tiers.');
    await press(); await sleep(300);
    out.noLead = sheet().textContent.includes('Pick the lead pane.');
    choose('leadpane', String(first.id));
    out.preview = sheet().querySelector('.pb-send').textContent;
    out.nothingYet = api.getPanes().length === panes;
    await press();
    await until(() => sheet() && sheet().textContent.includes('Sent to the lead.'));
    await until(() => !sheet(), 8000);
    out.used = (await api.store('playbooks').get()).teams[0].uses;
    out.panes = api.getPanes().length - panes;
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, env: { ZDOTDIR: dir, SHELL: '/bin/zsh' }, delay: 90000, timeout: 100000 });
  const got = (n) => { try { return fs.readFileSync(path.join(dir, `${n}.got`), 'utf8'); } catch { return ''; } };
  const [claude, codex] = [got('claude'), got('codex')];
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.empty && v.inside && v.restored, JSON.stringify(v));
  assert.ok(v.shellLeftOut && v.blank && v.noLead && v.nothingYet, JSON.stringify(v));
  assert.doesNotMatch(v.kept, /RESULT_MARKER/);
  assert.equal(v.used, 1);
  assert.equal(v.panes, 0);
  assert.equal(codex, '');
  // exactly the text that was shown, once, as one paste
  assert.equal(claude.replace(/^\u001b\[200~|\u001b\[201~\s*$/g, ''), v.preview);
  assert.match(v.preview, /^This time: Check the billing tiers\./);
  assert.match(v.preview, /runcom start <pane> codex --ask --task <file>\nInstructions:\nCheck plan boundaries\./);
  assert.doesNotMatch(v.preview, /--trust --|-a never|dangerously/);
});

test('in a hidden window: a lead with a trust question gets nothing; 40 teams are all reachable', { timeout: 120000 }, async () => {
  const dir = standIns();
  fs.writeFileSync(path.join(dir, 'trust'), '');
  const js = `(async () => { ${PAGE(dir)}
    run(first.id, 'codex');
    await until(() => api.getPanes().some((p) => p.busy && /codex/.test(p.cmd)));
    const root = api.getProjects().find((p) => p.shown).root;
    const teams = Array.from({ length: 40 }, (_, i) => ({ id: 't' + i, name: i === 39 ? 'The very last saved team with a long name that has to wrap onto more lines '.repeat(2).trim() : 'Team ' + i,
      projectRoot: root, jobs: [{ name: 'lead', agent: 'codex', brief: 'Look around and report.', cwd: root, lead: true }] }));
    await api.store('playbooks').set({ teams });
    pb().open(); await until(() => q('t:t0'));
    for (let i = 0; i < 39; i++) key('ArrowDown');
    Object.assign(out, { last: document.activeElement.dataset.k, rows: sheet().querySelectorAll('.pb-row').length, scrolled: sheet().querySelector('.ft-body').scrollTop > 0,
      name: document.activeElement.textContent.includes(teams[39].name) });
    q('run:t39').click(); await until(() => q('job'));
    type('job', 'Go.');
    choose('leadpane', String(first.id));
    await press();
    await until(() => sheet().textContent.includes('Nothing was sent.'));
    out.refused = true;
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, env: { ZDOTDIR: dir, SHELL: '/bin/zsh' }, delay: 60000, timeout: 70000 });
  const typed = fs.existsSync(path.join(dir, 'codex.got'));
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { last: 't:t39', rows: 40, scrolled: true, name: true, refused: true });
  assert.equal(typed, false);
});

test('B1: with helpers only a Claude Code pane can lead, and the card says why', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    const [second] = (await api.openTiles({ count: 1 })).ids; await sleep(2000);
    await start(first.id, 'claude'); await start(second, 'codex');
    await seed([LEAD, HELPER]); await openRun();
    out.team = offered(); out.why = sheet().textContent.includes('Codex cannot open or start panes');
    out.claude = first.id; out.both = [first.id, second].sort();
    q('close').click();
    await seed([LEAD]); await openRun();
    out.alone = offered().sort();`);
  assert.deepEqual(v.team, [v.claude]);
  assert.equal(v.why, true);
  assert.deepEqual(v.alone, v.both);
});

test('review 1: a program that only mentions claude or codex in its command is not an agent', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    const [second] = (await api.openTiles({ count: 1 })).ids; await sleep(2000);
    await start(first.id, 'claude');
    run(second, 'touch ' + dir + '/codex && tail -f ' + dir + '/codex');
    await until(() => api.getPanes().some((p) => p.id === second && p.busy && p.cmd.startsWith('tail')));
    await seed([LEAD]); await openRun();
    out.offered = offered(); out.claude = first.id;`);
  assert.deepEqual(v.offered, [v.claude]);
});

test('review 2: the form flags a pane number as it is typed', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    pb().open(); await until(() => q('save')); q('save').click(); await until(() => q('brief:0'));
    type('brief:0', 'Fix tile 3 on the dashboard.');
    out.flag = /pane number/i.test([...sheet().querySelectorAll('.pb-warn:not([hidden])')].map((e) => e.textContent).join(' '));
    type('brief:0', 'Fix the dashboard.');
    out.gone = !/pane number/i.test([...sheet().querySelectorAll('.pb-warn:not([hidden])')].map((e) => e.textContent).join(' '));`);
  assert.deepEqual(v, { flag: true, gone: true });
});
