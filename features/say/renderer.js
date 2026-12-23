// SPDX-License-Identifier: Apache-2.0
(function () {
  'use strict';
  window.features.register('say', (api) => {
    const h = api.h, storage = api.store();
    let saved = {}, lead = null, rows = [], selected = 0, pace = 3, state = 'idle', timer = null, stateTimer = null, readyAt = 0, savedFocusPane = 0;
    const panel = api.registerOverlay({ id: 'say-box', label: 'Team plan', onOpen: draw });
    const list = h('section', 'say-list'); list.dataset.say = 'list'; list.tabIndex = -1;
    const pill = api.addPill({ text: 'plan ready', hidden: true, onClick: () => toggle() });
    const cmd = () => toggle();
    api.registerCommand({ id: 'open', label: 'Say what you want done', shortcut: 'meta+shift+enter', run: cmd });
    api.registerCommand({ id: 'choose-lead', label: 'Choose the team lead', shortcut: 'meta+shift+l', run: chooseLead });
    api.registerCommand({ id: 'show', label: 'Show team plan', run: () => { if (saved.jobs) showList(true); else panel.open(); } });
    api.registerCommand({ id: 'clear', label: 'Clear team plan', run: clear });
    storage.get().then((d) => { saved = d || {}; if (saved.jobs) { rows = saved.jobs.map(j=>restoreJob(j,saved.started)); pace=saved.pace||3; lead=api.getPanes().find(p=>p.id===saved.lead)||null; state = saved.started ? 'active' : 'ready'; pill.set({ hidden: false }); if(saved.started&&!lead) rows.forEach(j=>{if(j.on&&j.state==='uncertain')j.note='The lead tile is closed. Nothing new will start.';}); persist(); if (saved.started&&lead) startStatusPolling(); } }).catch(() => {});
    api.onPaneState((p) => { updateJobs(); api.invoke('paneState',p).catch(()=>{}); });
    function syncPanes() { api.invoke('panes', { panes: api.getPanes() }).catch(() => {}); }
    syncPanes(); api.onPaneState(syncPanes);
    function findLead() {
      const panes = api.getPanes(), focused = typeof cur !== 'undefined' && cur && cur.focused;
      const fp = panes.find((p) => p.id === (focused && focused.id));
      const driven = fp && panes.find((p) => p.id === fp.driver);
      if (driven && isClaude(driven)) return driven;
      if (isClaude(fp)) return fp;
      const choices=panes.filter(isClaude); return choices.length===1?choices[0]:null;
    }
    function isClaude(p) { return p && (p.agent === 'claude' || /(?:^|\/)claude(?:\.exe)?(?:\s|$)/i.test(p.cmd || '')); }
    function toggle() { if (panel.isOpen) panel.close(); else if (saved.jobs) { savedFocusPane=currentPaneId(); showList(true, !saved.started); } else { savedFocusPane=currentPaneId(); lead = findLead(); panel.open(); draw(); } }
    function currentPaneId() { const p=typeof cur!=='undefined'&&cur&&cur.focused; return p&&p.id || 0; }
    function draw() {
      panel.body.replaceChildren(); panel.body.className = 'ft-body say-card';
      const title = h('h2', '', 'What do you want done?'); panel.body.append(title);
      if (!lead) {
        const choices=api.getPanes().filter(isClaude);
        if (choices.length>1) { message('Choose the lead pane.'); for(const p of choices) { const b=h('button','','#'+p.id+' '+p.name); b.onclick=()=>{lead=p;draw();}; panel.body.append(b); } return; }
        message('Start Claude in a pane, then try again.'); return;
      }
      const head = h('div', 'say-lead', `To #${lead.id} ${lead.name} (your lead)`); head.dataset.say = 'lead'; panel.body.append(head);
      const input = h('textarea', 'say-sentence'); input.dataset.say = 'sentence'; input.maxLength = 2000; input.placeholder = 'e.g. get the churn demo tested and written up for Thursday'; input.value = saved.sentence || ''; panel.body.append(input);
      input.addEventListener('input', () => { saved.sentence = input.value; persist(); });
      message(state === 'waiting' ? 'The lead is making the plan…' : 'Runcom starts nothing until you press Start. The lead is asked to wait.');
      const msg = panel.body.querySelector('[data-say="message"]');
      const make = h('button', 'say-primary', 'Make the plan'); make.onclick = async () => {
        if (state === 'waiting'||state==='requesting') return;
        lead = api.getPanes().find((p) => p.id === lead.id);
        if (!lead) return showMessage('The lead pane is closed. Nothing new will start.');
        if ((await api.questions()).some((q) => q.pane === lead.id)) { showMessage(`#${lead.id} needs you. Answer it first.`); const go=h('button','','Go to the lead');go.onclick=()=>api.goToPane(lead.id);panel.body.append(go);return; }
        state='requesting';make.disabled=true;
        try {
          const sentence = input.value.slice(0, 2000); saved = { ...saved, sentence, lead: lead.id, leadName:lead.name, projectRoot: lead.projectRoot }; await persist();
          await api.invoke('lead', { id: lead.id, projectRoot: lead.projectRoot });
          const request = await api.invoke('plan:begin', { id: lead.id, projectRoot: lead.projectRoot }); saved.requestId=request.requestId; saved.planId=null; await persist();
          const example=JSON.stringify({sentence,jobs:[{n:1,role:'Tester',agent:'codex',folder:'tests/',result:'Test results',after:[]}]});
          const text = `Plan request from Runcom. Request ${request.requestId}. Do not start anything yet. Wanted: ${sentence}. Reply with one JSON object using sentence and jobs. Each job needs a unique positive n, role, agent (claude or codex), relative folder, result, and after job numbers. Run this command with the full JSON: runcom plan set --pane ${lead.id} --request ${request.requestId} <<'EOF'\n${example}\nEOF`;
          state = 'waiting'; showMessage(lead.state === 'working' ? `#${lead.id} is busy. It will read this next.` : 'The lead is making the plan…');
          const r = await api.sendText(lead.id, text, { enter: true }); if (r && r.result && !['working','typed'].includes(r.result)) { state='idle'; showMessage(`Not sure #${lead.id} got it. Check the lead pane before sending again.`); } else poll();
        } catch (e) { state='idle'; showMessage(`Not sent: ${e.message}.`); }
        finally { make.disabled=false; }
      };
      panel.body.append(make);
      input.focus();
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); make.click(); } });
    }
    function message(text) { const m = h('p', 'say-message', text); m.dataset.say = 'message'; panel.body.append(m); }
    function chooseLead() { if(!panel.isOpen)return; lead=null; draw(); }
    function showMessage(text) { let m = panel.body.querySelector('[data-say="message"]'); if (!m) { message(text); return; } m.textContent = text; }
    async function poll() {
      clearInterval(timer); const begin = Date.now(), wanted = saved.requestId;
      // Stops as soon as the plan is in (or something else was asked): a later look must not overwrite his choices.
      const check = async () => { const mine = () => (state === 'waiting' || state === 'ready') && saved.requestId === wanted; if (!mine()) { clearInterval(timer); return; } try { const p = await readPlan(); if (!mine()) return; if (p) { if (state === 'waiting') accept(p); else if (canonical(p) !== saved.snapshot) replaced(p); return; } } catch (e) { if (state === 'waiting' && mine()) showMessage(`I could not read the lead's plan: ${e.message}. The lead has been told why.`); }
        if (Date.now() - begin >= (window.SAY_WAIT_MS || 90000)) { clearInterval(timer); showTimeout(); } };
      timer = setInterval(check, 2000); await check();
    }
    function showTimeout() {
      showMessage('No plan yet.');
      const keep=h('button','','Keep waiting'), go=h('button','','Go to the lead'); keep.onclick=()=>poll(); go.onclick=()=>{panel.close(); if(lead)api.goToPane(lead.id);};
      panel.body.append(keep,go);
    }
    async function readPlan() {
      if (!lead || !api.getPanes().some((p) => p.id === lead.id)) return null;
      const r = await api.invoke('plan:read', {});
      if (r.error) throw new Error(r.error);
      return r.plan;
    }
    // A new plan he did not ask for: the keyboard stays in the field he was typing in.
    function replaced(plan) {
      const had = document.activeElement, inList = list.contains(had);
      accept(plan);
      if (inList && had.isConnected) had.focus();
    }
    function accept(plan) {
      if (saved.requestId && plan.requestId !== saved.requestId) { showMessage('That plan belongs to an earlier request. Waiting for the current plan.'); return; }
      let checked;
      try { checked = validatePlan(plan); } catch (e) { showMessage(`Could not read the plan: ${e.message}`); return; }
      if (saved.started) { showMessage('New plan ignored. Clear this one first.'); return; }
      // Any later plan, asked for or not, keeps what he left out and his pace, and says so.
      const key = j => JSON.stringify([j.role, j.folder]), before = rows, out = new Set(before.filter(j => !j.on).map(key));
      rows = checked.jobs; if (!before.length) pace = plan.pace || 3;
      for (const j of rows) if (out.has(key(j))) j.on = false;
      const left = rows.filter(j => !j.on).map(j => j.role);
      const notice = before.length ? `The lead sent a new plan. Review it before starting.${left.length ? ` Still left out: ${left.join(', ')} (space puts it back).` : ''} Still ${pace} at once.` : '';
      saved = { ...saved, notice, pace, jobs: rows, planId: plan.id || '', planTitle:plan.title||'', lead: lead.id, started: false, changeUncertain:false, snapshot: canonical(plan) }; state = 'ready'; readyAt = Date.now() + 500; selected = 0; persist(); if (panel.isOpen) showList(false, true); else if (list.isConnected) renderList(); // closed: he is elsewhere; the pill says it is ready
    }
    function validatePlan(plan) {
      if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('plan must be one JSON object');
      const jobs = plan.jobs;
      if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > 40) throw new Error('jobs must contain 1 to 40 rows');
      const shared=jobs.some(j=>j&&typeof j==='object'&&Object.hasOwn(j,'id'));
      const top=['sentence','jobs','id','lead','projectRoot','requestId','pace','v','title','goal'];
      if(Object.keys(plan).some(k=>!top.includes(k)))throw new Error('plan contains an unsupported field');
      if(shared&&(plan.v!==1||typeof plan.title!=='string'||!plan.title.trim()))throw new Error('shared plans need version 1 and a title');
      const sentence=plan.sentence||plan.goal||saved.sentence;
      if(typeof sentence!=='string'||!sentence.trim()||sentence.length>2000)throw new Error('sentence must be 1 to 2000 characters');
      if(plan.pace!==undefined&&![1,3,6].includes(plan.pace))throw new Error('pace must be 1, 3, or 6');
      const ids=new Map();
      for (const j of jobs) {
        if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('each job must be an object');
        const key=shared?j.id:j.n, role=shared?j.name:j.role;
        if(shared?typeof key!=='string'||!key.trim():!Number.isInteger(key)||key<1)throw new Error('job ids must be unique positive values');
        if(ids.has(key))throw new Error('job numbers must be unique');const sharedN=shared&&/^j(\d+)$/.test(key)?Number(/^j(\d+)$/.exec(key)[1]):ids.size+1;ids.set(key,shared?sharedN:j.n);
        const allowed=shared?['id','name','brief','agent','folder','result','after','status','pane','line']:['n','role','agent','folder','result','brief','after','on','pane','state','note','line'];
        if(Object.keys(j).some(k=>!allowed.includes(k)))throw new Error('job contains an unsupported field');
        if (!['claude','codex'].includes(j.agent)) throw new Error(`job ${key}: agent must be claude or codex`);
        for (const [k,val,limit] of [['role',role,300],['folder',j.folder,300],['result',j.result,300],['brief',j.brief||j.result,2000]]) if (typeof val !== 'string' || !val.trim() || val.length > limit || /[\r\n\u0000-\u001f]/.test(val)) throw new Error(`job ${key}: ${k} must be a non-empty single line within its limit`);
        if (j.folder.startsWith('/') || j.folder.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(j.folder) || j.folder.split(/[\\/]/).includes('..')) throw new Error(`job ${key}: folder must stay inside the project`);
        if (!Array.isArray(j.after)) throw new Error(`job ${key}: after must be a list`);
        if(shared&&((j.pane!=null&&(!Number.isInteger(j.pane)||j.pane<1))||(typeof j.line!=='string'||j.line.length>300||/[\r\n\u0000-\u001f]/.test(j.line))||(j.status&&!['queued','running','waiting','done','failed'].includes(j.status))))throw new Error(`job ${key}: invalid live status`);
      }
      const nums=jobs.map((j,i)=>shared?(ids.get(j.id)):j.n), afters=jobs.map(j=>j.after.map(n=>ids.get(n)));
      afters.forEach((a,i)=>{if(a.some(n=>n===undefined)||new Set(a).size!==a.length||a.includes(nums[i]))throw new Error(`step ${nums[i]}: after must name distinct existing steps`);});
      const byN=new Map(nums.map((n,i)=>[n,afters[i]])),visiting=new Set(),visited=new Set();function visit(n){if(visiting.has(n))throw new Error('after links contain a loop');if(visited.has(n))return;visiting.add(n);byN.get(n).forEach(visit);visiting.delete(n);visited.add(n);}nums.forEach(visit);
      return { jobs: jobs.map((j,i)=>({ n:nums[i], role:shared?j.name:j.role, agent:j.agent, folder:j.folder, result:j.result, brief:j.brief||j.result, after:afters[i], on:true,
        state:shared?(j.status==='waiting'?'needs':j.status||'queued'):'queued', pane:shared?j.pane:null, note:shared?j.line||'':'' })) };
    }
    function showList(focus, inBox=false) {
      renderList();
      if (inBox) { list.classList.add('say-in-box'); panel.open(); panel.body.className='ft-body say-card'; panel.body.replaceChildren(list); }
      else { if (panel.isOpen) panel.close(); list.classList.remove('say-in-box'); if (!list.isConnected) document.body.append(list); }
      document.body.classList.toggle('say-docked', !inBox);
      if (focus || inBox) { if (!list.contains(document.activeElement)) list.focus(); const cue=list.querySelector('.say-focus-cue'); if(cue)cue.textContent='Keys go to this list · Esc goes back'; }
    }
    function renderList() {
      // What he has open in the list (the change line, a confirm) survives a redraw, with the keyboard where it was.
      const open = [...list.querySelectorAll('.say-change-wrap,.say-confirm,.say-retry-wrap')], had = document.activeElement;
      drawList();
      for (const el of open) list.append(el);
      if (had && open.some(el => el.contains(had))) had.focus();
    }
    function drawList() {
      list.replaceChildren(); const title = h('h2', '', saved.planTitle&&saved.planTitle!=='Team plan'?`Team plan · ${saved.planTitle}`:'Team plan'); list.append(title); list.append(h('p','say-focus-cue',document.activeElement===list?'Keys go to this list · Esc goes back':'⌘⇧↵ to use the list'));
      list.append(h('p','say-list-sentence',`To #${saved.lead}${saved.leadName?' '+saved.leadName:''} (your lead)`));
      if (saved.notice && !saved.started) list.append(h('p','say-message',saved.notice));
      list.append(h('p', 'say-list-sentence', saved.sentence || '')); const groups = { now: [], waits: [], out: [] };
      list.append(h('p','say-approval','The lead will open panes and send these briefs; nothing outside this list is approved.'));
      for (const j of rows) { const waits=j.after.some(n=>{const d=rows.find(x=>x.n===n);return !d||d.state!=='done';}); groups[j.on ? (waits ? 'waits' : 'now') : 'out'].push(j); }
      for (const [key, label] of [['now','Can start now'],['waits','Waits for another'],['out','Left out']]) { const group = groups[key]; if (!group.length) continue; list.append(h('h3','',`${label} · ${group.length}`)); for (const j of group) { const waitsOut=j.after.map(n=>rows.find(x=>x.n===n)).find(x=>x && !x.on); const statusText=j.note || statusWord(j.state); const row = h('button', `say-row${j.n === rows[selected]?.n ? ' picked' : ''}`, `${j.on ? '☑' : '☐'}  ${j.role} · ${j.agent === 'claude' ? 'Claude' : 'Codex'} · ${j.folder} · ${j.result}${j.brief&&j.brief!==j.result?' · brief: '+j.brief:''}${j.after.length ? ' · after ' + depNames(j) : ''}${waitsOut ? ` · ${waitsOut.role} is left out` : ''}`); row.dataset.say='row'; row.dataset.n=j.n; row.dataset.group=key; row.dataset.status=statusText; row.append(h('span','say-sep',' · ')); const status=h('span','say-job-status',statusText); status.dataset.kind=j.state; status.dataset.say='job'; status.dataset.n=j.n; status.dataset.status=statusText; row.append(status); row.onclick=()=>{selected=rows.indexOf(j); if(j.pane&&saved.started){api.goToPane(j.pane);return;} if(saved.started||state==='starting')return; j.on=!j.on; persist(); renderList();}; list.append(row); } }
      const footer = h('footer','say-footer'); const msg = h('span','',saved.started?'Started. Only jobs in this plan are shown.':state==='waiting'?'The lead is changing the plan…':'Runcom starts nothing until you press Start. The lead is asked to wait.'); footer.append(msg);
      for (const n of saved.started?[]:[1,3,6]) { const b = h('button','say-pace',String(n)); b.dataset.say='pace'; b.setAttribute('aria-pressed', String(pace===n)); b.disabled=state==='starting'||!!saved.started; b.onclick=()=>{setPace(n);}; footer.append(b); }
      const start = h('button','say-primary',`Start ${Math.min(pace, rows.filter(j=>j.on).length)}`); start.dataset.say='start'; const bad = rows.some(j=>j.on && j.after.some(n=>!rows.find(x=>x.n===n)?.on)); start.disabled = !!saved.started || !!saved.changeUncertain || state==='waiting' || !rows.some(j=>j.on) || bad; if (bad) msg.textContent='Fix 1 step first'; start.onclick=()=>sendStart(false); if(!saved.started) footer.append(start); list.append(footer);
      const clearButton=h('button','say-button','Clear plan'); clearButton.disabled=state==='starting';clearButton.onclick=confirmClear; footer.insertBefore(clearButton,saved.started?null:start);
      if(!saved.started){const change=h('button','say-button','What should change?');change.onclick=openChange;footer.insertBefore(change,clearButton);}
      if(!saved.started) footer.append(h('span','say-hints','↑↓ pick · space leave out · Tab change · ↵ start · Esc close'));
      list.onkeydown = (e) => {
        const nested=e.target.closest('.say-change-wrap,.say-confirm,.say-retry-wrap');
        if(nested&&e.key==='Tab'){const items=[...nested.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled)')];if(!items.length){e.preventDefault();return;}const at=items.indexOf(document.activeElement),next=e.shiftKey?(at<=0?items.length-1:at-1):(at<0||at===items.length-1?0:at+1);e.preventDefault();items[next].focus();return;}
        if(e.metaKey||e.ctrlKey||e.altKey) return;
        // The list's one-letter keys are not for a field or a confirm, and Return or space on a button presses that button.
        if(e.key!=='Tab'&&e.key!=='Escape'&&(nested||e.target.matches('textarea,input')||(['Enter',' '].includes(e.key)&&e.target.matches('button:not(.say-row)')))) return;
        if(e.key==='Tab'&&!e.shiftKey&&!saved.started&&!nested){e.preventDefault();openChange();return;}
        if(e.key==='Tab') { const items=[...list.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')]; if(!items.length){e.preventDefault();list.focus();return;} const at=items.indexOf(document.activeElement), next=e.shiftKey?(at<=0?items.length-1:at-1):(at<0||at===items.length-1?0:at+1); e.preventDefault(); items[next].focus(); return; }
        if(e.key==='Escape') { const change=list.querySelector('[data-say="change"]');if(change){e.preventDefault();e.stopPropagation();change.closest('.say-change-wrap').remove();list.focus();return;}e.preventDefault();e.stopPropagation();const modal=e.target.closest('.say-confirm,.say-retry-wrap');if(modal){modal.remove();list.focus();return;}if(panel.isOpen)panel.close();else{list.blur();if(savedFocusPane)api.goToPane(savedFocusPane);}return; }
        if (e.key==='ArrowDown'||e.key==='ArrowUp') { e.preventDefault(); selected=(selected+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length; renderList(); list.focus(); }
        else if (e.key===' ' && rows[selected] && !saved.started && state!=='starting') { e.preventDefault(); rows[selected].on=!rows[selected].on; persist(); renderList(); list.focus(); }
        else if (/^[136]$/.test(e.key) && !saved.started && state!=='starting') { setPace(Number(e.key)); }
        else if(e.key==='Enter') { const j=rows[selected]; if(saved.started&&j&&j.pane){e.preventDefault();api.goToPane(j.pane);}else if(!saved.started&&state!=='starting'&&!start.disabled){e.preventDefault();sendStart(true);} }
        else if (e.key.toLowerCase()==='c') { e.preventDefault(); confirmClear(); }
        else if(e.key.toLowerCase()==='r') { e.preventDefault(); const j=rows[selected]; if(j&&j.state==='failed') retry(j); }
      };
    }
    function setPace(n) { pace=n; saved.pace=n; persist(); renderList(); list.focus(); }
    function depNames(j) { return j.after.map(n=>rows.find(x=>x.n===n)?.role || n).join(', '); }
    function openChange() {
      if(saved.started||list.querySelector('[data-say="change"]'))return;
      const wrap=h('div','say-change-wrap'), input=h('textarea','say-sentence');input.dataset.say='change';input.rows=2;input.placeholder='What should the lead change?';
      const send=h('button','say-button','Send change'),cancel=h('button','say-button','Cancel');
      const close=()=>{wrap.remove();list.focus();};
      cancel.dataset.say='cancel';
      const submit=async()=>{const change=input.value.trim();if(!change)return;const leadPane=api.getPanes().find(p=>p.id===saved.lead);if(!leadPane){input.after(h('p','say-message','The lead pane is closed. Nothing new will start.'));return;}if((await api.questions()).some(q=>q.pane===leadPane.id)){input.after(h('p','say-message',`#${leadPane.id} needs you. Answer it first.`));return;}
        send.disabled=true;let began=false;try{const request=await api.invoke('plan:begin',{id:leadPane.id,projectRoot:leadPane.projectRoot});began=true;saved.requestId=request.requestId;saved.planId=null;await persist();const text=`Change the plan: ${change}. Send the whole plan again with runcom plan set --pane ${leadPane.id} --request ${request.requestId}.`;const result=await api.sendText(leadPane.id,text,{enter:true});if(result&&result.result&&!['working','typed'].includes(result.result)){saved.changeUncertain=true;state='uncertain';await persist();close();const note=h('p','say-message',`Not sure #${leadPane.id} got the change. Go to the lead pane before doing anything else.`),go=h('button','','Go to the lead pane');go.onclick=()=>api.goToPane(leadPane.id);list.append(note,go);return;}state='waiting';close();poll();}catch(err){if(began){saved.changeUncertain=true;state='uncertain';await persist();close();const note=h('p','say-message',`Not sure #${leadPane.id} got the change. Go to the lead pane before doing anything else.`),go=h('button','','Go to the lead pane');go.onclick=()=>api.goToPane(leadPane.id);list.append(note,go);}else{send.disabled=false;input.after(h('p','say-message',`Not sent: ${err.message}.`));}}};
      input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();submit();}});send.onclick=submit;cancel.onclick=close;wrap.append(input,send,cancel);list.append(wrap);input.focus();
    }
    function statusWord(s) { return ({queued:'Not started yet',starting:'Not started yet',running:'Working',needs:'Needs you',done:'Done',failed:'Failed',uncertain:'Not sure. Runcom restarted.'})[s] || 'Not started yet'; }
    function canonical(value) { if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`; if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`; return JSON.stringify(value); }
    async function sendStart(fromKey=false) {
      if (fromKey && Date.now() < readyAt) return;
      if (state === 'starting') return;
      state='starting';
      const approvedPace=pace;
      const snapshot = rows.filter(j=>j.on).map(j=>({n:j.n,role:j.role,agent:j.agent,folder:j.folder,brief:j.brief,result:j.result,after:j.after}));
      const startControl=list.querySelector('[data-say="start"]');if(startControl)startControl.disabled=true;
      const target = api.getPanes().find(p=>p.id===saved.lead); if (!target) { state='ready'; renderList(); list.prepend(h('p','say-message','The lead pane is closed. Nothing new will start.')); return; }
      if ((await api.questions()).some(q=>q.pane===target.id)) { state='ready'; renderList(); list.prepend(h('p','say-message',`#${target.id} needs you. Answer it first.`)); return; }
      const latest = await readPlan().catch(() => null);
      if (!latest || canonical(latest) !== saved.snapshot) { if (latest) accept(latest); else {state='ready';renderList();} list.prepend(h('p','say-message','The lead sent a new plan. Review it before starting.')); return; }
      const text = `Start this plan ${saved.planId || '(current plan)'} for "${saved.sentence}". at most ${approvedPace} helpers at once, respecting "after": ${JSON.stringify(snapshot)}. For each: open a pane, start and brief it, then run runcom plan job <n> --plan ${saved.planId} --request ${saved.requestId} --pane <id>. When it finishes, run runcom plan job <n> --plan ${saved.planId} --request ${saved.requestId} --done "<one line>", or --failed "<why>". If opening or starting a helper fails, run runcom plan job <n> --plan ${saved.planId} --request ${saved.requestId} --start-failed "<why>". The lead will open panes and send these briefs; nothing outside this list is approved. Stop and report needs you if a helper asks a question. Do not skip permissions, trust folders, answer prompts, or act outside this plan.`;
      try {
        await api.invoke('plan:approve',{id:target.id,requestId:saved.requestId,planId:saved.planId,snapshot:saved.snapshot});
        saved.started=true; saved.sendState='sending'; saved.jobs=rows; rows.filter(j=>j.on).forEach(j=>{if(j.state==='queued')j.state='starting';}); await persist();
        const r=await api.sendText(target.id,text,{enter:true});
        if (r && r.result && !['working','typed'].includes(r.result)) { state='uncertain'; saved.sendState='uncertain'; rows.filter(j=>j.on).forEach(j=>{j.state='uncertain';j.note='Not sure. Check the lead pane.';}); saved.jobs=rows; await persist(); panel.close(); showList(false); const p=h('p','say-message',`Not sure #${target.id} got it. Go to the lead pane before deciding what to do.`); list.prepend(p); const go=h('button','','Go to the lead pane');go.onclick=()=>api.goToPane(target.id);list.insertBefore(go,list.children[2]||null);return; }
        saved.sendState='sent'; state='active'; await persist(); startStatusPolling(); panel.close(); showList(false);
      } catch(e) { if(saved.sendState==='sending'){state='uncertain';saved.sendState='uncertain';rows.filter(j=>j.on).forEach(j=>{j.state='uncertain';j.note='Not sure. Check the lead pane.';});saved.jobs=rows;await persist();panel.close();showList(false);list.prepend(h('p','say-message',`Not sure the lead got it. Check the lead pane before doing anything else: ${e.message}`));}else{await api.invoke('plan:unapprove',{}).catch(()=>{});state='ready';list.prepend(h('p','say-message',`Not sent: ${e.message}.`));renderList();} }
    }
    function updateJobs() { if (!rows.length) return; let changed=false; for (const j of rows) if (j.pane) { const p=api.getPanes().find(x=>x.id===j.pane); if (!p) { if (['starting','running','needs'].includes(j.state)) { j.state='failed'; j.note='Pane closed before it finished.';changed=true; } } else if (p.state==='needs' && j.state!=='needs') { j.state='needs'; j.note='Needs you';changed=true; } else if (p.state!=='needs'&&j.state==='needs') { j.state=p.state==='done'?'done':'running';j.note='';changed=true; } else if (p.state==='done' && j.state==='running') { j.state='done'; j.note='Done. No result sent.';changed=true; } } if(changed){saved.jobs=rows;persist();} if (list.isConnected) renderList(); }
    async function persist() { await storage.patch(saved); const needs=rows.filter(j=>j.state==='needs').length, failed=rows.filter(j=>j.state==='failed').length; pill.set({hidden:!saved.jobs, text: needs?`team · ${needs} needs you`:failed?`team · ${failed} failed`:state==='ready'?'plan ready':`team ${rows.filter(j=>j.state==='done').length}/${rows.length} done`}); }
    async function retry(job) {
      if((job.retryCount||0)>=1)return;
      const target=api.getPanes().find(p=>p.id===saved.lead);if(!target){list.prepend(h('p','say-message','The lead pane is closed. Nothing new will start.'));return;}
      if((await api.questions()).some(q=>q.pane===target.id)){list.prepend(h('p','say-message',`#${target.id} needs you. Answer it first.`));return;}
      if(!String(job.note||'').startsWith('Start failed:'))return;
      const text=`Retry step ${job.n} (${job.role}) from plan ${saved.planId}; request ${saved.requestId}.`;
      const wrap=h('div','say-retry-wrap');wrap.dataset.say='retry-confirm';const note=h('p','say-message',`Send to #${target.id}: ${text}`), send=h('button','','Ask lead to retry'), cancel=h('button','','Cancel');
      send.onclick=async()=>{send.disabled=true;try{await api.invoke('plan:retry',{n:job.n,planId:saved.planId,requestId:saved.requestId});job.retryCount=1;job.state='starting';job.note='Not sure. Check the lead pane.';saved.jobs=rows;await persist();const r=await api.sendText(target.id,text,{enter:true});if(r&&r.result&&!['working','typed'].includes(r.result)){note.textContent=`Not sure #${target.id} got it. Check the lead pane.`;return;}job.note='';await persist();renderList();}catch(e){note.textContent=`Not sent: ${e.message}.`;send.disabled=false;}};
      cancel.onclick=()=>{wrap.remove();list.focus();}; wrap.append(note,send,cancel);list.append(wrap);send.focus();
    }
    function confirmClear() { const c=h('div','say-confirm'); c.dataset.say='confirm'; c.append(h('p','','Clear the plan? Panes keep running.')); const yes=h('button','say-button','Clear plan'), no=h('button','say-button','Keep'); yes.onclick=()=>clear(true); no.onclick=()=>c.remove(); c.append(yes,no); list.append(c); yes.focus(); }
    async function clear(force=false) { if (!force && saved.started && rows.some(j=>!['done','failed'].includes(j.state))) { confirmClear(); return; } clearInterval(timer); clearInterval(stateTimer); saved={sentence:''};rows=[];state='idle';if(panel.isOpen)panel.close();list.remove();document.body.classList.remove('say-docked');pill.set({hidden:true});await api.invoke('plan:clear',{}).catch(()=>{});await storage.set(saved); }
    function reconcileJob(local, remote, pane) {
      const job={...local};
      // The tile's own "done" can come before the lead's line: take the line when it arrives.
      if(job.state==='done'&&remote?.status==='done'&&remote.line){job.line=job.note=remote.line;return job;}
      if(job.state==='uncertain'||['done','failed'].includes(job.state))return job;
      job.pane=remote?.pane||job.pane;
      if(job.pane&&!pane&&(['starting','running','needs'].includes(job.state)||['running','waiting','needs'].includes(remote?.status))){job.state='failed';job.note='Pane closed before it finished.';return job;}
      if(pane?.state==='needs'){job.state='needs';job.note='Needs you';return job;}
      const status=remote?.status==='waiting'?'needs':remote?.status;
      if(['queued','starting','running','needs','done','failed'].includes(status)){
        if(!(status==='queued'&&job.state!=='queued')&&!(status==='starting'&&['running','needs'].includes(job.state))){job.state=status;job.line=remote.line||'';job.note=job.line;}
      }
      if(pane?.state==='done'&&job.state==='running'){job.state='done';job.note='Done. No result sent.';}
      return job;
    }
    function restoreJob(local, started) {
      const job={...local};
      if(started&&job.on&&!['done','failed'].includes(job.state)){job.state='uncertain';job.note='Not sure. Runcom restarted.';}
      return job;
    }
    function startStatusPolling() { clearInterval(stateTimer); stateTimer=setInterval(async()=>{ const p=await readPlan().catch(()=>null); if (!p || p.id!==saved.planId || !Array.isArray(p.jobs)) return; let changed=false; for (const j of rows) { const remote=p.jobs.find(x=>x.id===`j${j.n}`),paneId=remote?.pane||j.pane,live=api.getPanes().find(x=>x.id===paneId),next=reconcileJob(j,remote,live); if(next.state!==j.state||next.pane!==j.pane||next.line!==j.line||next.note!==j.note){Object.assign(j,next);changed=true;} } updateJobs(); if (changed) { saved.jobs=rows; await persist(); if(list.isConnected)renderList(); } if(rows.every(j=>!j.on||((j.state==='done'||j.state==='failed')&&['done','failed'].includes(p.jobs.find(x=>x.id===`j${j.n}`)?.status)))) clearInterval(stateTimer); },2000); }
    window.addEventListener('keydown', (e) => { const change=list.querySelector('[data-say="change"]');if(e.key==='Escape'&&change){e.preventDefault();e.stopImmediatePropagation();change.closest('.say-change-wrap').remove();list.focus();return;}const nested=list.querySelector('.say-confirm,.say-retry-wrap');if(e.key==='Escape'&&nested){e.preventDefault();e.stopImmediatePropagation();nested.remove();list.focus();return;}if (e.key==='Escape' && panel.isOpen && panel.el.contains(e.target)) { saved.sentence=panel.body.querySelector('[data-say="sentence"]')?.value || saved.sentence; persist(); } }, true);
  });
})();
