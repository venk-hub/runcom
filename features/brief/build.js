// SPDX-License-Identifier: Apache-2.0
// Pure: facts in, sections out (shape: fixture.json). Owner: data engineer.
//
// events (oldest first): { at, jid, pane, name, project, projectRoot, tab, agent, state, text, unverified }
//   state: 'working' | 'needs' | 'done' | 'error' | null (idle) | 'closed' | 'stopped' (its run ended) | 'report'
'use strict';
const path = require('path');

const MAX_ROWS = 50;
const MAX_FILES = 50;
const MAX_SILENT = 10;
const BUSY = { working: 'it was working', needs: 'it was waiting on you' };

// What each tile's latest turn came to.
function tiles(events) {
  const out = new Map();
  for (const e of events) {
    if (!e.jid) continue;
    let t = out.get(e.jid);
    if (!t) out.set(e.jid, t = { last: e, phase: '', at: 0, note: '', agent: '', turn: 0, report: null, stated: false, closed: false });
    t.last = { ...t.last, ...e, name: e.name || t.last.name, project: e.project || t.last.project, projectRoot: e.projectRoot || t.last.projectRoot, tab: e.tab || t.last.tab, agent: e.agent || t.last.agent };
    if (e.state === 'report') { t.report = e; continue; }
    if (e.state) t.stated = true;
    const busy = t.phase === 'working' || t.phase === 'needs';
    const hadAgent = t.agent;
    if (e.state !== 'closed' && e.state !== 'stopped') t.agent = e.agent || '';
    t.closed = e.state === 'closed';
    const fail = (note) => { t.phase = 'failed'; t.at = e.at; t.note = note; };
    if (e.state === 'working' || e.state === 'needs') {
      if (!busy) t.turn = e.at; // a new turn: an older report is not about it
      t.phase = e.state; t.at = e.at;
    } else if (e.state === 'done') {
      t.phase = 'done'; t.at = e.at;
    } else if (e.state === 'error') {
      fail(e.text ? `Reported an error: ${e.text}` : 'Reported an error');
    } else if (e.state === 'stopped') {
      fail(e.text);
    } else if (e.state === 'closed') {
      if (busy) fail(`The tile was closed while ${BUSY[t.phase]}`);
    } else if (busy) { // idle. After done or error it only means "seen"
      if (hadAgent && !e.agent) fail(`The agent exited while ${BUSY[t.phase]}`);
      else { t.phase = 'idle'; t.at = e.at; } // stopped, and did not say whether it finished
    }
  }
  return out;
}

const clock = (at, now) => {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === new Date(now).toDateString() ? hm : `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${hm}`;
};
const called = (name, pane) => (name ? `“${name}”` : `Tile #${pane}`);

// open: Map jid -> the live view of that tile (any window). panes: the asking window's api.getPanes().
// repos: [{ root, label, branch, commits, files, total, cut }] from collect.js. problems: [string].
function build({ now = 0, since = 0, sinceWhy = 'none', projectRoot = '', events = [], open = new Map(), panes = [], repos = [], problems = [], gaps = [], started = 0, cut = 0 } = {}) {
  const done = [];
  const failed = [];
  const others = new Map(); // projectRoot -> { project, projectRoot, count }
  const unknown = [];
  const all = tiles(events);
  const here = new Map(panes.filter((p) => p && p.jid).map((p) => [p.jid, p]));

  for (const [jid, t] of all) {
    if (!['done', 'failed', 'idle'].includes(t.phase) || t.at < since) continue;
    const live = open.get(jid) || here.get(jid);
    const e = t.last;
    const root = (live && live.projectRoot) || e.projectRoot || '';
    if (root !== projectRoot) {
      const o = others.get(root) || { project: (live && live.project) || e.project || path.basename(root), projectRoot: root, count: 0 };
      o.count++;
      others.set(root, o);
      continue;
    }
    const r = t.report && t.report.at >= (t.turn || since) && t.report.text ? t.report : null;
    let note = t.note;
    if (t.phase === 'idle') {
      if (!r) {
        const name = (live ? live.name : e.name) || '';
        unknown.push({ text: `${called(name, (live && (live.id || live.pane)) || e.pane)} stopped working and did not say whether it finished.` });
        continue;
      }
      note = 'It stopped without saying it finished: this is its last report';
    }
    if (t.phase === 'done' && !r) note = 'Finished a turn and sent no report';
    if (r && r.unverified) note = [note, 'Runcom could not verify which tile sent this report'].filter(Boolean).join('. ');
    (t.phase === 'failed' ? failed : done).push({
      jid, pane: (live && (live.id || live.pane)) || e.pane || 0, name: (live ? live.name : e.name) || '', project: (live && live.project) || e.project || '',
      tab: (live && live.tab) || e.tab || '', agent: e.agent || '', at: t.at, open: !!live, claim: r ? r.text : '', note,
    });
  }

  for (const g of gaps) {
    if (g.to <= since) continue;
    unknown.push({ text: `Runcom was closed or not recording from ${clock(g.from, now)} to ${clock(g.to, now)}. What agents did then is not known.` });
  }
  // (with no absence recorded, `since` can be the record's own start: a young record says so)
  if (started > since + 60000 || (sinceWhy === 'none' && started > now - 864e5)) unknown.push({ text: `Runcom started keeping this record at ${clock(started, now)}. What happened before is not known.` });
  if (cut > since) unknown.push({ text: `The record was too long: entries before ${clock(cut, now)} were dropped.` });

  let silent = 0;
  for (const p of panes) {
    if (!p || !p.agent || p.state || p.projectRoot !== projectRoot) continue;
    const t = all.get(p.jid);
    if (t && t.stated) continue;
    if (++silent > MAX_SILENT) continue;
    const said = t && t.report && t.report.at >= since && t.report.text ? ` It sent this report: ${t.report.text}` : '';
    unknown.push({ text: `${called(p.name, p.id)} (${p.agent}) has no state in this record: it may have been idle, or it may not report its state.${said}` });
  }
  if (silent > MAX_SILENT) unknown.push({ text: `${silent - MAX_SILENT} more agents have no state in this record.` });

  for (const text of problems) unknown.push({ text });

  const files = [];
  for (const r of repos) {
    if (!r.total && !r.commits.length) continue;
    files.push({ root: r.root, label: r.label, branch: r.branch, commits: r.commits, files: r.files.slice(0, MAX_FILES), total: r.total });
    if (r.cut || r.total > MAX_FILES) unknown.push({ text: `The list of changes in ${r.label} was cut: there are more than shown.` });
  }

  const newest = (rows, name) => {
    rows.sort((a, b) => a.at - b.at);
    if (rows.length > MAX_ROWS) { unknown.push({ text: `${rows.length - MAX_ROWS} older rows under ${name} are not shown.` }); rows.splice(0, rows.length - MAX_ROWS); }
    return rows;
  };
  newest(done, 'Done');
  newest(failed, 'Failed or stopped early');
  return { since, now, sinceWhy, done, failed, files, unknown, elsewhere: [...others.values()] };
}

module.exports = { build, tiles };
