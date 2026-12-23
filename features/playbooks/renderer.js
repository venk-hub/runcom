// SPDX-License-Identifier: Apache-2.0
// "Saved teams" (K08, module "playbooks"): save the agent panes of a tab with their instructions, and start them again.
// API: features/api.js. Nothing starts without a press on "Start team".
(function () {
  'use strict';
  window.features.register('playbooks', (api) => {
    const h = api.h;
    const LABEL = { claude: 'Claude Code', codex: 'Codex' };
    // The same characters main.js keeps out of saved text, for what is typed here and sent without being saved.
    const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u00ad\u180e\u3164]/gu;
    const WAIT = { done: 1500 }; // how long "Sent to the lead" shows before going there

    let view = 'loading'; // loading, error, list, form, confirm, delete, review, sent
    let teams = [];
    let place = { project: '', root: '', tab: '', ids: [] };
    let draft = null; // the save / edit form, kept while the sheet is closed
    let ask = null; // what the confirm or delete view is about
    let review = null;
    let sent = null; // the last team sent to a lead
    let prior = null; // what had the keyboard before the sheet opened
    let pill = null;
    let saved = 0; // how many teams are kept, in all projects
    let others = []; // teams under a home-folder project name that is not open now
    let moveError = '';
    let moving = ''; // the team whose "Move here" has been pressed once
    let lastKey = ''; // the control last focused, for when a redraw finds the focus on the card itself

    const sheet = api.registerOverlay({ label: 'Saved teams', onClose: restoreFocus });

    sheet.body.addEventListener('focusin', (e) => { if (e.target.dataset.k) lastKey = e.target.dataset.k; });

    // ----- where the person is -----
    function whereAmI() {
      const tab = api.currentTab();
      const shown = api.getProjects().find((p) => p.shown) || { name: '', root: '' };
      return { project: shown.name, root: shown.root || '', tab: tab ? tab.name : '', ids: tab ? tab.panes : [] };
    }
    const paneOf = (id) => api.getPanes().find((p) => p.id === id) || null;
    // The program only, never a word further along the command line: `vim claude` is not Claude Code. The text of a team
    // is typed into whatever this says is an agent. (An agent installed from npm can show as `node …/codex`.)
    const programIs = (cmd, agent) => {
      const words = String(cmd || '').trim().split(/\s+/);
      const base = (w) => String(w || '').replace(/^.*\//, '').toLowerCase();
      const program = /^(node|bun)$/.test(base(words[0])) ? words.slice(1).find((w) => !w.startsWith('-')) : words[0];
      return new RegExp(`^${agent}(\\.exe|\\.js)?$`).test(base(program));
    };
    const runs = (p, agent) => !!p && p.busy && (p.agent === agent || programIs(p.cmd, agent));
    const agentIn = (p) => ['claude', 'codex'].find((a) => runs(p, a)) || '';

    // ----- opening and closing -----
    function open() {
      if (sheet.isOpen) return;
      prior = document.activeElement;
      place = whereAmI();
      sheet.open();
      if (draft && draft.root === place.root && draft.project === place.project) { view = 'form'; draw(); return; }
      load();
    }
    const toggle = () => (sheet.isOpen ? sheet.close() : open());
    function restoreFocus() {
      const back = prior;
      prior = null;
      // api.js focuses the current tile after this; then the exact control from before takes it back.
      if (back) setTimeout(() => { if (!sheet.isOpen && back.isConnected) back.focus(); }, 0);
    }
    function goTo(pane) {
      prior = null;
      sheet.close();
      // after the Return that pressed the button is over, so it cannot reach the pane
      setTimeout(() => api.goToPane(pane), 50);
    }
    async function load() {
      view = 'loading'; draw();
      moving = '';
      try {
        teams = await api.invoke('list', { projectRoot: place.root, project: place.project });
        saved = await api.invoke('count');
        others = await api.invoke('elsewhere', { projectRoot: place.root, open: api.getProjects().map((p) => p.name) });
        view = 'list';
      } catch (err) { console.error('saved teams:', err); view = 'error'; }
      draw();
      updatePill();
    }
    function updatePill() {
      if (!pill && saved) pill = api.addPill({ text: 'Saved teams', title: 'Saved teams (⌘⇧Y)', onClick: toggle });
      if (pill) pill.set({ hidden: !saved });
    }

    // ----- small builders -----
    const btn = (key, text, onClick, cls = '') => {
      const b = h('button', `pb-btn ${cls}`.trim(), text);
      b.type = 'button';
      b.dataset.k = key;
      b.onclick = onClick;
      return b;
    };
    const field = (key, label, value, onInput, { area = false, placeholder = '' } = {}) => {
      const wrap = h('label', 'pb-field');
      const input = h(area ? 'textarea' : 'input', 'pb-input');
      input.dataset.k = key;
      input.value = value;
      input.placeholder = placeholder;
      input.spellcheck = false;
      if (area) input.rows = Math.min(14, Math.max(3, String(value).split('\n').length + 1));
      input.oninput = () => onInput(input.value);
      wrap.append(h('span', 'pb-label', label), input);
      return wrap;
    };
    const actions = (...items) => { const d = h('div', 'pb-actions'); d.append(...items.filter(Boolean)); return d; };
    const note = (text, cls = '') => h('p', `pb-note ${cls}`.trim(), text);

    // ----- drawing -----
    function draw(focusKey) {
      if (!sheet.isOpen) return;
      const body = sheet.body;
      const had = focusKey || (document.activeElement === body ? lastKey : body.contains(document.activeElement) && document.activeElement.dataset.k) || '';
      const scroll = body.scrollTop;
      const head = h('div', 'pb-head');
      head.append(h('h2', 'pb-title', 'Saved teams'), h('span', 'pb-where', [place.project, place.tab].filter(Boolean).join(' · ')));
      const main = h('div', 'pb-main');
      const dock = h('div', 'pb-dock'); // what decides the view, and why it cannot: pinned, never below the fold
      VIEWS[view](main, dock);
      const foot = h('div', 'pb-foot');
      const bar = h('div', 'pb-bar');
      bar.append(h('span', 'pb-hint', `Typing stays here · ${view === 'list' ? '↵ open · E edit · Esc close' : ['review', 'confirm', 'delete'].includes(view) ? 'Esc back' : 'Esc close'}`), btn('close', 'Close', () => sheet.close()));
      foot.append(dock, bar);
      body.replaceChildren(head, main, foot);
      body.scrollTop = scroll;
      const want = (had && body.querySelector(`[data-k="${CSS.escape(had)}"]:not(:disabled)`))
        || body.querySelector('[data-first]') || body.querySelector('.pb-main [data-k]:not(:disabled)') || body;
      want.focus();
      lookAtRead();
    }

    const VIEWS = {
      loading(main) { main.append(note('Loading saved teams…')); },
      error(main) {
        main.append(note('Could not load saved teams.', 'pb-bad'), actions(btn('again', 'Try again', load)));
      },
      list(main) {
        const away = () => {
          if (!others.length) return;
          main.append(h('h3', '', 'Saved under a project that is not open'));
          for (const t of others) {
            const row = h('div', 'pb-row');
            row.append(h('div', 'pb-name', `${t.name} · ${t.project || '(no name)'}`), btn(`adopt:${t.id}`, moving === t.id ? 'Press again to move' : 'Move here', async () => {
              if (moving !== t.id) { moving = t.id; draw(`adopt:${t.id}`); return; } // another project's team: two presses
              moving = '';
              try { moveError = (await api.invoke('adopt', { id: t.id, project: place.project })).error || ''; } catch (err) { console.error('saved teams:', err); }
              load();
            }));
            main.append(row);
          }
          if (moveError) main.append(note(moveError, 'pb-bad'));
        };
        if (!teams.length) {
          const save = btn('save', 'Save this team', () => newDraft(), 'pb-primary');
          save.dataset.first = '1';
          main.append(h('h3', '', 'No saved teams.'), note('Save this team to use it again.'), actions(save));
          away();
          return;
        }
        main.append(h('h3', '', `This project · ${place.project}`));
        if (teams.length > 9) main.append(note(`${teams.length} saved teams`, 'pb-dim'));
        const list = h('div', 'pb-list');
        teams.forEach((t, i) => {
          const row = h('div', 'pb-row');
          row.tabIndex = 0;
          row.dataset.k = `t:${t.id}`;
          if (!i) row.dataset.first = '1';
          const name = h('div', 'pb-name', `${t.name} · ${t.jobs.length} ${t.jobs.length === 1 ? 'pane' : 'panes'} · sent to a lead ${t.uses}×`);
          if (t.lastUsedAt) name.append(h('span', 'pb-dim', ` · last sent ${new Date(t.lastUsedAt).toLocaleDateString()}`));
          row.append(name, btn(`run:${t.id}`, 'Run', () => startReview(t)), btn(`edit:${t.id}`, 'Edit', () => editTeam(t)),
            btn(`del:${t.id}`, 'Delete', () => { ask = { team: t }; view = 'delete'; draw('keep'); }));
          row.addEventListener('keydown', (e) => {
            if (e.target !== row || e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); startReview(t); }
            if (e.key.toLowerCase() === 'e') { e.preventDefault(); editTeam(t); }
          });
          list.append(row);
        });
        main.append(list, actions(btn('save', 'Save this team', () => newDraft())));
        away();
      },
      delete(main) {
        const t = ask.team;
        const keep = btn('keep', 'Cancel', () => { view = 'list'; draw(`t:${t.id}`); });
        keep.dataset.first = '1';
        main.append(h('h3', '', `Delete ${t.name}?`), note('Its saved instructions are removed. This cannot be undone. Panes are not touched.'),
          actions(keep, btn('delete', 'Delete', async () => {
            try { await api.invoke('remove', { id: t.id }); } catch (err) { console.error('saved teams:', err); }
            load();
          }, 'pb-danger')));
      },
      form: drawForm,
      confirm(main) {
        const cancel = btn('cancel', 'Cancel', ask.back);
        cancel.dataset.first = '1';
        main.append(h('h3', '', `Changes to ${ask.old.name}`));
        for (const c of ask.changes) {
          const box = h('div', 'pb-job');
          box.append(h('div', 'pb-role', c.what), h('div', 'pb-label', 'Now saved'), h('pre', 'pb-text', c.old || '(nothing)'),
            h('div', 'pb-label', 'Replaced by'), h('pre', 'pb-text', c.now || '(removed)'));
          main.append(box);
        }
        main.append(actions(cancel, btn('commit', 'Save changes', ask.commit, 'pb-primary')));
      },
      review: drawReview,
      sent: drawSent,
    };

    // ----- save and edit -----
    const PANE_NUMBER = /\b(pane|tile)\s*#?\d+\b/i;
    const paneNumberWarning = (brief) => {
      const el = h('div', 'pb-warn', 'Mentions a pane number. Pane numbers change each run: check it.');
      el.hidden = !PANE_NUMBER.test(brief);
      return el;
    };
    const rowOf = (j) => ({ ...j });
    async function newDraft(fromPanes = false) {
      place = whereAmI();
      let plan = null;
      if (!fromPanes && place.root) { try { plan = await api.invoke('plan', { projectRoot: place.root }); } catch (err) { console.error('saved teams:', err); } }
      const agents = api.getPanes().filter((p) => place.ids.includes(p.id) && agentIn(p));
      const leads = new Set(agents.map((p) => p.driver).filter(Boolean));
      const lead = agents.find((p) => leads.has(p.id)) || agents[0];
      let n = 0;
      const jobs = plan ? plan.jobs.map(rowOf) : agents.map((p) => ({
        name: p.name || (p === lead ? 'lead' : `helper-${++n}`), agent: agentIn(p), cwd: p.cwd, brief: '', lead: p === lead, pane: p.id,
      }));
      draft = { root: place.root, project: place.project, name: plan ? plan.title : '', goal: plan ? plan.goal : '', pace: plan ? plan.pace : 1, jobs, fromPlan: !!plan, replaceId: '', message: '', notes: plan ? plan.notes : [], taken: null };
      view = 'form';
      draw('name');
    }
    function editTeam(t) {
      draft = { root: place.root, project: place.project, name: t.name, goal: t.goal, pace: t.pace, jobs: t.jobs.map(rowOf), replaceId: t.id, old: t, message: '', notes: [], taken: null };
      view = 'form';
      draw('name');
    }
    const leaveForm = () => { draft = null; load(); };
    function drawForm(main, dock) {
      const d = draft;
      main.append(h('h3', '', d.replaceId ? 'Edit team' : 'Save this team'));
      if (!d.jobs.length) {
        main.append(note('No agent panes in this tab. Start Claude Code or Codex in a pane first.'), actions(btn('cancel', 'Cancel', leaveForm)));
        return;
      }
      if (d.fromPlan) main.append(note("Filled in from this project's plan (.runcom/plan.json). Check it."), actions(btn('panes', "Use this tab's panes instead", () => newDraft(true))));
      // the empty boxes are not a fault: say so, above the first of them
      if (!d.replaceId && !d.fromPlan && d.jobs.some((j) => !j.brief.trim())) main.append(note('Runcom does not keep what a pane was told, so the instructions start empty. Type what each pane should do every time.', 'pb-typed'));
      main.append(field('name', 'Name', d.name, (v) => { d.name = v; d.taken = null; }));
      main.querySelector('[data-k="name"]').maxLength = 200;
      d.jobs.forEach((j, i) => {
        const box = h('div', 'pb-job');
        const top = h('div', 'pb-jobtop');
        const who = h('select', 'pb-input');
        who.dataset.k = `agent:${i}`;
        who.setAttribute('aria-label', 'Agent');
        for (const [value, label] of [['', 'Pick an agent'], ...Object.entries(LABEL)]) { const o = h('option', '', label); o.value = value; who.append(o); }
        who.value = j.agent || '';
        who.onchange = () => { j.agent = who.value; };
        top.append(btn(`lead:${i}`, j.lead ? '● Lead' : 'Make lead', () => { d.jobs.forEach((x) => { x.lead = x === j; }); draw(); }, j.lead ? 'pb-on' : ''),
          who, btn(`drop:${i}`, 'Leave out', () => { d.jobs.splice(i, 1); draw('name'); }));
        box.append(top, field(`role:${i}`, j.lead ? 'Lead · role' : 'Helper · role', j.name, (v) => { j.name = v; }),
          field(`cwd:${i}`, 'Folder', j.cwd || d.root, (v) => { j.cwd = v; }),
          field(`brief:${i}`, 'Instructions', j.brief, (v) => { j.brief = v; numbered.hidden = !PANE_NUMBER.test(v); }, { area: true, placeholder: 'What should this pane do every time?' }));
        box.querySelector(`[data-k="role:${i}"]`).maxLength = 40;
        const numbered = paneNumberWarning(j.brief);
        box.append(numbered);
        if (!j.brief.trim()) {
          const miss = h('div', 'pb-warn', `No instructions saved · ${j.name}`);
          if (j.pane && paneOf(j.pane)) miss.append(h('span', '', ' Check its pane. '), btn(`see:${i}`, 'Go to pane', () => goTo(j.pane)));
          box.append(miss);
        }
        main.append(box);
      });
      main.append(note('Saved on this Mac, in Runcom’s own folder (features/playbooks.json). No terminal output or history is saved.', 'pb-dim'));
      for (const n of d.notes) main.append(note(n, 'pb-attn'));
      if (d.taken) {
        dock.append(note('That name is taken.', 'pb-attn'), actions(
          btn('replace', 'Replace', () => confirmReplace(d.taken)),
          btn('rename', 'Rename', () => { d.taken = null; draw('name'); })));
      }
      if (d.message) dock.append(note(d.message, 'pb-bad'));
      dock.append(actions(btn('cancel', 'Cancel', leaveForm), btn('store', 'Save team', trySave, 'pb-primary')));
    }
    const teamFromDraft = () => ({ name: draft.name, title: draft.name, goal: draft.goal, pace: draft.pace, projectRoot: draft.root, project: draft.project, jobs: draft.jobs.map((j) => ({ ...j, cwd: j.cwd || draft.root })) });
    function differences(old, now) {
      const out = [];
      const add = (what, a, b) => { if (a !== b) out.push({ what, old: a, now: b }); };
      add('Name', old.name, now.name);
      add('Goal', old.goal || '', now.goal || '');
      const order = (team, other) => team.jobs.map((j) => j.name).filter((name) => other.jobs.some((j) => j.name === name)).join(', ');
      add('Order of panes', order(old, now), order(now, old));
      const describe = (j) => `${j.lead ? 'Lead' : 'Helper'} · ${LABEL[j.agent] || ''} · ${j.cwd}`;
      const names = [...new Set([...old.jobs, ...now.jobs].map((j) => j.name))];
      for (const name of names) {
        const a = old.jobs.find((j) => j.name === name);
        const b = now.jobs.find((j) => j.name === name);
        add(`${name} · role, agent and folder`, a ? describe(a) : '', b ? describe(b) : '');
        add(`${name} · instructions`, a ? a.brief : '', b ? b.brief : '');
      }
      return out;
    }
    async function store(replaceId) {
      const d = draft;
      let r;
      try { r = await api.invoke('save', { team: teamFromDraft(), replaceId }); } catch (err) {
        console.error('saved teams:', err);
        d.message = 'Could not save this team. Your tab is unchanged.';
        view = 'form'; draw();
        return null;
      }
      view = 'form';
      d.message = r.error || '';
      d.notes = [];
      d.taken = r.taken || null;
      if (r.changed) {
        d.jobs.forEach((j, i) => { j.brief = r.changed.jobs[i].brief; });
        d.notes = [...r.notes, 'Check the instructions above, then save again.'];
        d.message = 'Not saved yet: some text was changed. Check it, then save again.';
      }
      if (r.saved) { draft = null; await load(); draw(`t:${r.saved.id}`); return r.saved; }
      draw();
      // what was changed has to be seen before it is saved
      if (r.changed) sheet.body.querySelector('.pb-main .pb-attn')?.scrollIntoView({ block: 'center' });
      return null;
    }
    // Writing over a saved team: show what changes first.
    async function confirmReplace(old) {
      const checked = (await api.invoke('check', { team: teamFromDraft() })).team;
      const changes = differences(old, checked);
      if (!changes.length) { store(old.id); return; }
      ask = { old, changes, back: () => { view = 'form'; draw('name'); }, commit: () => store(old.id) };
      view = 'confirm';
      draw('cancel');
    }
    function trySave() {
      if (draft.replaceId) confirmReplace(draft.old).catch((err) => { console.error('saved teams:', err); draft.message = 'Could not save this team. Your tab is unchanged.'; draw(); });
      else store('');
    }

    // ----- run review -----
    // Run sends ONE message to a lead pane the person picks. The lead opens and starts the helpers with `runcom start`.
    async function startReview(team) {
      review = { team, job: '', name: team.name, lead: 0, message: '', sending: false, rows: team.jobs.map((j) => ({ ...j, cwd: j.cwd || place.root, left: false, missing: false })) };
      await checkFolders();
      view = 'review';
      draw('job');
    }
    async function checkFolders() {
      const ok = await api.invoke('folders', { paths: review.rows.map((r) => r.cwd) });
      for (const r of review.rows) r.missing = !ok[r.cwd];
    }
    const sh = (w) => (/^[\w@%+=:,./~-]+$/.test(w) ? w : `'${String(w).replace(/'/g, `'\\''`)}'`);
    const tabName = () => (review.name.replace(/\s+/g, ' ').trim() || review.team.name).slice(0, 40);
    // Exactly what the lead pane gets.
    function messageFor(line = review.job) {
      const job = line.replace(UNSEEN, '').trim() || '(what you type above)';
      const live = review.rows.filter((r) => !r.left);
      const lead = live.find((r) => r.lead);
      const helpers = live.filter((r) => !r.lead);
      let text = `This time: ${job}\n\nYou are the lead of the saved team "${review.team.name}". Your own instructions:\n${lead ? lead.brief : ''}`;
      if (!helpers.length) return text;
      text += `\n\nStart ${helpers.length === 1 ? 'this helper: open a pane' : `these ${helpers.length} helpers, one at a time. For each: open a pane`} with its "open" command; put "This time: ${job}", a blank line and its instructions, word for word, in a file; then run its "start" command with that pane number and file.`
        + ' Keep --ask and never add --trust. If a pane asks something or does not start, tell me and press nothing there.';
      helpers.forEach((r, i) => {
        text += `\n\nHelper ${i + 1}: ${r.name} (${LABEL[r.agent] || 'no agent'})\nopen: runcom new --tab ${sh(tabName())} --cwd ${sh(r.cwd)}\nstart: runcom start <pane> ${r.agent} --ask --task <file>\nInstructions:\n${r.brief}\n(end of instructions for ${r.name})`;
      });
      return text;
    }
    function blocker() {
      const live = review.rows.filter((r) => !r.left);
      const noBrief = live.find((r) => !r.brief.trim());
      if (noBrief) return `No instructions saved · ${noBrief.name}`;
      const gone = live.find((r) => r.missing);
      if (gone) return `Folder not found · ${gone.name}`;
      if (live.some((r) => !r.agent)) return 'Every pane needs Claude Code or Codex.';
      if (!live.some((r) => r.lead)) return 'The team needs its lead. Put it back, or edit the team.';
      return '';
    }
    // A Codex pane can be a helper but not lead one: its sandbox blocks Runcom's socket, so `runcom new` and `start` fail there.
    const hasHelpers = () => review.rows.some((r) => !r.left && !r.lead);
    // Only this project's panes: one client's instructions never go to another's lead, and the helpers' tab opens there.
    const here = (p) => p.project === place.project && p.projectRoot === place.root;
    const canLead = (p) => here(p) && (hasHelpers() ? agentIn(p) === 'claude' : !!agentIn(p));
    const leadPanes = () => api.getPanes().filter(canLead);
    // Start stays off until the end of the message has been on screen (S-K08-1). What counts as "the message" leaves out
    // the job line, which the person types: any other change to it has to be read to the end again.
    const wasRead = () => review.seen === messageFor('-');
    function lookAtRead() {
      if (view !== 'review' || !sheet.isOpen) return;
      const text = sheet.body.querySelector('.pb-send');
      const foot = sheet.body.querySelector('.pb-foot');
      if (!text || !foot) return;
      if (text.getBoundingClientRect().bottom <= foot.getBoundingClientRect().top + 1) review.seen = messageFor('-');
      const start = sheet.body.querySelector('[data-k="start"]');
      start.disabled = !!blocker() || review.sending || !wasRead();
      sheet.body.querySelector('.pb-unread').hidden = wasRead();
    }
    sheet.body.addEventListener('scroll', lookAtRead);
    window.addEventListener('resize', lookAtRead);
    function drawReview(main, dock) {
      const v = review;
      const preview = h('pre', 'pb-text pb-send');
      const refresh = () => { preview.textContent = messageFor(); lookAtRead(); };
      main.append(field('job', 'This time', v.job, (value) => {
        v.job = value;
        if (v.message) { v.message = ''; sheet.body.querySelector('.pb-why').textContent = blocker(); }
        refresh();
      }, { placeholder: 'What should the team do?' }));
      main.append(field('tabname', 'Name (of the helpers’ tab)', v.name, (value) => { v.name = value; refresh(); }), h('h3', '', 'The team'));
      v.rows.forEach((r, i) => {
        const box = h('div', `pb-job${r.left ? ' pb-out' : ''}`);
        box.tabIndex = 0;
        box.dataset.k = `member:${i}`;
        const runsAs = r.lead && hasHelpers() ? 'claude' : r.agent; // the lead of a team with helpers can only be Claude Code
        box.append(h('div', 'pb-role', `${r.lead ? 'Lead' : 'Helper'} · ${LABEL[runsAs] || 'no agent'} · ${r.name}`),
          h('div', 'pb-meta', `Folder: ${r.cwd}${r.lead ? ' · runs in the pane you pick below, as that pane is set now' : ' · started with --ask: it asks before acting'}`));
        const flip = () => { r.left = !r.left; v.message = ''; draw(); };
        if (r.left) box.append(note('Left out of this run. The saved team keeps it.', 'pb-attn'));
        else {
          if (!r.brief.trim()) box.append(h('div', 'pb-warn', `No instructions saved · ${r.name}`), note('Check its pane, or edit the team.'));
          box.append(paneNumberWarning(r.brief));
          if (r.missing) {
            box.append(h('div', 'pb-warn', `Folder not found · ${r.name}`),
              field(`newcwd:${i}`, 'Folder to use', r.cwd, (value) => { r.next = value; }),
              actions(btn(`folder:${i}`, 'Choose folder', async () => { r.cwd = (r.next || r.cwd).trim(); await checkFolders(); v.message = ''; draw(); })));
          }
        }
        box.append(actions(btn(`leave:${i}`, r.left ? 'Put back' : 'Leave out', flip)));
        box.addEventListener('keydown', (e) => { if (e.target === box && e.key === ' ') { e.preventDefault(); if (!e.repeat) flip(); } });
        main.append(box);
      });

      const panes = leadPanes();
      const pick = h('select', 'pb-input');
      pick.dataset.k = 'leadpane';
      for (const [value, label] of [[0, 'Pick the lead pane'], ...panes.map((p) => [p.id, `pane ${p.id}${p.name ? ` · ${p.name}` : ''} · ${LABEL[agentIn(p)]} · ${p.project} › ${p.tab}`])]) {
        const o = h('option', '', label); o.value = value; pick.append(o);
      }
      // another tile under the same number, or its agent started again, is not the pane that was picked
      const same = (p) => p.id === v.lead && p.jid === v.picked.jid && (!p.run || !v.picked.run || p.run === v.picked.run);
      if (v.lead && !panes.some(same)) v.lead = 0;
      pick.value = v.lead;
      pick.onchange = () => { v.lead = Number(pick.value); v.picked = paneOf(v.lead); v.message = ''; draw(); };
      const wrap = h('label', 'pb-field');
      wrap.append(h('span', 'pb-label', 'Send to (the lead)'), pick);
      main.append(wrap, note('Anything half typed in that pane is sent with it.', 'pb-dim'));
      if (hasHelpers()) main.append(note('A team with helpers needs a Claude Code lead: Codex cannot open or start panes.'));
      if (!panes.length) main.append(note(`No ${hasHelpers() ? 'Claude Code' : 'Claude Code or Codex'} pane in this project is open to lead. Start one, then come back.`, 'pb-attn'));

      const helpers = v.rows.filter((r) => !r.left && !r.lead).length;
      preview.textContent = messageFor(); // draw() looks at it once it is on screen; until then the old one still is
      const unread = note('Start team turns on once you have scrolled to the end of the message.', 'pb-attn pb-unread');
      unread.hidden = wasRead();
      // The buttons are pinned, so this line is the stop that takes the keyboard (and the view) to the end of the message.
      const end = note(`The lead is asked to start ${helpers} ${helpers === 1 ? 'helper' : 'helpers'}, one at a time. Nothing is sent until you press Start team.`);
      end.tabIndex = 0;
      end.dataset.k = 'end';
      main.append(h('h3', '', 'What the lead gets'), preview, end);
      const why = blocker();
      dock.append(unread, note(v.message || why, 'pb-bad pb-why'));
      const start = btn('start', 'Start team', send, 'pb-primary');
      start.disabled = !!why || v.sending || !wasRead();
      const asking = v.message && v.lead && paneOf(v.lead) ? btn('see', 'Go to pane', () => goTo(v.lead)) : null;
      dock.append(actions(btn('back', 'Back', load), btn('editteam', 'Edit team', () => editTeam(v.team)), asking, start));
    }

    async function send() {
      const v = review;
      if (v.sending || blocker() || !wasRead()) return;
      const refuse = (why) => { v.sending = false; v.message = why; draw(); };
      if (!v.job.replace(UNSEEN, '').trim()) { v.message = 'Type what the team should do.'; draw('job'); return; }
      const pane = v.lead && paneOf(v.lead);
      if (!pane) { v.message = 'Pick the lead pane.'; draw('leadpane'); return; }
      v.sending = true;
      const text = messageFor(); // fixed now: what was on screen at the press
      try {
        const agent = agentIn(pane);
        if (!canLead(pane)) return refuse(`That pane is not a ${hasHelpers() ? 'Claude Code' : 'Claude Code or Codex'} pane of this project now. Nothing was sent.`);
        if (pane.state === 'working') return refuse('That pane is working. Wait until it has finished. Nothing was sent.');
        if (await api.invoke('notUp', { screen: await api.screen(pane.id, 30), cmd: pane.cmd })) return refuse('That pane has not come up yet. Wait until the agent is ready. Nothing was sent.');
        if (pane.state === 'needs' || await api.invoke('asks', { agent, screen: await api.screen(pane.id, 30) })) return refuse('That pane is asking something. Answer it there first. Nothing was sent.');
        // Esc or Back while the pane was being looked at: nothing goes.
        if (review !== v || view !== 'review' || !sheet.isOpen) { v.sending = false; return undefined; }
        const { result } = await api.sendText(pane.id, text, { expect: agent, jid: v.picked.jid, run: v.picked.run });
        if (/^cooked/.test(result) || result === 'closed') return refuse('The pane could not take the text. Nothing was sent.');
        sent = { team: v.team, rows: v.rows, pane: pane.id, sure: result === 'working', asking: result === 'blocked', helpers: v.rows.filter((r) => !r.left && !r.lead).length, note: '' };
      } catch (err) {
        console.error('saved teams:', err);
        return refuse(err.message); // the guard refused: nothing was typed
      }
      v.sending = false;
      api.invoke('used', { id: v.team.id }).catch((err) => console.error('saved teams:', err));
      view = 'sent';
      draw('lead');
      const mine = sent;
      // Nothing left to decide: show the message, then go to the lead. A closed sheet takes no one anywhere.
      if (mine.sure && !runChanges(mine).length) setTimeout(() => { if (sent === mine && sheet.isOpen && view === 'sent') goTo(mine.pane); }, WAIT.done);
      return undefined;
    }
    // What this run would change in the saved team (panes left out, folders chosen).
    function proposed(r) {
      const kept = r.team.jobs.filter((j) => r.rows.some((x) => x.id === j.id && !x.left))
        .map((j) => ({ ...j, cwd: r.rows.find((x) => x.id === j.id).cwd }));
      return { ...r.team, jobs: kept };
    }
    const runChanges = (r) => differences({ ...r.team, jobs: r.team.jobs.map((j) => ({ ...j, cwd: j.cwd || place.root })) }, proposed(r));
    function saveRun(r) {
      ask = {
        old: r.team,
        changes: runChanges(r),
        back: () => { view = 'sent'; draw('savechanges'); },
        commit: async () => {
          try {
            const out = await api.invoke('save', { team: proposed(r), replaceId: r.team.id });
            if (!out.saved) throw new Error(out.error || 'the name is taken');
            load();
          } catch (err) { console.error('saved teams:', err); r.note = 'Could not save this team. Your tab is unchanged.'; view = 'sent'; draw(); }
        },
      };
      view = 'confirm';
      draw('cancel');
    }
    function drawSent(main) {
      const r = sent;
      const head = h('h3', '', r.sure ? 'Sent to the lead.' : 'Sent, but not sure it arrived.');
      head.setAttribute('role', 'status');
      main.append(head, note(r.sure ? `Pane ${r.pane} has it${r.helpers ? ` and is asked to start ${r.helpers} ${r.helpers === 1 ? 'helper' : 'helpers'}` : ''}.`
        : r.asking ? `Pane ${r.pane} is now asking something. Answer it there.` : `Check pane ${r.pane}. It will not be sent twice.`, r.sure ? '' : 'pb-attn'));
      if (r.note) main.append(note(r.note, 'pb-bad'));
      main.append(actions(
        btn('list', 'Back', load),
        runChanges(r).length ? btn('savechanges', 'Save changes', () => saveRun(r)) : null,
        paneOf(r.pane) ? btn('lead', 'Go to pane', () => goTo(r.pane), 'pb-primary') : null));
    }

    // ----- keys -----
    // A Return held down presses one thing on the card, once, and its repeats do not follow into the pane the card
    // hands the keyboard to (where it would answer whatever is being asked there). Held until the key is let go.
    let heldReturn = false;
    const letGo = (e) => { if (e.type === 'blur' ? e.target === window : e.key === 'Enter') heldReturn = false; };
    window.addEventListener('keyup', letGo, true);
    window.addEventListener('blur', letGo);
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const onCard = sheet.isOpen && sheet.el.contains(e.target);
      if (e.repeat && (heldReturn || (onCard && e.target.tagName !== 'TEXTAREA'))) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (onCard && !e.repeat) heldReturn = true;
    }, true);
    // Before api.js's own handlers: Esc leaves the inner view first, Tab stays inside, app shortcuts stay off the panes.
    window.addEventListener('keydown', (e) => {
      if (!sheet.isOpen || api.coreDialogOpen()) return;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.metaKey) {
        const own = e.shiftKey && e.code === 'KeyY';
        const editing = ['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyQ'].includes(e.code);
        if (!own && !editing) stop();
        return;
      }
      if (e.key === 'Escape') {
        stop();
        if (e.repeat) return;
        if (view === 'confirm') ask.back();
        else if (view === 'delete') { view = 'list'; draw(`t:${ask.team.id}`); }
        else if (view === 'review') load();
        else sheet.close(); // the save form is kept, as with a click outside; only Cancel discards it
        return;
      }
      const all = [...sheet.body.querySelectorAll('button, input, textarea, select, [tabindex="0"]')].filter((x) => !x.disabled);
      const at = all.indexOf(document.activeElement);
      const move = (list, i) => { const t = list[(i + list.length) % list.length]; if (t) { t.focus(); t.scrollIntoView({ block: 'nearest' }); } };
      if (e.key === 'Tab') { stop(); move(all, at < 0 ? 0 : at + (e.shiftKey ? -1 : 1)); return; }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !/^(TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        const step = e.key === 'ArrowDown' ? 1 : -1;
        stop();
        // from a saved team, the arrows go team to team; past either end, on to the buttons
        const rows = all.filter((x) => x.classList.contains('pb-row') && x.tabIndex === 0);
        const row = rows.indexOf(document.activeElement);
        if (row >= 0 && rows[row + step]) move(rows, row + step);
        else move(all, at < 0 ? 0 : at + step);
      }
    }, true);

    api.registerCommand({ id: 'open', label: 'Saved teams', section: 'Agents', shortcut: 'meta+shift+y', run: toggle });
    api.invoke('count').then((n) => { saved = n; updatePill(); }).catch((err) => console.error('saved teams:', err));
    api.provide({ open, wait: WAIT }); // wait: for tests
  });
})();
