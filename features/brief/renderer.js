// SPDX-License-Identifier: Apache-2.0
// Module "brief": window part. Owner: view engineer.
// The palette command, the one-line offer after an absence, the overlay with its five sections, and the facts main.js
// keeps its record from (input times and pane states). Everything from agents, files and git is shown with textContent.
(function () {
  'use strict';
  window.features.register('brief', (api) => {
    const h = api.h;
    const LABEL = 'Brief: what happened while you were away';
    const touring = () => document.documentElement.classList.contains('tour-running');
    const quiet = (p) => Promise.resolve(p).catch((err) => { console.error('brief:', err.message); return null; });
    const call = (method, args = {}) => quiet(api.invoke(method, args));
    const button = (cls, text, fn) => {
      const b = h('button', cls, text);
      b.type = 'button';
      if (fn) b.addEventListener('click', fn);
      return b;
    };
    const kbd = (key) => h('kbd', '', key);
    // words with key names in small boxes, as the app labels its keys: keyed('Press ', kbd('Esc'), ' to close')
    const keyed = (tag, cls, ...parts) => { const el = h(tag, cls); el.append(...parts); return el; };
    const AGENT = { claude: 'Claude', codex: 'Codex' };
    const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
    const hm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const dayTime = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', ...(Date.now() - t > 6 * 864e5 ? { day: 'numeric', month: 'short' } : {}) });
    const when = (t) => (!t ? '' : new Date(t).toDateString() === new Date().toDateString() ? hm(t) : dayTime(t));

    // ----- what main.js records from -----
    let sentAt = 0;
    let inputAt = 0;
    function input(e) {
      if (!e.isTrusted) return; // text and clicks made by scripts or agents are not the person
      const now = Date.now();
      const back = now - inputAt >= 5 * 60000; // the first after a quiet spell goes at once: main may find an absence
      inputAt = now;
      if (!back && now - sentAt < 30000) return;
      sentAt = now;
      call('active').then(take);
    }
    window.addEventListener('keydown', input, true);
    window.addEventListener('mousedown', input, true);

    const views = new Map(); // pane id -> the last view sent
    const gone = new Set(); // jids of tiles seen to close
    const viewOf = (p) => ({ jid: p.jid, id: p.id, name: p.name, project: p.project, projectRoot: p.projectRoot, tab: p.tab, cwd: p.cwd, agent: p.agent, state: p.state, kind: p.kind, text: p.text });
    function sendPane(v) { views.set(v.id, v); call('pane', v); }
    api.onPaneState((p) => {
      if (p.state !== 'closed') return sendPane(viewOf(p));
      const last = views.get(p.id);
      if (!last) return;
      views.delete(p.id);
      gone.add(last.jid);
      call('pane', { ...last, state: 'closed' });
    });
    // A tile with no state says nothing through onPaneState (a new one, or an agent that left while idle): look for them.
    function sweep() {
      for (const p of api.getPanes()) {
        const was = views.get(p.id);
        if (!was || was.jid !== p.jid || was.agent !== p.agent || was.state !== p.state) sendPane(viewOf(p));
      }
    }

    // ----- the facts for one project -----
    // Waiting is read live, never from the record.
    async function gather(projectRoot) {
      sweep();
      let questions = null;
      const [brief, q] = await Promise.all([api.invoke('brief', { projectRoot, panes: api.getPanes() }), quiet(api.questions())]);
      if (q) questions = q;
      return { brief, questions };
    }
    const hasNews = ({ brief: b, questions }) => !!((questions && questions.length) || b.done.length || b.failed.length || b.elsewhere.length
      || b.files.some((r) => r.files.length || r.commits.length));

    // ----- the offer: one line above the tiles -----
    let pending = null; // an offer from main that is not on screen yet
    let offerEl = null;
    let waiting = 0; // timer
    function take(res) {
      if (!res || !res.offer) return;
      pending = res.offer;
      later(0);
    }
    function later(ms) { clearTimeout(waiting); waiting = setTimeout(showOffer, ms); }
    function dropOffer() {
      pending = null;
      clearTimeout(waiting);
      if (!offerEl) return;
      const had = offerEl.contains(document.activeElement);
      offerEl.remove();
      offerEl = null;
      if (had && api.focusedPane()) api.goToPane(api.focusedPane());
    }
    async function showOffer() {
      if (!pending) return;
      const offer = pending;
      const tab = api.currentTab();
      // the tour, the first-launch notice, the launcher, or tiles not back yet: ask again shortly
      if (touring() || api.coreDialogOpen() || !tab || !tab.panes.length) return later(1000);
      const facts = await quiet(gather(tab.projectRoot));
      if (pending !== offer) return;
      if (!facts) return later(5000);
      if (touring() || api.coreDialogOpen()) return later(1000);
      pending = null;
      if (brief.isOpen || !hasNews(facts)) return;
      if (offerEl) offerEl.remove();
      offerEl = h('div', 'brief-offer');
      offerEl.setAttribute('role', 'status');
      const text = h('span', 'brief-offer-text');
      text.append(`You were away since ${dayTime(offer.since)}. See what happened. Later: `, kbd('⌘⇧P'), ', then type “brief”.');
      const open = button('brief-offer-open', 'Open brief', () => { dropOffer(); brief.open(); });
      const no = button('brief-offer-no', 'Not now', dropOffer);
      // a click must not take the keyboard from the tile the person is typing in
      for (const b of [open, no]) b.addEventListener('mousedown', (e) => e.preventDefault());
      offerEl.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); dropOffer(); }
        e.stopPropagation();
      });
      offerEl.append(text, open, no);
      const resume = document.getElementById('restore-bar');
      (resume || document.getElementById('workspace')).before(offerEl);
    }
    api.on('wake', () => call('offer').then(take));

    // ----- the brief -----
    const brief = api.registerOverlay({ label: LABEL, onOpen: () => { dropOffer(); load(); } });
    brief.el.classList.add('brief-overlay');
    const body = brief.body;
    let scope = ''; // the project shown
    let home = ''; // the project it was opened from
    let turn = 0; // only the newest load draws
    let preview = null; // { back }: a file is being shown in place of the lists
    api.registerCommand({ id: 'open', label: LABEL, section: 'Agents', run: () => { if (brief.isOpen) load(); else brief.open(); } });

    function frame(...content) {
      const head = h('div', 'brief-head');
      const close = button('brief-button brief-close', 'Close ', () => brief.close());
      close.append(kbd('Esc'));
      head.append(h('h2', '', 'While you were away'), close);
      body.replaceChildren(head, ...content);
    }
    async function load(projectRoot) {
      const tab = api.currentTab();
      if (projectRoot === undefined) home = tab ? tab.projectRoot : '';
      scope = projectRoot === undefined ? home : projectRoot;
      preview = null;
      const mine = ++turn;
      frame(h('p', 'brief-dim', 'Reading what happened…'));
      body.focus();
      let facts;
      try { facts = await gather(scope); } catch (err) {
        if (mine !== turn) return;
        return frame(h('p', 'brief-problem', `Could not make the brief: ${err.message}`), keyed('p', 'brief-dim', 'Press ', kbd('Esc'), ' to close, then try again from ', kbd('⌘⇧P'), '.'));
      }
      if (mine !== turn || !brief.isOpen) return;
      draw(facts);
    }

    const projectName = (root) => {
      const p = api.getProjects().find((x) => x.root === root);
      return p ? p.name : root.split('/').filter(Boolean).pop() || root;
    };

    function section(cls, title, count, rows, empty) {
      const el = h('section', `brief-section brief-${cls}${count ? ' brief-has' : ''}`);
      el.append(h('h3', '', count ? `${title} (${count})` : title));
      if (rows.length) el.append(...rows);
      else el.append(h('p', 'brief-empty', empty));
      return el;
    }

    function who(row) {
      const name = [`#${row.pane}`, row.name].filter(Boolean).join(' ');
      return [name, AGENT[row.agent] || row.agent].filter(Boolean).join(' · ');
    }
    // Where a row's tile is now: in this window (go there), closed, or in another window.
    function tileOf(row) {
      const here = api.getPanes().find((p) => (row.jid ? p.jid === row.jid : p.id === row.pane));
      if (here) return { here };
      return { closed: row.open === false || gone.has(row.jid) };
    }
    function goTo(row, note) {
      const t = tileOf(row);
      if (t.here) { brief.close(); api.goToPane(t.here.id); return; }
      note.textContent = t.closed ? 'That tile is closed' : 'That tile is in another window';
    }
    function select(el) {
      for (const other of body.querySelectorAll('.brief-row.sel')) other.classList.remove('sel');
      if (el.classList.contains('brief-row')) el.classList.add('sel');
    }
    // Dressed as an Overview row (its classes), so every appearance styles the two alike.
    function tileRow(row, [kind, chip], ...lines) {
      const closed = !!tileOf(row).closed;
      const el = closed ? h('div', 'ov-row brief-row brief-gone') : button('ov-row brief-row');
      const top = h('span', 'ov-top');
      const note = h('span', 'ov-age brief-note', closed ? 'tile closed' : '');
      top.append(h('span', `ov-chip k-${kind}`, chip), h('span', 'ov-who', who(row)), note, h('span', 'ov-age', when(row.at)));
      el.append(top, ...lines);
      if (!closed) {
        el.addEventListener('click', () => goTo(row, note));
        // the row with the keyboard looks as the Overview's selected row does
        el.addEventListener('focus', () => select(el));
        el.addEventListener('blur', () => el.classList.remove('sel'));
      }
      return el;
    }
    // The claim is the agent's own words and is labelled so; a note is what Runcom itself saw.
    function said(row) {
      const out = [];
      if (row.claim) {
        const line = h('span', 'ov-doing brief-claim');
        line.append(h('span', 'brief-said', 'Agent said: '), `“${row.claim}”`);
        out.push(line);
      }
      if (row.note) out.push(h('span', 'ov-doing', row.note));
      return out;
    }

    function waitingSection(questions, failed) {
      if (!questions) return section('waiting', 'Waiting on you', 0, [], 'Could not read the waiting questions.');
      // a failure already listed under Failed is not listed a second time
      const mine = questions.filter((q) => q.projectRoot === scope && !(q.kind === 'failed' && failed.some((r) => r.jid === q.jid)));
      const rows = mine.map((q) => {
        const asked = String(q.excerpt || q.text || '').trim();
        return tileRow({ jid: q.jid, pane: q.pane, name: q.name, agent: q.agent, at: q.since },
          ['needs', 'needs you'],
          h('span', 'ov-doing', q.title || 'Waiting for you'), ...(asked ? [h('span', 'ov-task brief-excerpt', asked)] : []));
      });
      const deck = window.features.use('deck');
      if (rows.length && deck) rows.push(button('brief-button brief-decide', 'Answer in Decide', () => { brief.close(); deck.open(); }));
      return section('waiting', 'Waiting on you', mine.length, rows, 'Nothing is waiting on you.');
    }

    function fileRow(repo, f) {
      const deleted = f.change === 'deleted';
      const el = deleted ? h('div', 'brief-file brief-gone') : button('brief-file');
      el.append(h('span', 'brief-path', f.path), h('span', 'brief-change', f.change), h('span', 'brief-time', f.at ? when(f.at) : 'time unknown'));
      if (!deleted) el.addEventListener('click', () => openFile(repo, f, el));
      return el;
    }
    function filesSection(repos) {
      const shown = repos.filter((r) => r.files.length || r.commits.length);
      const rows = shown.map((r) => {
        const el = h('div', 'brief-repo');
        el.append(h('div', 'brief-repo-name', [r.label, r.branch && `branch ${r.branch}`].filter(Boolean).join(' · ')));
        for (const c of r.commits.slice(0, 5)) {
          const line = h('div', 'brief-commit');
          line.append(h('span', 'brief-hash', c.hash), h('span', 'brief-subject', c.subject), h('span', 'brief-time', when(c.at)));
          el.append(line);
        }
        if (r.commits.length > 5) el.append(h('div', 'brief-more', `and ${many(r.commits.length - 5, 'more commit')}`));
        el.append(...r.files.map((f) => fileRow(r, f)));
        if (r.total > r.files.length) el.append(h('div', 'brief-more', `and ${many(r.total - r.files.length, 'more file')}`));
        return el;
      });
      const count = shown.reduce((n, r) => n + Math.max(r.total || 0, r.files.length), 0);
      return section('files', 'Changed files', count, rows, 'No changed files found.');
    }

    async function openFile(repo, f, row) {
      const full = `${repo.root}/${f.path}`;
      const files = window.features.use('files');
      // the viewer reads only inside an open project (not, say, a worktree beside it): those are previewed here
      const viewable = api.getProjects().some((p) => p.root && full.startsWith(`${p.root}/`));
      if (viewable && files && typeof files.open === 'function') { brief.close(); files.open(full, { pin: true }); return; }
      const mine = ++turn;
      let text;
      try {
        const { base64 } = await api.artifacts.read(repo.root, full);
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        if (bytes.subarray(0, 8000).includes(0)) throw new Error('it is not a text file');
        text = new TextDecoder().decode(bytes);
      } catch (err) {
        if (mine !== turn) return;
        // (the core says "not in the project folder" for a file that is gone, too)
        const why = /ENOENT|not in the project folder/.test(err.message) ? 'it is gone, or outside this folder' : err.message;
        row.querySelector('.brief-change').textContent = `cannot show: ${why}`;
        return;
      }
      if (mine !== turn || !brief.isOpen) return;
      const lists = [...body.childNodes];
      const scrolled = body.scrollTop;
      const back = button('brief-button brief-back', '← Back ', () => {
        preview = null;
        body.replaceChildren(...lists);
        body.scrollTop = scrolled;
        row.focus();
      });
      back.append(kbd('Esc'));
      const pre = h('pre', 'brief-pre', text.length > 200000 ? `${text.slice(0, 200000)}\n\n… (cut here: the file is longer)` : text || '(empty file)');
      pre.tabIndex = 0;
      preview = { back };
      body.replaceChildren(back, h('div', 'brief-preview-name', `${f.path} (read only)`), pre);
      body.scrollTop = 0;
      back.focus();
    }

    function draw({ brief: b, questions }) {
      const since = h('p', 'brief-since', b.sinceWhy === 'away'
        ? `Since ${dayTime(b.since)}, when you last pressed a key or clicked in Runcom`
        : `Since ${dayTime(b.since)}. No time away was recorded, so this covers at most the last 24 hours.`);
      const where = h('div', 'brief-where');
      if (scope) where.append(h('span', 'brief-project', `Project: ${projectName(scope)}`));
      // other projects with something: main's counts, plus their questions
      const other = new Map(b.elsewhere.map((e) => [e.projectRoot, { name: e.project, count: e.count }]));
      for (const q of questions || []) {
        if (q.projectRoot === scope) continue;
        const e = other.get(q.projectRoot) || { name: q.project, count: 0 };
        e.count += 1;
        other.set(q.projectRoot, e);
      }
      if (home !== scope && !other.has(home)) other.set(home, { name: projectName(home), count: 0 });
      other.delete(scope);
      if (other.size) {
        where.append(h('span', 'brief-dim', 'Also:'));
        for (const [root, e] of other) {
          const go = button('brief-button brief-other', e.count ? `${e.name}: ${e.count}` : `back to ${e.name}`, () => load(root));
          go.title = `Show the brief for ${e.name}`;
          where.append(go);
        }
      }
      frame(since, where,
        waitingSection(questions, b.failed),
        section('failed', 'Failed or stopped early', b.failed.length, b.failed.map((r) => tileRow(r, ['error', /error/i.test(r.note) ? 'failed' : 'stopped'], ...said(r))), 'Nothing seen failing or stopping early.'),
        section('done', 'Done', b.done.length, b.done.map((r) => tileRow(r, ['done', 'done'], ...said(r))), 'Nothing reported done.'),
        filesSection(b.files),
        section('unknown', 'Cannot tell', 0, b.unknown.map((u) => h('p', 'brief-gap', u.text)), 'No gaps to report.'),
        keyed('p', 'brief-keys', kbd('Tab'), ' moves · ', kbd('Return'), ' opens the highlighted row · ', kbd('Esc'), ' closes'));
      body.scrollTop = 0;
      const first = body.querySelector('button.brief-row, button.brief-file');
      // (Return then opens the first row; the list stays scrolled to its top)
      if (first) { first.focus({ preventScroll: true }); select(first); } // (focus events wait for the window to be in front)
    }

    // Before the window's own Esc (which closes the whole brief): in a file preview Esc goes back to the lists.
    // Tab stays inside the brief.
    window.addEventListener('keydown', (e) => {
      if (!brief.isOpen || api.coreDialogOpen()) return;
      if (e.key === 'Escape' && preview) { e.preventDefault(); e.stopPropagation(); preview.back.click(); return; }
      if (e.key !== 'Tab') return;
      const all = [...body.querySelectorAll('button, [tabindex="0"]')];
      if (!all.length) return;
      const at = all.indexOf(document.activeElement);
      const next = e.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : (at + 1) % all.length;
      e.preventDefault();
      e.stopPropagation();
      all[next].focus();
      select(all[next]);
    }, true);

    // ----- at load -----
    call('hello').then(take);
    setTimeout(sweep, 1500);
    setInterval(sweep, 5000);
  });
})();
