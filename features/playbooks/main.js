// SPDX-License-Identifier: Apache-2.0
// "Saved teams" (K08), main-process part: what is kept, what is cleaned out of it, and reading a screen for a question.
// Teams live only in <userData>/features/playbooks.json, never in a project folder (S-K08-5). Nothing is written until
// the person saves a team.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { promptOn } = require('../../bin/agents');
const { redact } = require('../../journal');
const { inside } = require('../artifacts');

const AGENT_NAMES = ['claude', 'codex']; // S-K08-2: only these are kept, never a command line or flags
const MAX_JOBS = 25;
const ROLE_MAX = 40;
const NAME_MAX = 200; // the name field stops here too, so nothing is shortened unseen

// Control characters (but newline and tab), direction overrides and characters that show as nothing (zero width, the
// Unicode tags) never get into a saved or typed text: what the person reads is what is sent (S-ALL-1, 9).
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u00ad\u180e\u3164]/gu;
const plain = (s) => String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(UNSEEN, '');
const oneLine = (s, max) => plain(s).replace(/\s+/g, ' ').trim().slice(0, max);

// Lines that only make sense in the run they came from: report commands and reply tokens (S-K08-4). A pane number is not
// one of them ("tile 3 of the dashboard" is the work): the form flags those, and the person edits.
const STALE_LINE = /\{(pane|driver|token)\}|\b(runcom|gridterm)\s+msg\b|--token\b/i;
// A path is long and has digits, which the secret filter takes for a key: paths are set aside while it looks.
const PATHS = /(?<![\w:=])(?:~|\.{1,2})?\/(?:[\w.@-]+\/)+[\w.@-]*|\b(?:[\w.-]+\/)+[\w-]+\.\w{1,5}\b/g;
const URLS = /(\b[a-z][a-z0-9+.-]*:\/\/\S+)/i;
// "Basic input/output", "Bearer front-end": words (all small letters but perhaps the first), joined by - / . _
const PROSE = /\b(?:Basic|Bearer)[ \t]+(?=(?:(?:[A-Z]?[a-z]+|[A-Z]+)(?:[-/._~](?:[A-Z]?[a-z]+|[A-Z]+))*)[.,;:!?)]*(?:\s|$))/g;
function hideSecrets(text) {
  const kept = [];
  const aside = (s) => s.replace(PATHS, (m) => `\u0001${kept.push(m) - 1}\u0001`);
  // A web address is left to the filter whole: its "path" can be the secret (a webhook).
  // journal.redact takes "Authorization: Bearer x" for "Authorization: Bearer" and keeps x, so the token goes first: after
  // "Authorization:" whatever it looks like, after a bare "Bearer" when it has a digit. It also takes any long word after
  // "Basic" or "Bearer" for a token, so plain words there are set aside. (Core matters: these can go once redact() does it.)
  const bare = text
    .replace(/\b((?:proxy-)?auth(?:orization)?[ \t]*[:=][ \t]*["']?(?:(?:bearer|basic|token)[ \t]+)?)(?!\[hidden\]|(?:bearer|basic|token)\b)[^\s"',;]+/gi, '$1[hidden]')
    .replace(/\b(bearer[ \t]+)(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[hidden]')
    .replace(PROSE, (m) => `\u0001${kept.push(m) - 1}\u0001`);
  const held = bare.split(URLS).map((part, i) => (i % 2 ? part : aside(part))).join('');
  // redact() turns control characters into spaces, so it gets a stand-in that it leaves alone.
  const out = redact(held.replace(/\u0001(\d+)\u0001/g, '\uE000$1\uE001'), Infinity);
  const back = (s) => s.replace(/(?:\uE000|\u0001)(\d+)(?:\uE001|\u0001)/g, (_, i) => back(kept[Number(i)]));
  return back(out);
}

// -> { text, removed: lines taken out, hidden: whether something looked like a secret }
function cleanBrief(raw) {
  const lines = plain(raw).split('\n');
  const keep = lines.filter((l) => !STALE_LINE.test(l));
  const joined = keep.join('\n').replace(/^\n+|\s+$/g, '');
  const text = hideSecrets(joined);
  return { text, removed: lines.filter((l) => STALE_LINE.test(l)).map((l) => hideSecrets(l.trim())), hidden: text !== joined };
}

// The person's form, or a record read back from disk, as the team that is kept. Anything not listed here is dropped.
function cleanTeam(t) {
  const notes = [];
  const given = Array.isArray(t && t.jobs) ? t.jobs : [];
  // Rows are told apart by id (a run's "Save changes" depends on it): a valid one is kept once, the rest are made.
  const ownId = (j) => (typeof (j && j.id) === 'string' && /^[\w-]{1,24}$/.test(j.id) && j.id !== 'undefined' ? j.id : '');
  const taken = new Set(given.map(ownId).filter(Boolean));
  const used = new Set();
  let n = 0;
  const idFor = (j) => {
    let id = ownId(j);
    if (!id || used.has(id)) { do { id = `j${++n}`; } while (taken.has(id) || used.has(id)); }
    used.add(id);
    return id;
  };
  const jobs = given.map((j, i) => {
    const b = cleanBrief(j && j.brief);
    const name = oneLine(j && j.name, NAME_MAX) || `Helper ${i + 1}`;
    if (b.removed.length) notes.push(`${name}: these report lines were removed: ${b.removed.map((l) => `“${l}”`).join(' ')}`);
    if (b.hidden) notes.push(`${name}: something that looked like a secret was hidden.`);
    return {
      id: idFor(j),
      name,
      agent: AGENT_NAMES.includes(j && j.agent) ? j.agent : '',
      brief: b.text,
      result: oneLine(j && j.result, 300),
      folder: oneLine(j && j.folder, 300),
      after: (Array.isArray(j && j.after) ? j.after : []).map((a) => oneLine(a, 24)).filter(Boolean),
      cwd: plain(j && j.cwd).trim().slice(0, 1000),
      lead: !!(j && j.lead),
    };
  });
  const name = oneLine(t && t.name, NAME_MAX);
  return {
    team: {
      v: 1, id: String((t && t.id) || ''), name, title: oneLine(t && t.title, NAME_MAX) || name, goal: hideSecrets(oneLine(t && t.goal, 500)),
      projectRoot: plain(t && t.projectRoot).trim(), project: oneLine(t && t.project, NAME_MAX), pace: Math.max(1, Math.floor(Number(t && t.pace)) || 1), jobs,
      uses: Math.max(0, Math.floor(Number(t && t.uses)) || 0), savedAt: Number(t && t.savedAt) || 0, lastUsedAt: Number(t && t.lastUsedAt) || 0,
    },
    notes,
  };
}

// What stops a team from being saved, in the words the person sees ('' = nothing).
function problem(team) {
  if (!team.name) return 'Type a name for this team.';
  if (!team.jobs.length) return 'A team needs at least one pane.';
  if (team.jobs.length > MAX_JOBS) return `A team can have at most ${MAX_JOBS} panes. Leave out ${team.jobs.length - MAX_JOBS}.`;
  const long = team.jobs.find((j) => j.name.length > ROLE_MAX);
  if (long) return `A role name can be at most ${ROLE_MAX} characters. Shorten “${long.name}”.`;
  const noBrief = team.jobs.find((j) => !j.brief.trim());
  if (noBrief) return `No instructions saved · ${noBrief.name}`;
  if (team.jobs.some((j) => !j.agent)) return 'Every pane needs Claude Code or Codex.';
  if (team.jobs.filter((j) => j.lead).length !== 1) return 'Pick exactly one lead.';
  if (new Set(team.jobs.map((j) => j.name.toLowerCase())).size !== team.jobs.length) return 'Give every pane its own name.';
  return '';
}

const sameName = (a, b) => a.name.toLowerCase() === b.name.toLowerCase();
// A project is known by its folder. One with no folder of its own sits in the home folder, as others may: then by name too.
const sameProject = (a, b) => a.projectRoot === b.projectRoot && ((a.projectRoot && a.projectRoot !== os.homedir()) || a.project === b.project);

// Pure: the list after saving `team`. -> { teams, saved } or { taken: the team holding the name } or { error }.
// replaceId: the team the person chose to replace (by name collision, or because they are editing it).
function saveInto(teams, team, { replaceId = '', now = Date.now() } = {}) {
  const error = problem(team);
  if (error) return { error };
  const clash = teams.find((x) => sameProject(x, team) && sameName(x, team) && x.id !== replaceId);
  if (clash) return { taken: clash };
  const old = teams.find((x) => x.id === replaceId);
  const saved = { ...team, id: old ? old.id : `t${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`, uses: old ? old.uses : 0, lastUsedAt: old ? old.lastUsedAt : 0, savedAt: now };
  return { saved, teams: old ? teams.map((x) => (x === old ? saved : x)) : [...teams, saved] };
}

// A plan file (the team plan shape) as rows for the save form. null when there is nothing usable.
function rowsFromPlan(text, projectRoot) {
  let p;
  try { p = JSON.parse(text); } catch { return null; }
  if (!p || p.v !== 1 || !Array.isArray(p.jobs) || !p.jobs.length) return null;
  const jobs = p.jobs.filter((j) => j && typeof j === 'object').map((j) => ({ ...j, cwd: projectRoot, lead: false }));
  if (!jobs.length) return null;
  jobs[0].lead = true;
  const { team, notes } = cleanTeam({ ...p, name: p.title, jobs, projectRoot });
  return { title: team.title, goal: team.goal, pace: team.pace, jobs: team.jobs, notes };
}

// Does the screen look as if the program is asking something? Then nothing is typed (S-K08-3). Errs towards yes.
function asks(agent, screen) {
  const tail = String(screen || '').split('\n').slice(-30);
  if (promptOn(agent, tail.join('\n'))) return true;
  const text = tail.join('\n');
  const numbered = tail.filter((l) => /^[\s│|]*[❯›>▶]?\s*\d[.)]\s+\S/.test(l)).length;
  const pointed = tail.some((l) => /^[\s│|]*[❯›▶]\s*\d[.)]\s/.test(l));
  return (numbered >= 2 && pointed) || /\(y\/n\)|\[y\/n\]|press (enter|return) to (continue|confirm|log ?in)|(do you )?trust (this|the)[^\n]{0,20}(folder|director|files|contents)|(log|sign) ?in (to|with) |select login method/i.test(text);
}

// Has the agent put anything of its own on screen? Not while the last thing there is still the command that started it.
function notUp(screen, cmd) {
  const last = String(screen || '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).pop() || '';
  const command = String(cmd || '').trim();
  return !last || (!!command && last.endsWith(command)) || /[%$#❯]\s+(\S*\/)?(claude|codex)(\s+-{1,2}[\w-]+([= ]\S+)?)*$/.test(last);
}

function register(api) {
  const store = api.store({ version: 1 });
  const load = () => {
    const d = store.get();
    return (d && Array.isArray(d.teams) ? d.teams : []).map((t) => cleanTeam(t).team).filter((t) => t.id && t.name);
  };
  const write = (teams) => store.set({ teams });

  api.handle('list', ({ projectRoot, project }) => load().filter((t) => sameProject(t, { projectRoot: String(projectRoot || ''), project: String(project || '') })));
  api.handle('count', () => load().length);
  // Home-folder teams whose project name is not open (it was renamed, or closed). Listed apart; moved only by a press.
  const elsewhere = (t, root, open) => root === os.homedir() && t.projectRoot === root && !(open || []).includes(t.project);
  api.handle('elsewhere', ({ projectRoot, open }) => load().filter((t) => elsewhere(t, projectRoot, open)));
  api.handle('adopt', ({ id, project }) => {
    const teams = load();
    const t = teams.find((x) => x.id === id && x.projectRoot === os.homedir());
    if (!t) return { error: 'That team is gone.' };
    if (teams.some((x) => x !== t && sameProject(x, { ...t, project }) && sameName(x, t))) return { error: 'That name is taken.' };
    write(teams.map((x) => (x === t ? { ...t, project: String(project) } : x)));
    return { moved: true };
  });
  api.handle('check', ({ team }) => cleanTeam(team));
  api.handle('save', ({ team, replaceId }) => {
    const c = cleanTeam(team);
    // Only what the person has seen is kept: if cleaning changed a text, they get it back to look at first.
    const changed = c.team.jobs.some((j, i) => j.brief !== plain(team.jobs[i].brief).replace(/^\n+|\s+$/g, ''));
    if (changed) return { changed: c.team, notes: c.notes };
    const r = saveInto(load(), c.team, { replaceId });
    if (r.teams) write(r.teams);
    return { saved: r.saved, taken: r.taken, error: r.error };
  });
  api.handle('remove', ({ id }) => { write(load().filter((t) => t.id !== id)); return true; });
  api.handle('used', ({ id }) => { write(load().map((t) => (t.id === id ? { ...t, uses: t.uses + 1, lastUsedAt: Date.now() } : t))); return true; });
  api.handle('asks', ({ agent, screen }) => asks(agent, screen));
  api.handle('notUp', ({ screen, cmd }) => notUp(screen, cmd));
  api.handle('folders', ({ paths }) => Object.fromEntries((paths || []).map((p) => {
    try { return [p, path.isAbsolute(p) && fs.statSync(p).isDirectory()]; } catch { return [p, false]; }
  })));
  api.handle('plan', ({ projectRoot }) => {
    const root = String(projectRoot || '');
    if (!path.isAbsolute(root)) return null;
    const file = path.join(root, '.runcom', 'plan.json');
    try {
      if (!fs.existsSync(file) || !inside(root, file)) return null;
      const st = fs.statSync(file);
      return st.isFile() && st.size <= 1 << 20 ? rowsFromPlan(fs.readFileSync(file, 'utf8'), root) : null;
    } catch { return null; }
  });
}

module.exports = { register, cleanBrief, cleanTeam, problem, saveInto, rowsFromPlan, asks, notUp, plain };
