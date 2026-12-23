// SPDX-License-Identifier: Apache-2.0
// Module "bar": Find a pane or send a message. API: features/api.js.
(function () {
  'use strict';

  const word = (p) => p.name || String(p.cwd || '').split('/').filter(Boolean).pop() || '';
  const label = (p) => `#${p.id}${word(p) ? ` ${word(p)}` : ''}`;
  const paneNumber = (p) => Number(String(p.id).match(/\d+/)?.[0]) || 0;
  const parts = (s) => String(s).toLowerCase().split(/[-_\s]+/).filter(Boolean);
  const middle = (s, max) => { s = String(s); return s.length <= max ? s : `${s.slice(0, 40)}…${s.slice(-20)}`; };
  function rank(p, q) {
    const n = String(paneNumber(p));
    const name = word(p).toLowerCase();
    if (q === `#${n}` || q === n) return 0;
    if (name === q) return 1;
    if (name.startsWith(q)) return 2;
    if (parts(name).some((x) => x.startsWith(q))) return 3;
    let at = 0;
    for (const c of name) if (c === q[at]) at++;
    return at === q.length ? 4 : Infinity;
  }
  function match(panes, query, currentProject) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return panes.map((p) => ({ p, r: rank(p, q) }))
      .filter((x) => x.r < Infinity || [x.p.project, x.p.tab, x.p.cwd, x.p.title, x.p.text].some((s) => String(s || '').toLowerCase().includes(q)))
      .sort((a, b) => a.r - b.r || Number(b.p.project === currentProject) - Number(a.p.project === currentProject) || paneNumber(a.p) - paneNumber(b.p))
      .map((x) => x.p);
  }
  function sureTarget(panes, p, query) {
    const own = rank(p, query.toLowerCase());
    if (own > 3) return false;
    return panes.filter((x) => rank(x, query.toLowerCase()) === own).length === 1;
  }
  function confirmationKey(p, message, query) {
    return JSON.stringify([p.jid, p.run, p.id, p.name, p.cmd, p.state, p.projectRoot, p.tab, message, query]);
  }
  function sameDisplayedPane(a, b) {
    return !!a && !!b && a.id === b.id && a.jid === b.jid && a.run === b.run && a.name === b.name && a.cmd === b.cmd && a.state === b.state && a.project === b.project && a.projectRoot === b.projectRoot && a.tab === b.tab && a.cwd === b.cwd && a.title === b.title && a.text === b.text;
  }
  // The same tile running the same program under the same name; its output and state may have moved on.
  function sameRecipient(a, b) { return !!a && !!b && a.id === b.id && a.jid === b.jid && a.run === b.run && a.name === b.name && a.cmd === b.cmd; }
  function sameRows(a, b) { return a.length === b.length && a.every((p, i) => sameDisplayedPane(p, b[i])); }
  function targetChange(shown, current, target, live = current) {
    if (sameRows(shown, current)) return 'same';
    return target && !live.some((p) => p.id === target.id) ? 'closed' : 'changed';
  }
  function cycleIndex(index, length, delta, emptyIndex = -1) { return length ? ((index >= 0 ? index : emptyIndex) + delta + length) % length : -1; }
  function sendOptions(p) { return { expect: p.cmd, jid: p.jid, run: p.run }; }
  function refusalReason(p, questions, screen) {
    if (p.state === 'needs' || (questions || []).some((q) => Number(q.pane) === Number(p.id))) return 'question';
    if (/\b(?:permission|trust|allow|approve|confirm|yes or no|press enter to continue)\b|\?\s*(?:\n|$)/i.test(String(screen || ''))) return 'question';
    return '';
  }
  function supported(p) {
    const executable = String(p.cmd || '').trim().split(/\s+/)[0].split(/[\\/]/).pop().toLowerCase();
    return /^(claude(?:\.exe)?|codex|opencode|gemini)$/.test(executable);
  }
  function oneLine(s) { return String(s).replace(/[\r\n]+/g, ' ').trim(); }

  window.features.register('bar', (api) => {
    const h = api.h;
    const bar = api.registerOverlay({ id: 'bar', label: 'Find or send', kind: 'bar', onOpen: draw, onClose: () => { session++; clearTarget(); } });
    const bottom = api.slot('bottom');
    let input, list, foot, hint, chosen = -1, confirmed = '', lastRows = [], busy = false, session = 0, targetEl = null, timer, staleTarget = false, closedTarget = null, blockedTarget = null;
    api.registerCommand({ id: 'open', label: 'Say anything: send, jump, see what’s waiting', section: 'Agents', shortcut: 'meta+shift+k', run: () => bar.toggle() });
    const root = h('div', 'k09-box');
    input = h('input', 'k09-input'); input.placeholder = 'Find a tile, or @name message'; input.setAttribute('aria-label', 'Find a tile or send a message');
    list = h('div', 'k09-list'); list.setAttribute('role', 'listbox');
    foot = h('div', 'k09-foot'); hint = h('div', 'k09-hint', '↵ go · ⇥ next tile · esc close');
    root.append(input, list, foot, hint); bar.body.replaceChildren(root);
    function setFoot(s) { foot.textContent = s; }
    function rowsNow() { return api.getPanes(); }
    function waitingNow() { return rowsNow().filter((p) => p.state === 'needs' || p.state === 'error').sort((a,b) => Number(b.state === 'needs')-Number(a.state === 'needs') || a.since-b.since); }
    function elsewhere(p) {
      const here = api.currentTab?.();
      if (here) return !here.panes.includes(p.id); // tab names repeat; pane numbers do not
      const project = api.getProjects().find((x) => x.shown)?.name;
      const tab = document.querySelector('.tab.active .tab-name')?.textContent;
      return p.project !== project || (!!tab && p.tab !== tab);
    }
    function tabNote(p) {
      if (!elsewhere(p)) return '';
      const here = api.currentTab?.();
      return ` (in ${here && here.name === p.tab && here.project === p.project ? 'another ' : ''}${p.tab} tab)`;
    }
    function search() {
      const value = input.value;
      if (value !== search.lastValue) { staleTarget = false; closedTarget = null; search.lastValue = value; }
      const sendMode = value.startsWith('@');
      const query = sendMode ? value.slice(1).split(/\s/, 1)[0] : value;
      const panes = rowsNow();
      const rows = value ? match(panes, query, api.getProjects().find((x) => x.shown)?.name) : waitingNow().slice(0, 7);
      lastRows = rows;
      return { panes, rows, sendMode, query, message: sendMode ? oneLine(value.slice(1).slice(query.length)) : '' };
    }
    function draw({ preserve = true } = {}) {
      if (!input) return;
      const oldChosen = chosen >= 0 ? lastRows[chosen] : null;
      const oldFirst = lastRows[0];
      const oldConfirmed = confirmed;
      clearTarget(); chosen = -1; confirmed = '';
      const { panes, rows, sendMode, query, message } = search();
      if (preserve && sendMode && (oldChosen ? !rows.some((p) => sameRecipient(oldChosen, p)) : oldFirst && !sameDisplayedPane(oldFirst, rows[0]))) staleTarget = true;
      if (preserve && oldChosen) chosen = rows.findIndex((p) => sameRecipient(oldChosen, p));
      if (chosen < 0) chosen = -1;
      const first = rows[0];
      if (preserve && oldConfirmed && sameDisplayedPane(oldFirst, first) && oldConfirmed === confirmationKey(first, message, query)) confirmed = oldConfirmed;
      if (preserve && staleTarget && first && !confirmed) confirmed = confirmationKey(first, message, query);
      list.replaceChildren();
      hint.textContent = `↵ ${sendMode ? 'send' : 'go'} · ⇥ next tile · esc close`;
      if (closedTarget && sendMode) { setFoot(`${label(closedTarget)} has closed. Nothing was sent.`); return; }
      if (!input.value) {
        const waiting = waitingNow();
        if (!rowsNow().length) { list.append(h('p', '', 'No tiles are open.')); }
        else if (!waiting.length) { list.append(h('p', 'k09-empty', 'Nothing is waiting on you.'), h('p','k09-sub','Type a tile name to go there, or @name then your message.')); }
        else { list.append(h('h3', '', 'Waiting on you')); rows.forEach((p, n) => addRow(p, 'Go', -1, n === Math.max(chosen, 0))); if (waiting.length > 7) list.append(h('p', '', `And ${waiting.length-7} more. ⌘J goes through them one by one.`)); setFoot(`${waiting.length} waiting on you`); return; }
        setFoot(''); return;
      }
      if (!rows.length) { setFoot(`No tile called “${query}”.`); return; }
      // highlighted: the row Return acts on; none while a send still has to ask
      const mark = chosen >= 0 ? chosen : !sendMode || (sureTarget(panes, rows[0], query) && !staleTarget) ? 0 : -1;
      rows.slice(0,6).forEach((p, i) => addRow(p, '↵', i, i === mark));
      if (rows.length > 6) list.append(h('p','k09-more',`${rows.length-6} more. Keep typing.`));
      const sure = sureTarget(panes, rows[0], query);
      const p = rows[chosen >= 0 ? chosen : 0];
      clearTarget();
      if (sendMode && p && message) {
        const receiver = `${label(p)}${tabNote(p)}`;
        setFoot(staleTarget || confirmed === confirmationKey(p, message, query) ? `Not sure which one you mean. Press ↵ again to send to ${receiver}, or Tab to change.` : `To ${receiver} · “${middle(message, 60)}”`);
        if (chosen >= 0 || (sure && !staleTarget)) outline(p, 'receives ↵');
        if (!supported(p)) setFoot(`${label(p)} is not running an agent. ↵ types the text there without pressing Enter.`);
      } else if (sendMode) setFoot('Now type your message.');
      else { setFoot(`↵ go to ${label(p)}`); outline(p, 'go ↵'); }
    }
    function addRow(p, action, i = -1, on = false) {
      const row = h('button', `k09-row${on ? ' selected' : ''}`); row.type='button'; row.dataset.pane=String(p.id); row.setAttribute('role','option'); row.setAttribute('aria-selected', String(on));
      const state = p.state === 'needs' ? 'needs you' : p.state === 'error' ? 'failed' : p.state || '';
      row.append(h('span', `k09-dot ${p.state || ''}`, p.state==='error'?'✗':'●'), h('strong','',label(p)), h('span','k09-state',state), h('span','k09-message',p.text || p.title || ''), h('span','k09-action',action));
      row.onmousedown = (e) => e.preventDefault(); // the field keeps the keyboard: a redraw removes the clicked row
      row.onclick = () => { if (i >= 0) chosen = i; else { bar.close(); api.goToPane(p.id); } draw(); };
      list.append(row);
    }
    function outline(p, badge) { if (elsewhere(p)) return; const b=api.tileBar(p.id); if (!b) return; targetEl=b.parentElement; targetEl.classList.add('k09-target'); b.replaceChildren(h('span','k09-badge',badge)); }
    input.addEventListener('input', () => { chosen=-1; confirmed=''; staleTarget=false; closedTarget=null; blockedTarget=null; input.value = input.value.replace(/[\r\n]+/g,' '); draw({preserve:false}); });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || busy) return;
      if (e.key === 'Tab') { e.preventDefault(); const {rows}=search(); if(rows.length){const from=closedTarget?-1:0; closedTarget=null; chosen=cycleIndex(chosen,rows.length,e.shiftKey?-1:1,from); confirmed=''; staleTarget=false; blockedTarget=null; draw();} return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const {rows}=search(); if(rows.length){closedTarget=null; chosen=cycleIndex(chosen,rows.length,e.key==='ArrowDown'?1:-1,input.value.startsWith('@')?-1:0); confirmed=''; staleTarget=false; blockedTarget=null; draw();} return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (e.repeat) return; // a held key must not confirm what the first press asked
      // the receiver has closed: nothing goes anywhere until he edits the text or picks a tile
      if (closedTarget && input.value.startsWith('@')) { setFoot(`${label(closedTarget)} has closed. Nothing was sent.`); return; }
      if (blockedTarget && blockedTarget.value === input.value) {
        const target = blockedTarget;
        blockedTarget = null;
        const current = rowsNow().find((item) => item.id === target.id && item.jid === target.jid);
        if (current) { bar.close(); api.goToPane(current.id); }
        else setFoot(`${label(target)} has closed. Nothing was sent.`);
        return;
      }
      const shownRows=lastRows.slice();
      if (!input.value) {
        const shown = shownRows[chosen >= 0 ? chosen : 0];
        if (shown && rowsNow().some((x) => x.id === shown.id && x.jid === shown.jid)) { bar.close(); api.goToPane(shown.id); } else draw();
        return;
      }
      const {rows,sendMode,message,query}=search();
      const picked = chosen >= 0 ? shownRows[chosen] : null;
      const still = picked ? rows.findIndex((x) => sameRecipient(picked, x)) : -1;
      if (still >= 0) chosen = still;
      else if (sendMode) {
        const oldTarget = shownRows[chosen >= 0 ? chosen : 0];
        const change = targetChange(shownRows, rows, oldTarget, rowsNow());
        if (change === 'closed') {
          closedTarget = oldTarget; chosen = -1; confirmed = ''; setFoot(`${label(oldTarget)} has closed. Nothing was sent.`); return;
        }
        if (change === 'changed') { staleTarget = true; chosen = -1; confirmed = rows[0] ? confirmationKey(rows[0], message, query) : ''; draw({ preserve: true }); return; }
      }
      if (!rows.length) return;
      const p=rows[chosen>=0?chosen:0];
      if (!sendMode) { bar.close(); api.goToPane(p.id); return; }
      if (!message) { setFoot('Now type your message.'); return; }
      if (message.length>2000) { setFoot(`Too long to send from here (${message.length.toLocaleString('en-US')} of 2,000).`); return; }
      if (/^[!/]/.test(message)) { setFoot("A message can't start with ! or /. Start with a word."); return; }
      if (chosen < 0 && (!sureTarget(rowsNow(), p, query) || staleTarget) && confirmed !== confirmationKey(p, message, query)) { confirmed=confirmationKey(p, message, query); setFoot(`Not sure which one you mean. Press ↵ again to send to ${label(p)}${tabNote(p)}, or Tab to change.`); outline(p,'receives ↵'); return; }
      void send({ ...p, run: (shownRows.find((x) => x.id === p.id) || p).run }, message, e.metaKey);
    });
    async function send(p, message, go) {
      if (busy) return;
      const mine = session;
      busy = true; input.readOnly = true; setFoot(`Sending to ${label(p)}…`);
      try {
        const current=rowsNow().find(x=>x.id===p.id);
        if (!current || current.jid!==p.jid) { dropClosed(p); return; }
        if (current.state==='needs') { blockedTarget={id:current.id,jid:current.jid,name:current.name,cwd:current.cwd,value:input.value}; hint.textContent='↵ go · esc close'; setFoot(`${label(current)} is asking a question. Your text would answer it, so nothing is sent. ↵ opens the tile.`); return; }
        const msg=oneLine(message);
        if (!supported(current)) {
          const result=await api.sendText(current.id,msg,{enter:false,shell:true,jid:p.jid,run:p.run});
          if(result.result==='typed'){ bar.close(); api.goToPane(current.id); showBottom(`Typed in #${current.id}. Not run.`); }
          else setFoot('Could not send. Nothing was typed. ↵ opens the tile.');
          return;
        }
        // Question detection is shared with Runcom's agent prompt reader. Refuse
        // even unreadable prompts: the message could otherwise answer them.
        let prompt;
        try {
          const [questions, screen] = await Promise.all([api.questions(), api.screen(current.id,30)]);
          prompt = refusalReason(current, questions, screen);
        } catch (err) {
          console.error(err);
          setFoot('Could not check the tile. Open it to review and answer.');
          return;
        }
        if (prompt) { blockedTarget={id:current.id,jid:current.jid,name:current.name,cwd:current.cwd,value:input.value}; hint.textContent='↵ go · esc close'; setFoot(`${label(current)} is asking a question. Your text would answer it, so nothing is sent. ↵ opens the tile.`); return; }
        if (mine !== session) return; // closed while checking: nothing is sent, and a reopened bar is left alone
        const latest=rowsNow().find(x=>x.id===p.id);
        if(!latest){dropClosed(current);return;}
        if(!sameDisplayedPane(current,latest)){staleTarget=true;confirmed='';draw({preserve:true});return;}
        const result=await api.sendText(current.id,msg,{...sendOptions(current),jid:p.jid,run:p.run});
        if (mine !== session) { // closed while sending: only report, never close a reopened bar or move the person
          if (['working','blocked','done','error'].includes(result.result)) showSent(current); else showBottom(`Not sure the text reached #${current.id}.`);
          return;
        }
        if(result.result==='closed'){dropClosed(current);return;}
        if(['working','blocked','done','error'].includes(result.result)){bar.close(); if(go) api.goToPane(current.id); showSent(current);}
        else if (result.result==='unconfirmed' || result.result==='unreported' || result.result==='typed') setFoot(`Typed into #${current.id}, but not sure it arrived. ↵ opens the tile to check.`);
        else setFoot('Could not send. Nothing was typed. ↵ opens the tile.');
      } catch(err){console.error(err);if(mine!==session){showBottom(`Could not send to #${p.id}.`);}else if(/waiting for an answer|question/i.test(err.message||'')){blockedTarget={id:p.id,jid:p.jid,name:p.name,cwd:p.cwd,value:input.value};hint.textContent='↵ go · esc close'; setFoot(`${label(p)} is asking a question. Your text would answer it, so nothing is sent. ↵ opens the tile.`);}else setFoot('Could not send. Nothing was typed. ↵ opens the tile.');}
      finally{busy=false;if(input)input.readOnly=false;}
    }
    function dropClosed(p){closedTarget=p;chosen=-1;confirmed='';draw({preserve:true});}
    function showBottom(text){bottom.textContent=text;clearTimeout(timer);timer=setTimeout(()=>{bottom.textContent='';},4000);}
    function showSent(p){showBottom(`Sent to #${p.id} ${word(p)}`);}
    input.addEventListener('blur',()=>{setTimeout(()=>{
      if (!bar.isOpen) return;
      const active = document.activeElement;
      if (active === bar.body) { input.focus(); return; }
      if (active.closest?.('#launcher, #palette') || (active.closest?.('.ft-surface') && !bar.el.contains(active))) { bar.close(); return; }
      if (!bar.el.contains(active)) input.focus();
    },0);});
    api.onPaneState((changed)=>{if(!bar.isOpen)return; const old=lastRows[chosen>=0?chosen:0]; if(changed.state==='closed'&&old&&old.id===changed.id&&input.value.startsWith('@')){closedTarget=old;chosen=-1;confirmed='';clearTarget();setFoot(`${label(old)} has closed. Nothing was sent.`);return;} draw({ preserve: true });});
    function clearTarget(){ if(targetEl){targetEl.classList.remove('k09-target');targetEl.querySelector('.ft-tilebar.ft-mod-bar')?.replaceChildren();targetEl=null;} }
    function focus(){input.value='';input.readOnly=false;chosen=-1;confirmed='';staleTarget=false;closedTarget=null;blockedTarget=null;bar.body.replaceChildren(root);setTimeout(()=>input.focus(),0);draw({preserve:false});}
    // Surface calls onOpen after focusing its body; the field must own the caret.
    const originalOpen = bar.open; bar.open = () => { originalOpen(); focus(); };
    input.onfocus=()=>{document.documentElement.classList.add('k09-open');};
    bar.close = (()=>{const close=bar.close;return()=>{document.documentElement.classList.remove('k09-open');close();};})();
  });

  if (typeof module !== 'undefined') module.exports = { rank, match, sureTarget, confirmationKey, sameDisplayedPane, sameRows, targetChange, cycleIndex, sendOptions, refusalReason, supported, oneLine };
})();
