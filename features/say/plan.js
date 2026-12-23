'use strict';

const LEGACY = new Set(['n','role','agent','folder','result','after','brief']);
const SHARED = new Set(['id','name','agent','folder','result','brief','after','status','pane','line']);
function validatePlan(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('plan must be one JSON object');
  const shared = Array.isArray(input.jobs) && input.jobs.some((j) => j && typeof j === 'object' && Object.hasOwn(j, 'id'));
  const allowed = shared ? ['v','title','goal','projectRoot','pace','jobs','sentence'] : ['sentence','jobs','pace'];
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Error('plan contains an unsupported field');
  if (shared && input.v !== 1) throw new Error('shared plan version must be 1');
  const sentence = input.sentence || input.goal;
  if (typeof sentence !== 'string' || sentence.length < 1 || sentence.length > 2000) throw new Error('sentence or goal must be 1 to 2000 characters');
  if (shared && (typeof input.title !== 'string' || !input.title.trim())) throw new Error('shared plan title is required');
  if (input.pace !== undefined && ![1,3,6].includes(input.pace)) throw new Error('pace must be 1, 3, or 6');
  const jobs = input.jobs;
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > 40) throw new Error('jobs must contain 1 to 40 rows');
  const ids = new Set();
  jobs.forEach((j, i) => {
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('each job must be an object');
    const key = shared ? j.id : j.n;
    if (shared ? (typeof key !== 'string' || !key.trim()) : (!Number.isInteger(key) || key < 1)) throw new Error('job ids must be non-empty');
    if (ids.has(key)) throw new Error('job numbers must be unique'); ids.add(key);
    const allowedJob = shared ? SHARED : LEGACY;
    if (Object.keys(j).some((k) => !allowedJob.has(k))) throw new Error(`job ${key}: unsupported field`);
    if (!['claude','codex'].includes(j.agent)) throw new Error(`job ${key}: agent must be claude or codex`);
    const role = shared ? j.name : j.role;
    for (const [name, value, limit] of [['role',role,300],['folder',j.folder,300],['result',j.result,300],['brief',j.brief || j.result,2000]]) {
      if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\r\n\u0000-\u001f]/.test(value)) throw new Error(`job ${key}: ${name} must be a non-empty single line within its limit`);
    }
    if (j.folder.startsWith('/') || j.folder.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(j.folder) || j.folder.split(/[\\/]/).includes('..')) throw new Error(`job ${key}: folder must stay inside the project`);
    if (!Array.isArray(j.after)) throw new Error(`job ${key}: after must be a list`);
    if (shared && (j.pane != null || j.line || (j.status && !['queued','running','waiting','done','failed'].includes(j.status)))) throw new Error(`job ${key}: Runcom owns pane, line and live status`);
    if (i >= 0) {} // keep the validation loop explicit for malformed rows
  });
  const numberFor=(j,i)=>shared?( /^j(\d+)$/.exec(j.id) ? Number(/^j(\d+)$/.exec(j.id)[1]) : i+1):j.n;
  const map = new Map(jobs.map((j, i) => [shared ? j.id : j.n, numberFor(j,i)]));
  const normalized = jobs.map((j, i) => {
    const after = j.after.map((n) => map.get(n));
    const n=numberFor(j,i);
    if (after.some((n) => n === undefined) || new Set(after).size !== after.length || after.includes(n)) throw new Error(`job ${shared ? j.id : j.n}: after must name distinct existing jobs`);
    return { n, role:shared?j.name:j.role, agent:j.agent, folder:j.folder, result:j.result,
      brief:j.brief || j.result, after, on:true, pane:null, state:'queued', note:'', line:'' };
  });
  const visiting=new Set(), visited=new Set();
  const byN=new Map(normalized.map(j=>[j.n,j]));
  function visit(n) { if (visiting.has(n)) throw new Error('after links contain a loop'); if (visited.has(n)) return; visiting.add(n); byN.get(n).after.forEach(visit); visiting.delete(n); visited.add(n); }
  normalized.forEach(j=>visit(j.n));
  return { sentence, title:shared?input.title:'Team plan', pace:input.pace || 3, jobs:normalized };
}
module.exports = { validatePlan };
