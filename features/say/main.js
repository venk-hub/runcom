// SPDX-License-Identifier: Apache-2.0
'use strict';
const fs = require('fs');
const path = require('path');
const { validatePlan } = require('./plan');

exports.register = (api) => {
  const store = api.store();
  const livePanes = new Map();
  let approvedPlan = null;
  const retryCounts = new Map();
  api.handle('lead', ({ id, projectRoot }) => {
    const d=store.get()||{};
    if(d.lead&&Number(d.lead)!==Number(id)&&(d.requestId||d.planId||d.started))throw new Error('Another Runcom window has a team plan. Clear that plan before choosing a lead here.');
    return store.update((old) => ({ ...(old || {}), lead: Number(id), projectRoot: projectRoot || (old || {}).projectRoot }));
  });
  api.handle('panes', ({ panes }) => { for (const p of Array.isArray(panes) ? panes : []) if (Number.isInteger(Number(p.id)) && p.state !== 'closed') livePanes.set(Number(p.id), { id:Number(p.id), driver:Number(p.driver)||0 }); return true; });
  api.handle('paneState', (p) => { if(p.state==='closed')livePanes.delete(Number(p.id)); else if(Number.isInteger(Number(p.id)))livePanes.set(Number(p.id),{id:Number(p.id),driver:Number(p.driver)||0});return true; });
  api.handle('plan:begin', ({ id, projectRoot }) => {
    const d = store.get() || {};
    if (d.started) throw new Error('A team is already running. Clear the team plan first.');
    if (Number(id) !== Number(d.lead) || projectRoot !== d.projectRoot) throw new Error('The chosen lead changed. Choose it again before asking for a plan.');
    const root = projectRootPath(projectRoot), requestId = `request-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try { fs.unlinkSync(fileAt(root)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    approvedPlan=null; store.update((old) => ({ ...(old || {}), requestId, planId:null, verifiedPlan:null, refused:null, started:false }));
    return { requestId };
  });
  api.handle('plan:approve', ({ id, requestId, planId, snapshot }) => {
    const d = store.get() || {};
    if (Number(id) !== Number(d.lead) || requestId !== d.requestId) throw new Error('The selected lead or request changed. Review the plan again.');
    const plan = readPlan(projectRootPath(d.projectRoot));
    if (!plan || plan.id !== planId || plan.requestId !== requestId || canonical(plan) !== snapshot) throw new Error('The plan changed. Review the new plan before starting.');
    approvedPlan=planId;
    return { approved: planId };
  });
  api.handle('plan:unapprove', () => { approvedPlan=null; return true; });
  api.handle('plan:clear', () => { approvedPlan=null; store.update((d)=>({...d,approvedPlan:null,planId:null,verifiedPlan:null,requestId:null,started:false})); return true; });
  api.handle('plan:verify', ({ plan }) => { const d=store.get()||{}; return !!plan && d.planId===plan.id && d.verifiedPlan===canonical(plan); });
  api.handle('plan:retry', ({ n, planId, requestId }) => {
    const d=store.get()||{};
    if(!d.started||d.planId!==planId||d.requestId!==requestId)throw new Error('This retry belongs to a different plan.');
    const plan=readPlan(projectRootPath(d.projectRoot)),job=plan&&plan.jobs.find(j=>j.id===`j${Number(n)}`);
    if(!job||job.status!=='failed'||!String(job.line||'').startsWith('Start failed:'))throw new Error('Only a confirmed start failure can be retried.');
    const key=`${planId}:${n}`;if((retryCounts.get(key)||0)>=1)throw new Error('This step has already had its one retry.');
    retryCounts.set(key,1);return {n:Number(n),retry:1};
  });
  // What the window shows while it waits. No file yet is just waiting; a refused plan comes with its reason.
  api.handle('plan:read', () => {
    const d = store.get() || {};
    let plan = null;
    try { plan = readPlan(projectRoot(d.projectRoot)); } catch {}
    if (plan && !(d.planId === plan.id && d.verifiedPlan === canonical(plan))) plan = null;
    const refused = d.refused && d.refused.requestId === d.requestId ? d.refused.reason : null;
    return { plan, error: plan ? null : refused };
  });
  api.op('plan:set', async (a, fromPane, alive) => {
    try { return await setPlan(a, fromPane, alive); } catch (e) {
      const d = store.get() || {};
      if (fromPane && Number(fromPane) === Number(d.lead) && a.requestId === d.requestId && !d.started) store.update((old) => ({ ...(old || {}), refused: { requestId: d.requestId, reason: e.message } }));
      throw e;
    }
  });
  async function setPlan(a, fromPane, alive) {
    const d = store.get() || {};
    if (!fromPane || Number(fromPane) !== Number(d.lead) || (a.pane !== undefined && Number(a.pane) !== Number(fromPane)) || (alive && !alive())) throw new Error('Only the chosen lead pane can set this plan.');
    if (d.started) throw new Error('A team is already running. Clear the team plan first.');
    if (approvedPlan) throw new Error('This plan has been approved and cannot be replaced. Clear the team plan first.');
    if (!a.requestId || a.requestId !== d.requestId) throw new Error('A matching --request id is required; ask Runcom for a fresh plan request.');
    if (a.unreadable) throw new Error(`plan JSON could not be read: ${a.unreadable}`);
    const root = projectRoot(d.projectRoot);
    const callerDir = projectRoot(a.root);
    const rel = path.relative(root, callerDir);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('plan must be set from inside the lead project');
    const incoming={...(a.plan||{})};
    if (!incoming.sentence && !incoming.goal) incoming.sentence=d.sentence;
    if (incoming.projectRoot && projectRoot(incoming.projectRoot)!==root) throw new Error('plan projectRoot must match the chosen lead project');
    const normalized = validatePlan(incoming);
    const plan = toSharedPlan(normalized, { id:`say-${Date.now()}-${Number(fromPane)}`, lead:Number(fromPane), projectRoot:root, requestId:d.requestId || '' });
    for(const key of retryCounts.keys()) if(key.startsWith(`${plan.id}:`))retryCounts.delete(key);
    writePlan(root, plan);
    store.update((old) => ({ ...(old || {}), planId: plan.id, projectRoot: root, verifiedPlan:canonical(plan), refused: null }));
    return { id: plan.id };
  }
  api.op('plan:job', (a, fromPane, alive) => {
    const d = store.get() || {};
    if (!fromPane || Number(fromPane) !== Number(d.lead) || (alive && !alive())) throw new Error('Only the chosen lead pane can update this plan.');
    if (!d.started) throw new Error('This plan has not been approved and started.');
    if (a.planId !== d.planId || a.requestId !== d.requestId) throw new Error('This job report belongs to a different plan or request.');
    const root = projectRoot(d.projectRoot), plan = readPlan(root);
    if (!plan || plan.id !== d.planId) throw new Error('There is no current plan from this lead.');
    const job = plan.jobs.find((j) => j.id === `j${Number(a.n)}`);
    if (!job) throw new Error(`No job ${a.n} in this plan.`);
    if (a.pane !== undefined) {
      const id = Number(a.pane);
      if (!Number.isInteger(id) || id < 1) throw new Error('pane must be a positive pane number');
      const pane = livePanes.get(id);
      if (!pane) throw new Error(`no live pane ${id}`);
      if (pane.driver !== Number(fromPane)) throw new Error(`pane ${id} was not opened by the chosen lead`);
      job.pane = id; job.status = 'running'; job.line = '';
    } else if (a.done !== undefined) { job.status = 'done'; job.line = oneLine(a.done); }
    else if (a.startFailed !== undefined) { job.status = 'failed'; job.line = `Start failed: ${oneLine(a.startFailed)}`; }
    else if (a.failed !== undefined) { job.status = 'failed'; job.line = oneLine(a.failed); }
    else throw new Error('provide --pane, --done, or --failed');
    writePlan(root, plan);
    store.update((old)=>({... (old||{}),verifiedPlan:canonical(plan)}));
    return { n: Number(a.n), state: job.status };
  });
};

function projectRoot(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('plan project root must be absolute');
  const root = path.resolve(value);
  if (root === path.parse(root).root) throw new Error('plan project root cannot be a filesystem root');
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('plan project root does not exist');
  return root;
}
function projectRootPath(value) { return projectRoot(value); }
function fileAt(root) { return path.join(root, '.runcom', 'plan.json'); }
function readPlan(root) { try { return JSON.parse(fs.readFileSync(fileAt(root), 'utf8')); } catch { return null; } }
function writePlan(root, plan) {
  const dir = path.join(root, '.runcom'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = fileAt(root), temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600 }); fs.renameSync(temp, target);
}
function canonical(value) { if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`; if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`; return JSON.stringify(value); }
function toSharedPlan(plan, meta) {
  return { v:1, title:plan.title||'Team plan', goal:plan.sentence, projectRoot:meta.projectRoot, pace:plan.pace,
    id:meta.id, lead:meta.lead, requestId:meta.requestId,
    jobs:plan.jobs.map((j)=>({ id:`j${j.n}`, name:j.role, agent:j.agent, brief:j.brief||j.result, result:j.result, folder:j.folder,
      after:j.after.map((n)=>`j${n}`), status:'queued', pane:null, line:'' })) };
}
function oneLine(value) { const s = String(value || '').replace(/[\r\n\u0000-\u001f]/g, ' ').trim(); if (s.length > 300) throw new Error('job result must be at most 300 characters'); return s; }
