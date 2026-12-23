// The card "Set up this folder for agents?" in a hidden instance (no visible window, temporary data folders).
// bin/init.js itself: scripts/test-init.js. Run: node --test features/setup/test.js
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');
const INIT = require('../../bin/init');

const HELP = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } return null; };
  const card = () => document.querySelector('.setup-card');
  const cardFor = (dir) => until(() => card() && card().querySelector('.setup-folder')?.textContent === dir && card());
  const press = (sel) => card().querySelector(sel).click();
  const read = async (p) => { const r = await window.featureHost.invoke('core', 'file.read', { projectRoot: p.slice(0, p.lastIndexOf('/')), path: p }); return r.ok ? decodeURIComponent(escape(atob(r.value.base64))) : null; };
  const state = async (root) => (await window.featureHost.invoke('setup', 'state', { root })).value;
  const names = async (dir) => (await window.term.list(dir, true)).items.map((e) => e.name).sort();
`;

test('an agent in a subfolder of the Home project: Not now, then the menu and palette reach that folder; a changed preview is not written', { timeout: 100000 }, async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-setuph-')));
  const home = path.join(base, 'home'); const sub = path.join(home, 'myproj'); const data = path.join(base, 'userdata');
  fs.mkdirSync(sub, { recursive: true }); fs.mkdirSync(path.join(data, 'features'), { recursive: true });
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require('../../control').NOTICE.version, acceptedAt: new Date().toISOString() }));
  fs.writeFileSync(path.join(sub, 'RUNCOM.md'), '- someone else wrote this\n');
  fs.writeFileSync(path.join(sub, 'fake.sh'), "printf '\\033]7501;state=idle\\007'; read -r x\n");
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify({ v: 2, windows: [{ v: 2, active: 0, tabs: [{ name: 'home', auto: false, cols: 0, focused: 0, panes: [{ jid: 'p2f0e59745', cwd: home, accent: 0, name: '', cmd: '' }] }], projects: [{ name: 'home', root: home, accent: 1, tabs: [0], active: 0 }], activeProject: 0 }] }));
  // trust is recorded after the card is up, as "Look first" then "Use these notes" would (features/memory's store)
  try {
    const r = await runApp({ profile: 'existing', root: home, env: { GRIDTERM_USER_DATA: data, HOME: home }, delay: 60000, timeout: 70000, js: `(async () => { ${HELP}
      const out = {};
      try {
        await wait(3000);
        const pane = shownTab(curProject).panes[0];
        setFocus(pane); pane.term.focus();
        window.term.write(pane.id, 'cd myproj && (exec -a claude /bin/bash fake.sh)\\r');
        out.card = !!(await cardFor(${JSON.stringify(sub)}));
        press('.setup-no');
        await until(() => card()?.querySelector('.setup-x'));
        out.menu = await window.features.use('setup').menuItem(curProject.root);
        commands['setup.open']();
        out.again = !!(await cardFor(${JSON.stringify(sub)}));
        await window.featureHost.invoke('core', 'store.set', { module: 'memory', data: { trusted: { [${JSON.stringify(sub)}]: true } } });
        press('.setup-yes');
        out.changed = await until(() => /has changed/.test(card()?.textContent) && card().querySelector('.setup-exact').textContent);
        out.wrote = await names(${JSON.stringify(sub)});
        press('.setup-yes');
        await until(() => card()?.querySelector('.setup-undo'));
        out.after = await read(${JSON.stringify(path.join(sub, 'CLAUDE.md'))});
      } catch (e) { out.failed = [e.message, Object.keys(out), card() && card().innerText]; }
      return JSON.stringify(out);
    })()` });
    assert.ok(r.ok, `${r.error}\n${r.log}`);
    const v = r.value;
    assert.strictEqual(v.failed, undefined, JSON.stringify(v.failed));
    assert.ok(v.card && v.again, 'the palette reaches the subfolder');
    assert.deepStrictEqual(v.menu, { id: 'setup', label: 'Set up for agents', enabled: true });
    assert.ok(v.changed && v.changed.includes(INIT.LINE), 'the redrawn card shows the line that will be written');
    assert.deepStrictEqual(v.wrote, ['RUNCOM.md', 'fake.sh'], 'the first click after the change writes nothing');
    assert.ok(v.after.includes(INIT.LINE));
  } finally { fs.rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
});

test('the card: once per folder, nothing written before the click, undo, Not now, agents, restart', { timeout: 150000 }, async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-setup-')));
  const data = path.join(base, 'userdata');
  const dir = (n) => { const d = path.join(base, n); fs.mkdirSync(d); return d; };
  dir('userdata');
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require('../../control').NOTICE.version, acceptedAt: new Date().toISOString() }));
  const [restored, opened, declined, ready, locked, came] = ['restored', 'opened', 'declined', 'ready', 'locked', 'came'].map(dir);
  fs.writeFileSync(path.join(came, 'RUNCOM.md'), '- someone else wrote this\n');
  fs.writeFileSync(path.join(opened, 'CLAUDE.md'), 'My rules.\n');
  INIT.setUp(ready);
  fs.chmodSync(locked, 0o555);
  fs.writeFileSync(path.join(restored, 'fake.sh'), "printf '\\033]7501;state=idle\\007'; read -r x\n");
  const env = { GRIDTERM_USER_DATA: data };
  const session = { profile: 'existing', root: restored, env, delay: 90000, timeout: 100000 };
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify({ v: 2, windows: [{ v: 2, active: 0, tabs: [{ name: 'proj', auto: false, cols: 0, focused: 0, panes: [{ jid: 'p2f0e59745', cwd: restored, accent: 0, name: '', cmd: '' }] }], projects: [{ name: 'proj', root: restored, accent: 1, tabs: [0], active: 0 }], activeProject: 0 }] }));
  try {
    const r = await runApp({ ...session, js: `(async () => { ${HELP}
      const out = {};
      try {
      await wait(3500);
      out.restored = !!card(); // a restored project is not "opened"

      await openProjectAt(${JSON.stringify(opened)});
      out.shown = !!(await cardFor(${JSON.stringify(opened)}));
      out.text = card().innerText;
      out.focus = card().contains(document.activeElement);
      out.before = await names(${JSON.stringify(opened)});
      press('.setup-link');
      out.exact = [...card().querySelectorAll('.setup-exact pre')].map((p) => p.textContent);
      press('.setup-yes');
      await until(() => card()?.querySelector('.setup-undo'));
      out.line = card().innerText;
      out.after = await names(${JSON.stringify(opened)});
      out.claude = await read(${JSON.stringify(path.join(opened, 'CLAUDE.md'))});
      out.menuDone = await window.features.use('setup').menuItem(${JSON.stringify(opened)});
      press('.setup-undo');
      out.undoneText = await until(() => /Undone/.test(card()?.textContent) && card().textContent);
      out.undone = [await names(${JSON.stringify(opened)}), await read(${JSON.stringify(path.join(opened, 'CLAUDE.md'))})];

      await openProjectAt(${JSON.stringify(declined)});
      await cardFor(${JSON.stringify(declined)});
      press('.setup-no');
      out.later = (await until(() => card()?.querySelector('.setup-x') && card())).textContent;
      out.menuOffer = await window.features.use('setup').menuItem(${JSON.stringify(declined)});
      commands['setup.open']();
      await cardFor(${JSON.stringify(declined)});
      out.askedFocus = document.activeElement.textContent;
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      out.escaped = !card()?.querySelector('.setup-yes');

      await openProjectAt(${JSON.stringify(ready)});
      await wait(2500);
      out.ready = !!card()?.querySelector('.setup-yes');

      await openProjectAt(${JSON.stringify(locked)});
      await cardFor(${JSON.stringify(locked)});
      out.locked = [card().querySelector('.setup-error').textContent, card().querySelector('.setup-yes').disabled];
      press('.setup-no');

      await openProjectAt(${JSON.stringify(came)});
      await cardFor(${JSON.stringify(came)});
      out.came = [card().innerText, document.querySelectorAll('.setup-card').length];
      press('.setup-no');

      const demo = await window.term.demoCreate();
      out.demo = [(await state(demo.path)).setUp, await names(demo.path)];

      // the first agent in a folder that was never offered
      const pr = projects.find((p) => p.root === ${JSON.stringify(restored)});
      switchProject(pr);
      const pane = shownTab(pr).panes[0];
      setFocus(pane); pane.term.focus();
      window.term.write(pane.id, '(exec -a claude /bin/bash fake.sh)\\r');
      out.agent = !!(await cardFor(${JSON.stringify(restored)}));
      out.agentFocus = !!card() && card().contains(document.activeElement);
      out.agentWrote = await names(${JSON.stringify(restored)});
      } catch (e) { out.failed = [e.message, Object.keys(out), document.getElementById('notice') && document.getElementById('notice').textContent, card() && card().innerText]; }
      return JSON.stringify(out);
    })()` });
    assert.ok(r.ok, `${r.error}\n${r.log}`);
    const v = r.value;
    assert.strictEqual(v.failed, undefined, JSON.stringify(v.failed));
    assert.strictEqual(v.restored, false, 'no card for a restored session');
    assert.ok(v.shown, 'the card for a newly opened folder');
    for (const t of ['Set up this folder for agents?', 'adds a short Runcom section to CLAUDE.md and AGENTS.md (creates them if missing)', 'creates RUNCOM.md, the shared notes agents are told to read', 'Set up', 'Not now', 'Show what will be added']) assert.ok(v.text.includes(t), t);
    assert.strictEqual(v.focus, false, 'a card that came by itself does not take the keyboard');
    assert.deepStrictEqual(v.before, ['CLAUDE.md'], 'nothing written before the click');
    assert.strictEqual(v.exact.length, 3);
    assert.ok(v.exact.some((t) => v.claude === `My rules.\n${t}`), 'the text shown is the text added');
    assert.deepStrictEqual(v.after, ['AGENTS.md', 'CLAUDE.md', 'RUNCOM.md']);
    assert.match(v.line, /Set up\. Agents started here now read RUNCOM\.md\.[\s\S]*Undo/);
    assert.match(v.undoneText, /Undone\. The folder is as it was\./);
    assert.match(v.later, /No changes made\. To do it later/);
    assert.match(v.came[0], /This folder came with shared notes \(RUNCOM\.md\)[\s\S]*Look first|This folder came with shared notes/);
    assert.ok(v.came[0].includes('keeps your RUNCOM.md as it is'));
    assert.strictEqual(v.came[1], 1, 'one card only');
    assert.deepStrictEqual(v.menuDone, { id: 'setup', label: 'Set up for agents ✓', enabled: true });
    assert.deepStrictEqual(v.undone, [['CLAUDE.md'], 'My rules.\n']);
    assert.deepStrictEqual(v.menuOffer, { id: 'setup', label: 'Set up for agents', enabled: true });
    assert.strictEqual(v.askedFocus, 'Set up', 'asked for from the palette: Set up has the keyboard');
    assert.ok(v.escaped);
    assert.strictEqual(v.ready, false, 'no card for a folder that is set up');
    assert.match(v.locked[0], /can't write in this folder.*Agents still work here/);
    assert.strictEqual(v.locked[1], true);
    assert.strictEqual(v.demo[0], true, 'the demo folder is set up');
    assert.ok(['AGENTS.md', 'CLAUDE.md', 'RUNCOM.md'].every((f) => v.demo[1].includes(f)));
    assert.ok(v.agent, 'the first agent in a folder brings the card');
    assert.strictEqual(v.agentFocus, false, 'and the keyboard stays in the terminal');
    assert.deepStrictEqual(v.agentWrote, ['fake.sh']);

    // the next run: "Not now" is remembered, the offer is still in the menu
    const again = await runApp({ ...session, js: `(async () => { ${HELP}
      await openProjectAt(${JSON.stringify(declined)});
      await wait(3000);
      return JSON.stringify({ card: !!card(), menu: await window.features.use('setup').menuItem(${JSON.stringify(declined)}) });
    })()` });
    assert.ok(again.ok, `${again.error}\n${again.log}`);
    assert.deepStrictEqual(again.value, { card: false, menu: { id: 'setup', label: 'Set up for agents', enabled: true } });
  } finally {
    fs.chmodSync(locked, 0o755);
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
