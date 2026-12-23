'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const rendererSource = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');
const { validatePlan } = require('./plan');
const { makeHost } = require('../host');
const featureCli = require('../cli');
const base = () => ({ sentence: 'make a team', jobs: [
  { n: 1, role: 'Tester', agent: 'codex', folder: 'tests/', result: 'test results', after: [] },
  { n: 2, role: 'Writer', agent: 'claude', folder: 'docs/', result: 'runbook', after: [1] },
] });
test('say plan validator preserves the shared team fields and owns runtime fields', () => {
  const p = validatePlan(base());
  assert.deepEqual(p.jobs[1].after, [1]);
  assert.deepEqual([p.jobs[0].on, p.jobs[0].pane, p.jobs[0].state], [true, null, 'queued']);
});
test('say plan validator accepts the shared K07 team shape', () => {
  const p=validatePlan({v:1,title:'Churn ready',goal:'test the demo',pace:3,jobs:[
    {id:'j1',name:'Tester',agent:'codex',brief:'Run the full test suite',folder:'tests/',result:'Test report',after:[],status:'queued',pane:null,line:''},
    {id:'j2',name:'Writer',agent:'claude',brief:'Write the guide',folder:'docs/',result:'Two page guide',after:['j1'],status:'queued',pane:null,line:''},
  ]});
  assert.equal(p.sentence,'test the demo');
  assert.deepEqual(p.jobs[1].after,[1]);
  assert.equal(p.jobs[0].brief,'Run the full test suite');
});
test('say plan validator preserves non-sequential K07 step numbers', () => {
  const p=validatePlan({sentence:'test',jobs:[
    {n:2,role:'First',agent:'codex',folder:'tests/',result:'checks',after:[]},
    {n:7,role:'Next',agent:'claude',folder:'docs/',result:'guide',after:[2]},
  ]});
  assert.deepEqual(p.jobs.map(j=>j.n),[2,7]);
  assert.deepEqual(p.jobs[1].after,[2]);
});
test('say plan validator rejects unsafe folders, malformed rows, and loops', () => {
  for (const mutate of [
    (p) => { p.jobs[0].folder = '../outside'; },
    (p) => { p.jobs[0].folder = 'C:\\outside'; },
    (p) => { p.jobs[0].role = 'bad\nrole'; },
    (p) => { p.jobs[0].flags = ['--danger']; },
    (p) => { p.extra = true; },
    (p) => { p.jobs[0].after = [2]; p.jobs[1].after = [1]; },
    (p) => { p.jobs.push(...Array.from({ length: 39 }, (_, i) => ({ n: i + 3, role: 'R', agent: 'codex', folder: '.', result: 'x', after: [] }))); },
  ]) { const p = base(); mutate(p); assert.throws(() => validatePlan(p)); }
});
test('say module CLI is loaded at the feature path', () => {
  const loaded=featureCli.load(['say'],path.resolve(__dirname,'..'));
  assert.ok(loaded.verbs.has('plan'));
});
test('clearing a team plan persists an empty sentence for the next request', () => {
  const clearAction = rendererSource.match(/async function clear\(force=false\)\s*\{[\s\S]*?\n\s*\}/)?.[0];
  assert.ok(clearAction, 'clear action exists');
  assert.match(clearAction, /saved=\{sentence:''\}/);
  assert.match(clearAction, /await storage\.set\(saved\)/);
});
test('status refresh reconciles linked panes without regressing local state', () => {
  const source = rendererSource.match(/function reconcileJob\(local, remote, pane\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(source, 'renderer status reconciliation exists');
  const reconcile = vm.runInNewContext(`(${source})`);
  const running = { n: 1, pane: 7, state: 'running', note: '', line: '' };
  assert.equal(reconcile(running, { status: 'running', pane: 7 }, { state: 'needs' }).state, 'needs');
  const closed = reconcile(running, { status: 'running', pane: 7 }, null);
  assert.equal(closed.state, 'failed');
  assert.equal(closed.note, 'Pane closed before it finished.');
  const uncertain = { ...running, state: 'uncertain', note: 'Not sure. Runcom restarted.' };
  assert.deepEqual({ ...reconcile(uncertain, { status: 'queued', pane: 7 }, null) }, uncertain);
});
test('restart restores queued unfinished work as uncertain after Start was sent', () => {
  const source = rendererSource.match(/function restoreJob\(local, started\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(source, 'renderer restart restoration exists');
  const restore = vm.runInNewContext(`(${source})`);
  const queued = { n: 1, on: true, state: 'queued', note: '' };
  const restored = restore(queued, true);
  assert.equal(restored.state, 'uncertain');
  assert.equal(restored.note, 'Not sure. Runcom restarted.');
  assert.equal(restore({ ...queued, on: false }, true).state, 'queued');
  assert.equal(restore({ ...queued, state: 'done' }, true).state, 'done');
});
test('a second window cannot replace a pending team lead', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'say-window-')),data=fs.mkdtempSync(path.join(os.tmpdir(),'say-window-data-'));
  const host=makeHost({userData:()=>data,names:['say'],dir:path.resolve(__dirname,'..')});
  await host.invoke('say','lead',{id:41,projectRoot:root});
  const pending=await host.invoke('say','plan:begin',{id:41,projectRoot:root});
  await assert.rejects(host.invoke('say','lead',{id:92,projectRoot:root}),/Another Runcom window/);
  await assert.rejects(host.invoke('say','plan:begin',{id:92,projectRoot:root}),/chosen lead changed/);
  assert.equal((await host.invoke('core','store.get',{module:'say'})).requestId,pending.requestId);
  fs.rmSync(root,{recursive:true,force:true});fs.rmSync(data,{recursive:true,force:true});
});
test('say plan op accepts only the saved lead and validates before writing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'say-plan-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'say-data-'));
  const host = makeHost({ userData: () => data, names: ['say'], dir: path.resolve(__dirname, '..'), panes: new Map([[22, {}]]) });
  await host.invoke('say', 'lead', { id: 11, projectRoot: root });
  await host.invoke('say', 'panes', { panes: [{ id: 22, driver: 11 }] });
  const request=await host.invoke('say','plan:begin',{id:11,projectRoot:root});
  const set = host.op('feature:say.plan:set').run;
  await assert.rejects(set({ pane: 11, requestId:request.requestId, root, plan: base() }, 12, () => true), /chosen lead/);
  await assert.rejects(set({ pane: 11, requestId:request.requestId, root, plan: { ...base(), jobs: [{ ...base().jobs[0], folder: '/tmp' }] } }, 11, () => true), /inside the project/);
  const accepted = await set({ pane: 11, requestId:request.requestId, root, plan: base() }, 11, () => true);
  const saved = JSON.parse(fs.readFileSync(path.join(root, '.runcom', 'plan.json'), 'utf8'));
  assert.equal(saved.id, accepted.id);
  assert.equal(saved.jobs.length, 2);
  const job = host.op('feature:say.plan:job').run;
  assert.throws(()=>job({n:1,pane:22},11,()=>true),/not been approved/);
  const canonical=(v)=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:v&&typeof v==='object'?`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`:JSON.stringify(v);
  await host.invoke('say','plan:approve',{id:11,requestId:request.requestId,planId:accepted.id,snapshot:canonical(saved)});
  await host.invoke('core','store.patch',{module:'say',data:{jobs:saved.jobs,started:true,sendState:'sending'}});
  assert.equal(await host.invoke('say','plan:verify',{plan:saved}),true);
  assert.throws(()=>job({n:1,pane:999,planId:accepted.id,requestId:request.requestId},11,()=>true),/no live pane/);
  assert.equal((await job({ n: 1, pane: 22,planId:accepted.id,requestId:request.requestId }, 11, () => true)).state, 'running');
  await host.invoke('say','panes',{panes:[{id:33,driver:44}]});
  assert.equal((await job({n:1,pane:22,planId:accepted.id,requestId:request.requestId},11,()=>true)).state,'running');
  assert.throws(()=>job({n:2,pane:33,planId:accepted.id,requestId:request.requestId},11,()=>true),/not opened by the chosen lead/);
  const running=JSON.parse(fs.readFileSync(path.join(root,'.runcom','plan.json'),'utf8'));
  assert.equal(await host.invoke('say','plan:verify',{plan:running}),true);
  assert.throws(()=>job({n:1,done:'stale',planId:'old',requestId:request.requestId},11,()=>true),/different plan or request/);
  await job({n:1,startFailed:'could not open pane',planId:accepted.id,requestId:request.requestId},11,()=>true);
  await host.invoke('say','plan:retry',{n:1,planId:accepted.id,requestId:request.requestId});
  await assert.rejects(host.invoke('say','plan:retry',{n:1,planId:accepted.id,requestId:request.requestId}),/one retry/);
  await host.invoke('core','store.patch',{module:'say',data:{started:false}});
  await assert.rejects(set({ pane: 11, requestId:request.requestId, root, plan:base() },11,()=>true),/approved/);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true });
});
