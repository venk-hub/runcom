// SPDX-License-Identifier: Apache-2.0
/* global Terminal, FitAddon, SearchAddon, WebLinksAddon */
// Review m1: was this profile already in use before this window? Read before anything below writes to localStorage.
const PROFILE_HAD_STATE = localStorage.length > 0;
const gridsHost = document.getElementById('grids');
const tabbar = document.getElementById('tabs');
const layoutLabel = document.getElementById('layout-label');
// A key that is still held down never reaches a terminal it was not pressed in: when a card, palette or panel closes
// on Return, the repeats would otherwise answer whatever the tile behind it is asking. (Capture on window: runs first.)
const pressedIn = new Map(); // key -> what had the keyboard when it went down, or 'up' once it was let go
window.addEventListener('keydown', (e) => {
  if (!e.repeat) { pressedIn.set(e.code, e.target); return; }
  const from = pressedIn.get(e.code); // never seen (pressed on a system dialog, say) counts as elsewhere
  if (from !== 'up' && from !== e.target && e.target.closest && e.target.closest('.xterm')) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
window.addEventListener('keyup', (e) => pressedIn.set(e.code, 'up'), true);
const btnBroadcast = document.getElementById('btn-broadcast');
const themeSelect = document.getElementById('theme');

const tabs = [];             // tab = { id, name, el (tab button), grid (div), panes[], focused, manualCols, zoomed }
let cur = null;              // active tab
const byId = new Map();      // ptyId -> pane
var journalInfo = { closed: null, savedAt: 0 }; // how the run before ended ('quit' or null: it did not end cleanly) and when it last wrote the journal
const pending = new Map();   // ptyId -> data that arrived before the pane registered
let creating = 0;            // panes waiting for their shell's id: only then is there anything to keep in "pending"
let fontSize = Number(localStorage.getItem('fontSize')) || 13;
let broadcast = false;
let tabCounter = 0;
// Projects: one level above tabs. `tabs` keeps every tab of the window, in order; each tab belongs to one project
// (tab.project), and the window shows one project at a time: its tabs in the tab bar, numbered from 1 (⌘1…⌘9).
// project = { id, name, root, accent, el (its button in the project bar), lastTab (the tab it showed last) }
const projects = [];
let curProject = null;
let projectCounter = 0;

// ===== Appearances (appearances/README.md) =====
// main.js hands over the active one as ?ui=; html.ui-<id> (+ html.ui-min on the five new ones) scopes their CSS.
// The new appearances' terminal themes and fonts come from appearances/<id>.json, read through main (ui:appearances).
// main.js always hands one over; without a known one (never expected) the default, Void, as main would choose.
let uiAppearance = ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic'].includes(new URLSearchParams(location.search).get('ui')) ? new URLSearchParams(location.search).get('ui') : 'void';
const appearanceSpecs = {}; // id -> { name, terminal, fontFamily, fontSize, lineHeight }
const APP_FONT = '"JetBrains Mono", "SF Mono", Menlo, Monaco, monospace';
// Until the JSON has arrived (or if it is broken): a plain dark theme, never Classic's neon.
const FALLBACK_TERMINAL = { background: '#0b0e12', foreground: '#d0d7de', cursor: '#d0d7de', cursorAccent: '#0b0e12', selectionBackground: '#2b3644',
  black: '#1c2128', red: '#ff6b6b', green: '#5fd38d', yellow: '#f2c66d', blue: '#6cb6ff', magenta: '#d2a8ff', cyan: '#56d4dd', white: '#d0d7de',
  brightBlack: '#8b949e', brightRed: '#ff8e8e', brightGreen: '#7ee2a8', brightYellow: '#f7d68f', brightBlue: '#91c9ff', brightMagenta: '#e2c5ff', brightCyan: '#7fe3ea', brightWhite: '#ffffff' };
function setRootAppearance(id) {
  const h = document.documentElement;
  [...h.classList].filter((c) => c.startsWith('ui-')).forEach((c) => h.classList.remove(c));
  h.classList.add(`ui-${id}`);
  if (id !== 'classic') h.classList.add('ui-min');
}
setRootAppearance(uiAppearance);
// The terminal's font for the active appearance. A size the person chose with ⌘= / ⌘- wins over the appearance's.
function termFont() {
  const s = uiAppearance === 'classic' ? {} : (appearanceSpecs[uiAppearance] || {});
  return { fontFamily: s.fontFamily || APP_FONT, fontSize: localStorage.getItem('fontSize') ? fontSize : (s.fontSize || fontSize), lineHeight: s.lineHeight || 1.15 };
}

const THEMES = {
  'Pro Coder': { background: '#07090d', foreground: '#c5d1de', cursor: '#00ff9c', cursorAccent: '#07090d', selectionBackground: '#00ff9c33',
    black: '#1c2128', red: '#ff5370', green: '#00ff9c', yellow: '#ffcb6b', blue: '#5ccfe6', magenta: '#c792ea', cyan: '#00e5ff', white: '#c5d1de',
    brightBlack: '#8a95a3', brightRed: '#ff7a90', brightGreen: '#5dffb9', brightYellow: '#ffd98e', brightBlue: '#82dcf0', brightMagenta: '#d7aef3', brightCyan: '#5ff0ff', brightWhite: '#ffffff' },
  'GitHub Dark': { background: '#0d1117', foreground: '#c9d1d9', cursor: '#58a6ff', selectionBackground: '#264f78',
    black: '#484f58', red: '#ff7b72', green: '#3fb950', yellow: '#d29922', blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
    brightBlack: '#6e7681', brightRed: '#ffa198', brightGreen: '#56d364', brightYellow: '#e3b341', brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc' },
  'Basic (Light)': { background: '#ffffff', foreground: '#000000', cursor: '#7f7f7f', selectionBackground: '#a4cdff',
    black: '#000000', red: '#990000', green: '#00a600', yellow: '#999900', blue: '#0000b2', magenta: '#b200b2', cyan: '#00a6b2', white: '#bfbfbf',
    brightBlack: '#666666', brightRed: '#e50000', brightGreen: '#00d900', brightYellow: '#e5e500', brightBlue: '#0000ff', brightMagenta: '#e500e5', brightCyan: '#00e5e5', brightWhite: '#e5e5e5' },
  'Pro': { background: '#000000', foreground: '#f2f2f2', cursor: '#4d4d4d', selectionBackground: '#414141',
    black: '#000000', red: '#990000', green: '#00a600', yellow: '#999900', blue: '#2009db', magenta: '#b200b2', cyan: '#00a6b2', white: '#bfbfbf',
    brightBlack: '#666666', brightRed: '#e50000', brightGreen: '#00d900', brightYellow: '#e5e500', brightBlue: '#0000ff', brightMagenta: '#e500e5', brightCyan: '#00e5e5', brightWhite: '#e5e5e5' },
  'Homebrew': { background: '#000000', foreground: '#28fe14', cursor: '#38fe27', selectionBackground: '#0839ff',
    black: '#000000', red: '#990000', green: '#00a600', yellow: '#999900', blue: '#0000b2', magenta: '#b200b2', cyan: '#00a6b2', white: '#bfbfbf',
    brightBlack: '#666666', brightRed: '#e50000', brightGreen: '#00d900', brightYellow: '#e5e500', brightBlue: '#0000ff', brightMagenta: '#e500e5', brightCyan: '#00e5e5', brightWhite: '#e5e5e5' },
  'Dracula': { background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', selectionBackground: '#44475a',
    black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c', blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
    brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff' },
  'Solarized Dark': { background: '#002b36', foreground: '#839496', cursor: '#93a1a1', selectionBackground: '#073642',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#586e75', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3' },
  'Nord': { background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selectionBackground: '#434c5e',
    black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b', blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
    brightBlack: '#4c566a', brightRed: '#bf616a', brightGreen: '#a3be8c', brightYellow: '#ebcb8b', brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#8fbcbb', brightWhite: '#eceff4' },
};
// Per-pane accent colors (click the dot in a pane's title bar to cycle)
const ACCENTS = ['', '#00ff9c', '#00e5ff', '#c792ea', '#ffcb6b', '#ff5370', '#5ccfe6', '#ff79c6'];
let themeName = localStorage.getItem('theme.v2') in THEMES ? localStorage.getItem('theme.v2') : 'Pro Coder';
const theme = () => (uiAppearance === 'classic' ? THEMES[themeName] : { ...FALLBACK_TERMINAL, ...((appearanceSpecs[uiAppearance] || {}).terminal || {}) }); // appearances: Classic keeps its theme list
const pad = (n) => String(n).padStart(2, '0');

// ================= Tabs =================
// project: the project the tab belongs to (default: the one showing; a window's first tab makes one).
// A tab's name: no control characters (they would reach other programs' terminals through runcom tabs/list),
// one line, at most 60 characters.
const NEW_MAX = 16; // tiles one runcom new call opens (a tab itself has no limit)
const cleanTabName = (n) => String(n == null ? '' : n).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
async function addTab(paneCount = 4, name, cwd, project) {
  name = cleanTabName(name);
  const id = ++tabCounter;
  // auto: the tab takes its project's name until you rename it yourself
  const tab = { id, auto: !name, name: name || `grid ${id}`, paneCounter: 0, panes: [], focused: null, manualCols: 0, zoomed: null };
  tab.project = project || curProject || addProject({ root: cwd || HOME });

  tab.grid = document.createElement('main');
  tab.grid.className = 'grid';
  gridsHost.appendChild(tab.grid);
  // Shown beside a zoomed pane: the tab's other panes, their state and what they are doing.
  tab.side = document.createElement('aside');
  tab.side.className = 'zoom-side';
  tab.grid.appendChild(tab.side);

  tab.el = document.createElement('div');
  tab.el.className = 'tab';
  tab.el.innerHTML = `<span class="tab-num"></span><span class="tab-name"></span><span class="tab-count"></span><button class="tab-x" title="Close tab (⌘⇧W)">×</button>`;
  tab.el.addEventListener('mousedown', (e) => { if (!e.target.closest('.tab-x') && !e.target.closest('.tab-rename')) switchTab(tab); });
  tab.el.addEventListener('dblclick', () => renameTab(tab));
  tab.el.addEventListener('contextmenu', (e) => { e.preventDefault(); tabMenu(tab); });
  acceptPaneDrops(tab.el, () => tab); // drop a pane's title bar here to move the pane into this tab
  tab.el.querySelector('.tab-x').addEventListener('click', (e) => { e.stopPropagation(); askCloseTab(tab); });
  tabbar.appendChild(tab.el);
  tabDragging(tab);

  // A project's tabs stay together in `tabs`: a new one goes after the last tab of its project.
  const lastOfProject = tabs.reduce((at, t, i) => (t.project === tab.project ? i : at), -1);
  tabs.splice(lastOfProject < 0 ? tabs.length : lastOfProject + 1, 0, tab);
  switchTab(tab);
  for (let i = 0; i < paneCount; i++) if ((await addPane(tab, cwd)).failed) break;
  if (tab.panes[0] && tab === cur) setFocus(tab.panes[0]);
  return tab;
}

function switchTab(tab) {
  if (!tab) return;
  cur = tab;
  curProject = tab.project;
  curProject.lastTab = tab;
  tabs.forEach((t) => {
    const on = t === tab;
    t.grid.classList.toggle('active', on);
    t.el.classList.toggle('active', on);
  });
  tab.el.classList.remove('activity');
  refreshTabLabels();
  if (layoutLabel) layoutLabel.textContent = tab.manualCols ? `${tab.manualCols} col` : 'auto';
  updateStatus();
  // Panes in a hidden tab can't measure themselves; fit them now that they're visible.
  requestAnimationFrame(() => {
    tab.panes.forEach((p) => { safeFit(p); p.term.refresh(0, p.term.rows - 1); });
    if (tab.focused) setFocus(tab.focused);
  });
}

function closeTab(tab = cur) {
  if (!tab) return;
  [...tab.panes].forEach((p) => destroyPane(p));
  tab.grid.remove();
  tab.el.remove();
  const idx = tabs.indexOf(tab);
  tabs.splice(idx, 1);
  if (!tabs.length) { window.close(); return; }
  // A project left without tabs closes; the window then shows the next tab of the same project, else another project.
  const pr = tab.project;
  const rest = projectTabs(pr);
  if (!rest.length) removeProject(pr);
  if (cur === tab) {
    const before = tabs.slice(0, idx).filter((t) => t.project === pr);
    switchTab(rest.length ? (rest.find((t) => tabs.indexOf(t) >= idx) || before[before.length - 1]) : (projects[0].lastTab && tabs.includes(projects[0].lastTab) ? projects[0].lastTab : projectTabs(projects[0])[0]));
  }
  refreshTabLabels();
}

function renameTab(tab = cur) {
  const nameEl = tab.el.querySelector('.tab-name');
  if (!nameEl) return;
  const input = document.createElement('input');
  input.className = 'tab-rename';
  input.value = tab.name;
  input.spellcheck = false;
  nameEl.replaceWith(input);
  input.focus(); input.select();
  const done = (save) => {
    if (!input.isConnected) return;
    const v = cleanTabName(input.value);
    if (save && v && v !== tab.name) { tab.name = v; tab.auto = false; }
    input.replaceWith(nameEl);
    refreshTabLabels();
    updateStatus();
    tab.focused && tab.focused.term.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') done(true);
    if (e.key === 'Escape') done(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => done(true));
}

function cycleTab(delta) { // within the project showing
  const list = projectTabs(curProject);
  if (list.length < 2) return;
  const i = list.indexOf(cur);
  switchTab(list[(i + delta + list.length) % list.length]);
}

function refreshTabLabels() {
  // The tab bar shows the tabs of the project showing, in their order, numbered from 1 within it.
  // (Elements are re-ordered only when the order changed: moving an element would end a rename typed in it.)
  if (tabs.some((t, i) => tabbar.children[i] !== t.el)) tabs.forEach((t) => tabbar.appendChild(t.el));
  tabs.forEach((t) => t.el.classList.toggle('other-project', t.project !== curProject));
  tabs.forEach((t) => {
    const i = projectTabs(t.project).indexOf(t);
    t.el.querySelector('.tab-num').textContent = i < 9 ? `⌘${i + 1}` : '';
    const n = t.el.querySelector('.tab-name');
    if (n) n.textContent = t.name;
    t.el.querySelector('.tab-count').textContent = t.panes.length;
  });
  renderProjects();
}

// ================= Panes =================
async function addPane(tab = cur, cwd, opts = {}) {
  // A new tile opens in its project's folder, not the home folder. An unusable folder falls back to home in main.js.
  if (!cwd && tab.project && tab.project.root) cwd = tab.project.root;
  const n = ++tab.paneCounter; // numbered per tab: 01, 02, …
  const el = document.createElement('div');
  el.className = 'pane';
  el.innerHTML = `
    <div class="pane-bar">
      <span class="dot" title="Pane color (click to cycle)"></span>
      <span class="pane-id" title="Pane id for the runcom command (runcom help)"></span>
      <span class="pane-name" title="This pane's name (runcom name)"></span>
      <span class="pane-where"></span>
      <span class="pane-title">zsh</span>
      <span class="bcast-badge">⚡ BCAST</span>
      <span class="ctl-badge"></span>
      <span class="driver-badge"></span>
      <span class="mail-badge" title="Messages from other panes waiting to be read (runcom inbox)"></span>
      <span class="was-chip" title="Click to type it at the prompt (not run): check it, then press ↵"></span>
      <span class="status-chip"></span>
      <input class="search" placeholder="Find…  ↵ next  ⇧↵ prev  esc" spellcheck="false" />
      <button class="zoom" title="Zoom (⌘↵)">⤢</button>
      <button class="close" title="Close (⌘W)">✕</button>
    </div>
    <div class="pane-body"></div>`;
  tab.grid.appendChild(el);

  const term = new Terminal({
    fontFamily: termFont().fontFamily, // appearances: the active appearance's font, size and line height
    cursorStyle: 'bar', cursorWidth: 2, lineHeight: termFont().lineHeight,
    fontSize: termFont().fontSize, theme: theme(), cursorBlink: true, allowProposedApi: true,
    scrollback: 10000, macOptionIsMeta: true, macOptionClickForcesSelection: true,
    // Hyperlinks a program prints (OSC 8): ⌘-click opens them in the default browser, never in a Runcom window.
    linkHandler: { activate: (ev, uri) => { if (ev.metaKey) window.term.openExternal(uri); } },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const search = new SearchAddon.SearchAddon();
  term.loadAddon(search);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => { if (ev.metaKey) window.term.openExternal(uri); }));
  term.open(el.querySelector('.pane-body'));
  if (window.features) window.features._newTerm(term); // modules: a dialog that holds the keyboard keeps it

  const pane = { el, term, fit, search, tab, accent: 0, id: null, n, alive: true, row: 0, col: 0, span: 1, startCwd: cwd || '', info: null, records: new Map(), note: null, jid: /^[a-z0-9]{6,16}$/.test(opts.jid || '') ? opts.jid : newJid(), resume: null };
  if (opts.accent) setAccent(pane, opts.accent);
  if (opts.name) setName(pane, opts.name);
  if (opts.was) setWas(pane, opts.was);
  if (opts.resume) setResume(pane, opts.resume);
  el.querySelector('.was-chip').addEventListener('click', (e) => { e.stopPropagation(); if (pane.resume && pane.resume.typed) resumeByPerson([pane]); else runWas(pane); });
  tab.panes.push(pane);
  layout(tab);
  safeFit(pane);
  refreshTabLabels();
  updateStatus();

  creating++;
  try {
    pane.id = await window.term.create(term.cols, term.rows, cwd, Number.isInteger(opts.wantId) ? opts.wantId : undefined);
  } catch (e) {
    // No shell: the tile stays and says why (never a silent, empty one). It has no id, so it is in no list.
    pane.failed = String((e && e.message) || e).replace(/^Error invoking remote method 'pty:create': (Error: )?/, '');
    setName(pane, '');
    term.write(`This tile has no shell: ${pane.failed}\r\n`);
    notice(pane.failed, true, 12000);
    if (!--creating) pending.clear();
    return pane;
  }
  if (!pane.alive) { // closed while its shell was starting: end that shell, or it holds a terminal for no tile
    window.term.kill(pane.id);
    if (!--creating) pending.clear();
    return pane;
  }
  byId.set(pane.id, pane);
  el.querySelector('.pane-id').textContent = `#${pane.id}`;
  if (tab === cur) updateStatus(); // the status line names the focused pane by #id
  if (pending.has(pane.id)) { term.write(pending.get(pane.id)); pending.delete(pane.id); }
  if (!--creating) pending.clear();

  term.onData((data) => {
    if (!pane.alive) return;
    // A covered tile (features/api.js tileCover): the keyboard is on the cover, so only the terminal's own replies to
    // the program's queries go through. Nothing else reaches its shell.
    if (pane.cover) { if (TERM_REPLY.test(data)) window.term.write(pane.id, data); return; }
    if (/[\r\x03\x15]/.test(data)) clearTyped(pane); // the typed command was run or thrown away
    if (window.features) window.features._typed(pane, data); // modules: an answer typed here (reads the screen as it is now)
    // Broadcast goes to every pane in this pane's tab only.
    if (broadcast) pane.tab.panes.forEach((p) => p.alive && p.id && !p.cover && window.term.write(p.id, data));
    else window.term.write(pane.id, data);
    acknowledge(pane); // typing in a pane means you have seen what it was telling you
    lastWasMove = false; // … and ⌘Z no longer means "undo that move"
    if (data.includes('\r')) setTimeout(syncExplorer, 350); // a command may have changed folder
  });
  term.onTitleChange((t) => { pane.title = t || ''; showWhere(pane); });
  watchSignals(pane);
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && e.metaKey && e.key === 'k') { term.clear(); return false; }
    if (e.type === 'keydown' && e.metaKey && e.key === 'f') { openSearch(pane); return false; }
    return true;
  });
  term.textarea.addEventListener('focus', () => setFocus(pane));
  el.addEventListener('mousedown', () => setFocus(pane));
  el.querySelector('.close').addEventListener('click', (e) => { e.stopPropagation(); askClosePane(pane); });
  el.querySelector('.dot').addEventListener('click', (e) => {
    e.stopPropagation();
    setAccent(pane, (pane.accent + 1) % ACCENTS.length);
  });
  const box = el.querySelector('.search');
  box.addEventListener('keydown', (e) => {
    const opts = { decorations: { matchOverviewRuler: '#d29922', activeMatchColorOverviewRuler: '#f85149', matchBackground: '#ffcb6b55', activeMatchBackground: '#00ff9c88' } };
    if (e.key === 'Enter') { e.shiftKey ? search.findPrevious(box.value, opts) : search.findNext(box.value, opts); e.preventDefault(); }
    if (e.key === 'Escape') { closeSearch(pane); }
  });
  box.addEventListener('input', () => search.findNext(box.value, { incremental: true }));
  el.querySelector('.zoom').addEventListener('click', (e) => { e.stopPropagation(); toggleZoom(pane); });
  // Drag the title bar onto a tab (or onto "+") to move the pane there; right-click it for "Move to Tab".
  const bar = el.querySelector('.pane-bar');
  bar.addEventListener('mousedown', (e) => { bar.draggable = !e.target.closest('input'); }); // the find box keeps its text selection
  bar.addEventListener('dragstart', (e) => {
    if (!pane.id || !pane.alive) return e.preventDefault();
    e.dataTransfer.setData(PANE_DRAG, String(pane.id));
    e.dataTransfer.effectAllowed = 'move';
    document.body.classList.add('pane-dragging');
  });
  bar.addEventListener('dragend', () => document.body.classList.remove('pane-dragging'));
  bar.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); paneMenu(pane); });

  // Drop files (from the explorer or Finder) to type their paths into this pane.
  el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(PANE_DRAG)) return; e.preventDefault(); el.classList.add('drop'); });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drop');
    const own = e.dataTransfer.getData(DRAG_TYPE);
    const paths = own ? JSON.parse(own) : [...e.dataTransfer.files].map((f) => window.term.pathForFile(f)).filter(Boolean);
    if (paths.length && pane.alive && pane.id && !pane.cover) { window.term.write(pane.id, paths.map(shq).join(' ') + ' '); setFocus(pane); }
  });

  let t;
  new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => safeFit(pane), 40); }).observe(el);

  if (tab === cur) setFocus(pane);
  else tab.focused = tab.focused || pane;
  if (tab === cur && tab.focused === pane) syncExplorer();
  return pane;
}

function setName(pane, name) {
  pane.name = name || '';
  pane.el.querySelector('.pane-name').textContent = pane.name;
}
// What was running here before Runcom was last closed: offered back, never restarted on its own.
function setWas(pane, cmd) {
  pane.was = pane.cover ? '' : cmd || '';
  renderWasChip(pane);
  showRestoreBar();
}
function renderWasChip(pane) {
  const chip = pane.el.querySelector('.was-chip');
  const r = pane.resume && pane.resume.typed ? pane.resume : null;
  chip.textContent = r ? `↺ resume ${r.label}${r.title ? `: ${r.title}` : ''}` : pane.was ? `↵ was running: ${cmdName(pane.was)}` : '';
  chip.title = r ? `${resumeExact(r) ? `Runs ${r.typed}.` : `Types ${r.typed} at the prompt (not run): check it, then press ↵.`} ${resumeHow(r)}` : 'Click to type it at the prompt (not run): check it, then press ↵';
  pane.el.classList.toggle('has-was', !!(r || pane.was));
}
// The command is typed at the prompt, never run: it was read back from the process list, which loses the quoting it
// was typed with (`rm -rf "Old Build"` comes back as `rm -rf Old Build`). The person checks it and presses Enter.
function runWas(pane) {
  if (pane.cover || !pane.was || !pane.id || !pane.alive || (pane.info && pane.info.busy)) return null;
  const cmd = pane.was.replace(/[\x00-\x1f\x7f]/g, ' ');
  window.term.write(pane.id, `\x15${cmd}`); // \x15 clears anything already typed at the prompt; no Enter
  noteTyped(pane);
  setWas(pane, '');
  return cmd;
}
// One bar for the whole window after a restore: "6 panes were running programs. Run them again?"
function showRestoreBar() {
  const waiting = allPanes().filter((p) => p.was);
  const resumable = allPanes().filter((p) => p.resume && p.resume.typed);
  let bar = document.getElementById('restore-bar');
  if (!waiting.length && !resumable.length) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'restore-bar';
    document.getElementById('workspace').before(bar);
  }
  const count = {};
  waiting.forEach((p) => { const n = cmdName(p.was); count[n] = (count[n] || 0) + 1; });
  const what = Object.keys(count).map((n) => (count[n] > 1 ? `${n} ×${count[n]}` : n)).join(', ');
  bar.innerHTML = '';
  if (resumable.length) { // the journal knows these agents' own conversations (journal.js): picked up with the agent's own resume command
    const rt = document.createElement('span');
    rt.className = 'rb-text';
    rt.textContent = `${resumable.length === 1 ? 'One agent had a conversation' : `${resumable.length} agents had conversations`} when Runcom ${journalInfo.closed === 'quit' ? 'was quit' : 'closed unexpectedly'}${journalInfo.savedAt ? ` (${new Date(journalInfo.savedAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })})` : ''}: ${[...new Set(resumable.map((p) => p.resume.label))].join(', ')}. Each can be picked up where it was.`;
    const rb = document.createElement('button');
    rb.className = 'rb-resume';
    rb.textContent = `Resume ${resumable.length === 1 ? 'it' : `all ${resumable.length}`}…`;
    rb.title = 'Shows where each one was before anything is run';
    rb.onclick = () => showResumeSheet();
    bar.append(rt, rb);
    if (!waiting.length) {
      const no = document.createElement('button');
      no.textContent = 'Dismiss';
      no.onclick = () => resumable.forEach((p) => setResume(p, null));
      bar.append(no);
      return;
    }
  }
  const text = document.createElement('span');
  text.textContent = `${waiting.length === 1 ? 'One pane was' : `${waiting.length} panes were`} running something when Runcom last closed (${what}). They can be typed back at their prompts for you to check and run with ↵.`;
  const run = document.createElement('button');
  run.textContent = 'Type them again';
  run.title = 'Types each command at its pane\'s prompt without running it: check it (quotes are not restored), then press ↵';
  run.onclick = () => allPanes().forEach(runWas);
  const no = document.createElement('button');
  no.textContent = 'Dismiss';
  no.onclick = () => { allPanes().forEach((p) => p.was && setWas(p, '')); allPanes().forEach((p) => p.resume && setResume(p, null)); };
  bar.append(text, run, no);
}

function setAccent(pane, i) {
  pane.accent = i;
  pane.el.style.setProperty('--accent', ACCENTS[i] || 'transparent');
  pane.el.classList.toggle('tinted', !!ACCENTS[i]);
}

function openSearch(pane) {
  pane.el.classList.add('searching');
  const box = pane.el.querySelector('.search');
  box.focus(); box.select();
}
function closeSearch(pane) {
  pane.el.classList.remove('searching');
  pane.search.clearDecorations();
  pane.term.focus();
}

function applyTheme(name) {
  themeName = name;
  localStorage.setItem('theme.v2', name);
  document.documentElement.style.setProperty('--term-bg', theme().background);
  allPanes().forEach((p) => { p.term.options.theme = theme(); });
  if (themeSelect) themeSelect.value = name;
  updateStatus();
}

function allPanes() { return tabs.flatMap((t) => t.panes); }

function safeFit(pane) {
  if (!pane.el.isConnected || pane.el.offsetWidth === 0) return;
  try { pane.fit.fit(); } catch { return; }
  if (pane.id && pane.alive) window.term.resize(pane.id, pane.term.cols, pane.term.rows);
}

// Remove a pane without touching its tab's lifecycle.
function destroyPane(pane) {
  const tab = pane.tab;
  const idx = tab.panes.indexOf(pane);
  if (idx < 0) return -1;
  if (pane.id && pane.alive) window.term.kill(pane.id);
  pane.alive = false;
  if (window.features) window.features._paneClosed(pane); // modules
  byId.delete(pane.id);
  pane.term.dispose();
  pane.el.remove();
  tab.panes.splice(idx, 1);
  if (tab.zoomed === pane) { tab.zoomed = null; tab.grid.classList.remove('has-zoom'); }
  setTimeout(() => renderSide(tab), 0);
  if (tab.focused === pane) tab.focused = null;
  return idx;
}

function closePane(pane) {
  if (!pane) return;
  const tab = pane.tab;
  const idx = destroyPane(pane);
  if (idx < 0) return;
  if (tab.panes.length === 0) { closeTab(tab); return; } // last pane closes its tab
  layout(tab);
  refreshTabLabels();
  const next = tab.panes[Math.min(idx, tab.panes.length - 1)];
  if (tab === cur) setFocus(next); else tab.focused = next;
  updateStatus();
}

function setFocus(pane) {
  if (!pane) return;
  const tab = pane.tab;
  const mods = window.features;
  if (mods && mods._holds() && tab.focused && tab.focused !== pane && tab.focused.alive) return; // modules: a dialog is up
  if (tab.focused && tab.focused !== pane) tab.focused.el.classList.remove('focused');
  tab.focused = pane;
  pane.el.classList.add('focused');
  if (tab === cur && document.activeElement !== pane.term.textarea && !exEl.contains(document.activeElement) && !(mods && mods._inSurface())) pane.term.focus();
  updateStatus();
  if (tab === cur) syncExplorer();
}

// ================= Grid layout =================
function gcd(a, b) { return b ? gcd(b, a % b) : a; }
function colsFor(tab) {
  const n = tab.panes.length || 1;
  return Math.max(1, Math.min(tab.manualCols || Math.ceil(Math.sqrt(n)), n));
}

function layout(tab = cur) {
  const n = tab.panes.length;
  if (!n) return;
  const cols = colsFor(tab);
  const rows = Math.ceil(n / cols);
  const lastCount = n - (rows - 1) * cols;
  // Finer track grid so an incomplete last row stretches to fill the width.
  const units = (cols * lastCount) / gcd(cols, lastCount);
  tab.grid.style.gridTemplateColumns = `repeat(${units}, minmax(0, 1fr))`;
  tab.grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  tab.panes.forEach((p, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const span = units / (r === rows - 1 ? lastCount : cols);
    p.row = r; p.col = c; p.span = span;
    p.el.style.gridRow = `${r + 1}`;
    p.el.style.gridColumn = `${c * span + 1} / span ${span}`;
  });
  if (tab === cur) {
    if (layoutLabel) layoutLabel.textContent = tab.manualCols ? `${cols} col` : 'auto';
    updateStatus();
  }
}

function toggleZoom(pane = cur && cur.focused) {
  if (!pane) return;
  const tab = pane.tab;
  if (tab.zoomed) tab.zoomed.el.classList.remove('zoomed');
  tab.zoomed = tab.zoomed === pane ? null : pane;
  if (tab.zoomed) tab.zoomed.el.classList.add('zoomed');
  tab.grid.classList.toggle('has-zoom', !!tab.zoomed);
  renderSide(tab);
  setTimeout(() => { tab.panes.forEach(safeFit); setFocus(pane); }, 30);
}

function moveFocus(dir) {
  const me = cur && cur.focused;
  if (!me) return;
  const cx = (p) => (p.col + 0.5) * p.span;
  let cands;
  if (dir === 'left' || dir === 'right') {
    cands = cur.panes.filter((p) => p.row === me.row && (dir === 'left' ? p.col < me.col : p.col > me.col));
    cands.sort((a, b) => Math.abs(a.col - me.col) - Math.abs(b.col - me.col));
  } else {
    const tr = dir === 'up' ? me.row - 1 : me.row + 1;
    cands = cur.panes.filter((p) => p.row === tr);
    cands.sort((a, b) => Math.abs(cx(a) - cx(me)) - Math.abs(cx(b) - cx(me)));
  }
  if (cands[0]) setFocus(cands[0]);
}

function setFont(delta) {
  fontSize = Math.max(8, Math.min(28, fontSize + delta));
  localStorage.setItem('fontSize', fontSize);
  allPanes().forEach((p) => { p.term.options.fontSize = fontSize; safeFit(p); });
}

function toggleBroadcast() {
  broadcast = !broadcast;
  if (btnBroadcast) btnBroadcast.classList.toggle('on', broadcast);
  document.body.classList.toggle('broadcasting', broadcast);
  updateStatus();
  cur && cur.focused && cur.focused.term.focus();
}

// ================= Status line =================
const st = (id) => document.getElementById(id);
// The permanent mark while Runcom does not ask before agents use tiles (main.js, trust.js). One click switches it off.
let trustSeen = '';
async function showTrust(force = false) {
  const project = curProject ? { uid: curProject.uid, name: curProject.name, root: curProject.root || '' } : null;
  const key = JSON.stringify(project);
  if (!force && key === trustSeen) return;
  trustSeen = key;
  const state = await window.term.trustState(project);
  let mark = document.getElementById('btn-trust');
  if (!state.all && !state.project) { if (mark) mark.remove(); return; }
  if (!mark) {
    mark = document.createElement('button');
    mark.id = 'btn-trust';
    mark.onclick = () => window.term.trustOff();
    document.getElementById('btn-new').before(mark);
  }
  mark.textContent = state.all ? 'not asking anywhere' : 'not asking in this project';
  mark.title = `Any program in a tile ${state.all ? 'of Runcom' : 'of this project'} can read and type into the others without asking you. Click to switch asking back on.`;
}
// (the session is saved again even if unchanged: main.js records what a switched-on project looks like, trust.js)
window.term.onTrustChanged(() => { savedSession = ''; saveSession(); showTrust(true); });

function updateStatus() {
  if (!cur) return;
  showTrust();
  // Only the visible tab's panes show the broadcast marking (that's where keystrokes go).
  tabs.forEach((t) => t.panes.forEach((p) => p.el.classList.toggle('broadcast', broadcast && t === cur)));
  const n = cur.panes.length;
  st('st-tab').textContent = projects.length > 1 ? `${cur.project.name} › ${cur.name}` : cur.name;
  renderStatusSummary(); // the tab's states, most urgent first
  renderTabNeeds();
  st('st-focus').textContent = cur.focused && cur.focused.id ? `#${cur.focused.id}` : '—';
  st('st-bcast').hidden = !broadcast;
  st('st-bcast').textContent = broadcast ? `⚡ BROADCAST → ${n} panes in this tab` : '';
  st('bcast-count').textContent = n;
}

// ================= PTY events =================
window.term.onData((id, data) => {
  const p = byId.get(id);
  if (!p) { if (creating) pending.set(id, (pending.get(id) || '') + data); return; } // else: a closed pane's last words
  p.lastOut = Date.now();
  p.term.write(data);
  if (p.tab !== cur) p.tab.el.classList.add('activity'); // output in a background tab
});

window.term.onExit((id) => {
  const p = byId.get(id);
  if (!p) return;
  p.alive = false;
  closePane(p); // shell exited (e.g. typed `exit`) -> close its pane
});

// ================= File explorer =================
// One or two explorer panels stacked in the sidebar. Drag between them (or onto any folder) to move,
// hold ⌥ to copy. ⌘C / ⌘X / ⌘V work on files and interoperate with Finder.
const HOME = new URLSearchParams(location.search).get('home') || '/';
const exEl = document.getElementById('explorer');
const exPanels = document.getElementById('ex-panels');
const exHint = document.getElementById('ex-hint');
const btnFiles = document.getElementById('btn-files');
const DRAG_TYPE = 'application/x-gridterm-paths';
const HINT = 'drag = move · ⌥drag = copy · ⌘C ⌘X ⌘V · ⌘⌫ trash · right-click more';
const exState = {
  open: localStorage.getItem('ex.open') === '1',
  width: Number(localStorage.getItem('ex.width')) || 280,
  hidden: localStorage.getItem('ex.hidden') === '1',
  split: localStorage.getItem('ex.split') === '1',
};
const explorers = [];
let activeEx = null;   // the explorer last clicked: menu and clipboard actions go to it
let fileClip = null;   // { paths, cut } — the last ⌘C / ⌘X made in an explorer

// Quote a path for the shell only when it needs it.
function shq(s) { return /^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`; }
const tilde = (p) => (p === HOME || p.startsWith(HOME + '/')) ? '~' + p.slice(HOME.length) : p;
const joinPath = (d, n) => (d === '/' ? '/' : d + '/') + n;
const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// The file viewer (features/files), when it is there. false: it is not, or it did not take this.
const viewer = () => window.features && window.features.use('files');
function viewFile(p, o) { const v = viewer(); if (v) v.open(p, o); return !!v; }
// Double-click, Return and ⌘↓ on a file: pinned in the viewer, never another window (the default app only without it).
function openFromExplorer(p) { if (!viewFile(p, { pin: true })) window.term.fsOpen(p); }
const EXT = { js: '#ffcb6b', mjs: '#ffcb6b', cjs: '#ffcb6b', ts: '#5ccfe6', tsx: '#5ccfe6', jsx: '#5ccfe6', json: '#ffb02e',
  md: '#00e5ff', txt: '#c5d1de', py: '#82aaff', go: '#00e5ff', rs: '#ff7a90', rb: '#ff5370', java: '#ff7a90', swift: '#ff7a90',
  sh: '#00ff9c', zsh: '#00ff9c', bash: '#00ff9c', html: '#ff5370', css: '#c792ea', scss: '#c792ea', yml: '#ff79c6', yaml: '#ff79c6',
  toml: '#ff79c6', env: '#ffcb6b', png: '#c3e88d', jpg: '#c3e88d', jpeg: '#c3e88d', gif: '#c3e88d', svg: '#c3e88d', pdf: '#ff5370' };
const extColor = (n) => EXT[n.includes('.') ? n.split('.').pop().toLowerCase() : ''] || '#4b5563';

let hintTimer;
function toast(msg, isErr) {
  exHint.textContent = msg;
  exHint.title = msg;
  exHint.className = isErr ? 'err' : 'ok';
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { exHint.textContent = HINT; exHint.title = ''; exHint.className = ''; }, isErr ? 7000 : 3500);
}

// ---- Views: tree (compact), list (Finder-style columns), icons, columns ----
const VIEWS = [['tree', '├', 'Tree'], ['list', '☰', 'List: name, date, size, kind'], ['icons', '▦', 'Icons'], ['columns', '▥', 'Columns']];
exState.sort = (() => { try { return JSON.parse(localStorage.getItem('ex.sort')) || { key: 'name', dir: 1 }; } catch { return { key: 'name', dir: 1 }; } })();
const MEDIA = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp|svg|pdf|mov|mp4|m4v|psd|ico|icns)$/i;
const KINDS = { js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript JSX', jsx: 'JSX', json: 'JSON',
  md: 'Markdown', txt: 'Plain Text', py: 'Python script', go: 'Go source', rs: 'Rust source', rb: 'Ruby script', java: 'Java source',
  swift: 'Swift source', sh: 'Shell script', zsh: 'Shell script', bash: 'Shell script', html: 'HTML', css: 'CSS', scss: 'Sass',
  yml: 'YAML', yaml: 'YAML', toml: 'TOML', png: 'PNG image', jpg: 'JPEG image', jpeg: 'JPEG image', gif: 'GIF image', svg: 'SVG image',
  webp: 'WebP image', heic: 'HEIC image', pdf: 'PDF document', zip: 'ZIP archive', gz: 'Gzip archive', dmg: 'Disk image',
  mov: 'QuickTime movie', mp4: 'MPEG-4 movie', mp3: 'MP3 audio', icns: 'Icon image', log: 'Log file', csv: 'CSV', xml: 'XML',
  lock: 'Lock file', plist: 'Property list', app: 'Application', icon: 'Icon', docx: 'Word document', xlsx: 'Excel workbook', pptx: 'PowerPoint' };
const extOf = (n) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; };
const kindOf = (r) => r.dir ? 'Folder' : KINDS[extOf(r.name)] || (extOf(r.name) ? `${extOf(r.name).toUpperCase()} file` : 'Document');
function fmtSize(r) {
  if (r.dir) return '--';
  if (r.size < 1000) return `${r.size} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = r.size; let i = -1;
  do { v /= 1000; i++; } while (v >= 1000 && i < units.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
function fmtDate(ms) {
  if (!ms) return '--';
  const d = new Date(ms);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ago = Math.round((day(new Date()) - day(d)) / 864e5);
  const t = d.toTimeString().slice(0, 5);
  if (ago === 0) return `Today ${t}`;
  if (ago === 1) return `Yesterday ${t}`;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
const cmpName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const SORTERS = { name: cmpName, date: (a, b) => a.mtime - b.mtime, size: (a, b) => a.size - b.size, kind: (a, b) => kindOf(a).localeCompare(kindOf(b)) };
function sortItems(items, useSetting) {
  const { key, dir } = useSetting ? exState.sort : { key: 'name', dir: 1 };
  const by = SORTERS[key] || cmpName;
  return [...items].sort((a, b) => (b.dir - a.dir) || (by(a, b) * dir) || cmpName(a, b));
}

// Native icons: shared per file type, per folder only for special folders, per file for pictures/apps (previews).
const iconCache = new Map();   // key -> data URL ('' when macOS had none)
const iconPending = new Set();
function iconSpec(r, size) {
  const special = r.dir && (r.path === HOME || parentOf(r.path) === HOME || parentOf(r.path) === '/' || r.path === '/');
  if (size === 'preview') return { key: `t256:${r.path}:${r.mtime}`, path: r.path, kind: 'thumb', px: 256 };
  if (size === 'big' && (MEDIA.test(r.name) || extOf(r.name) === 'app')) return { key: `t128:${r.path}:${r.mtime}`, path: r.path, kind: 'thumb', px: 128 };
  if (size === 'big' && r.dir) return special ? { key: `t128:${r.path}`, path: r.path, kind: 'thumb', px: 128 } : { key: 't128:/dir', path: r.path, kind: 'thumb', px: 128 };
  if (r.dir) return special ? { key: `i:${r.path}`, path: r.path, kind: 'icon' } : { key: 'i:/dir', path: r.path, kind: 'icon' };
  if (extOf(r.name) === 'app') return { key: `i:${r.path}`, path: r.path, kind: 'icon' };
  return { key: `i:.${extOf(r.name)}`, path: r.path, kind: 'icon' };
}
function nicon(r, size) {
  const spec = iconSpec(r, size);
  const img = document.createElement('img');
  img.className = `ex-nicon ${size}`;
  img.draggable = false;
  img.alt = '';
  Object.assign(img.dataset, { key: spec.key, path: spec.path, kind: spec.kind, px: spec.px || '' });
  const url = iconCache.get(spec.key);
  if (url) img.src = url;
  return img;
}
async function fillIcons() {
  const want = new Map();
  document.querySelectorAll('img.ex-nicon:not([src])').forEach((im) => {
    const k = im.dataset.key;
    if (iconCache.has(k)) { const u = iconCache.get(k); if (u) im.src = u; else im.classList.add('none'); }
    else if (!iconPending.has(k) && !want.has(k)) want.set(k, { key: k, path: im.dataset.path, kind: im.dataset.kind, px: Number(im.dataset.px) || 0 });
  });
  if (!want.size) return;
  want.forEach((_v, k) => iconPending.add(k));
  const got = await window.term.icons([...want.values()]);
  for (const [k, u] of Object.entries(got)) { iconCache.set(k, u || ''); iconPending.delete(k); }
  document.querySelectorAll('img.ex-nicon:not([src])').forEach((im) => {
    const u = iconCache.get(im.dataset.key);
    if (u) im.src = u; else if (u === '') im.classList.add('none');
  });
}
function dotIcon(r) {
  const ico = document.createElement('span');
  ico.className = 'ex-ico';
  if (!r.dir) ico.style.background = extColor(r.name);
  return ico;
}
const div = (cls, text) => { const d = document.createElement('div'); d.className = cls; if (text != null) d.textContent = text; return d; };

class Explorer {
  constructor(title, follow, isSecond) {
    this.isSecond = isSecond;
    this.id = isSecond ? 'b' : 'a';
    this.view = localStorage.getItem(`ex.view.${this.id}`) || 'tree';
    this.root = null;
    this.expanded = new Set();
    this.chain = [];          // columns view: the folders shown, left to right
    this.cache = new Map();   // folder -> { ok, items } | { ok:false, error }
    this.rows = [];           // visible entries, in order
    this.byPath = new Map();
    this.sel = new Set();
    this.lead = null;         // keyboard cursor
    this.anchor = null;       // start of a ⇧-click range
    this.el = document.createElement('section');
    this.el.className = 'ex-panel';
    this.el.innerHTML = `
      <div class="ex-head">
        <span class="ex-title"></span><span class="spacer"></span>
        <button data-a="follow" title="Follow the focused pane's folder">◎</button>
        <button data-a="hidden" title="Show hidden files">.*</button>
        <button data-a="up" title="Up one folder (⌘↑)">↑</button>
        <button data-a="home" title="Home folder">⌂</button>
        <button data-a="refresh" title="Refresh">↻</button>
        <button data-a="split"></button>
      </div>
      <div class="ex-bar"><div class="ex-path"></div><div class="ex-views"></div></div>
      <div class="ex-tree" tabindex="0"></div>`;
    this.el.querySelector('.ex-title').textContent = title;
    if (isSecond) this.el.querySelector('[data-a=follow]').remove(); // the second explorer is for browsing only
    const split = this.el.querySelector('[data-a=split]');
    split.textContent = isSecond ? '✕' : '⊟';
    split.title = isSecond ? 'Close this explorer (⌘⇧E)' : 'Second explorer, to move files between folders (⌘⇧E)';
    const views = this.el.querySelector('.ex-views');
    for (const [v, glyph, tip] of VIEWS) {
      const b = document.createElement('button');
      b.dataset.v = v; b.textContent = glyph; b.title = tip;
      views.appendChild(b);
    }
    this.tree = this.el.querySelector('.ex-tree');
    this.pathEl = this.el.querySelector('.ex-path');
    exPanels.appendChild(this.el);
    this.wire();
    this.setFollow(follow);
    this.el.querySelector('[data-a=hidden]').classList.toggle('on', exState.hidden);
    this.markView();
  }

  async loadDir(dir) { const r = await window.term.list(dir, exState.hidden); this.cache.set(dir, r); return r; }

  async setRoot(dir, follow) {
    if (follow !== undefined) this.setFollow(follow);
    if (!dir || dir === this.root) return;
    this.root = dir; this.expanded.clear(); this.cache.clear(); this.sel.clear(); this.lead = this.anchor = null;
    this.chain = [dir];
    this.renderPath();
    if (this.isSecond) localStorage.setItem('ex.b.root', dir);
    await this.loadDir(dir);
    if (this.root !== dir) return;
    this.render();
    this.tree.scrollTop = 0;
    this.tree.scrollLeft = 0;
  }

  // Browse into a folder (turns off following for the first explorer, like any manual navigation).
  navigate(dir) { this.setRoot(dir, false); }

  renderPath() {
    const p = this.pathEl;
    p.replaceChildren();
    p.title = this.root;
    const dirs = [];
    for (let d = this.root; ; d = parentOf(d)) { dirs.unshift(d); if (d === '/' || d === HOME) break; }
    dirs.forEach((dir, i) => {
      if (i && dirs[i - 1] !== '/') p.append(Object.assign(document.createElement('span'), { className: 'ex-sep', textContent: '/' }));
      const c = document.createElement('span');
      c.className = 'ex-crumb';
      c.dataset.dir = dir;
      c.textContent = dir === HOME ? '~' : dir === '/' ? '/' : dir.slice(dir.lastIndexOf('/') + 1);
      p.append(c);
    });
    requestAnimationFrame(() => { p.scrollLeft = p.scrollWidth; }); // long paths: show the end
  }

  markView() {
    this.el.querySelectorAll('.ex-views button').forEach((b) => b.classList.toggle('on', b.dataset.v === this.view));
  }

  setView(v) {
    this.view = v;
    localStorage.setItem(`ex.view.${this.id}`, v);
    this.markView();
    if (v === 'columns') {
      // Columns need room: widen the sidebar if it's narrow.
      if (exState.width < 560) { exState.width = 560; exEl.style.width = '560px'; localStorage.setItem('ex.width', 560); }
      if (this.lead && this.byPath.has(this.lead)) { const r = this.byPath.get(this.lead); this.chainTo(r.dir ? r.path : parentOf(r.path)); }
    }
    this.render();
    this.tree.focus();
  }

  async refresh(force) {
    if (!this.root) return;
    const dirs = [...new Set([this.root, ...this.expanded, ...this.chain])];
    const before = JSON.stringify(dirs.map((d) => this.cache.get(d)));
    await Promise.all(dirs.map((d) => this.loadDir(d)));
    // Forget folders that were moved or deleted.
    for (const d of dirs) {
      const r = this.cache.get(d);
      if (d !== this.root && r && !r.ok && r.error === 'ENOENT') {
        this.expanded.delete(d); this.cache.delete(d);
        const i = this.chain.indexOf(d);
        if (i > 0) this.chain = this.chain.slice(0, i);
      }
    }
    if (force || JSON.stringify(dirs.map((d) => this.cache.get(d))) !== before) this.render();
  }

  render() {
    this.tree.dataset.dir = this.root;
    this.tree.className = `ex-tree v-${this.view}`;
    const top = this.tree.scrollTop;
    const left = this.tree.scrollLeft;
    this.rows = [];
    const content = this.view === 'icons' ? this.renderIcons() : this.view === 'columns' ? this.renderColumns() : this.renderTree(this.view === 'list');
    this.byPath = new Map(this.rows.map((r) => [r.path, r]));
    for (const p of [...this.sel]) if (!this.byPath.has(p)) this.sel.delete(p);
    this.tree.replaceChildren(content);
    this.tree.scrollTop = top;
    if (this.view === 'columns') {
      if (this.chain.length !== this.shownChain) this.tree.scrollLeft = this.tree.scrollWidth; // show the newest column
      else this.tree.scrollLeft = left;
      this.shownChain = this.chain.length;
    }
    fillIcons();
  }

  makeRow(r, { native, depth, caret, cols, chevron } = {}) {
    const row = div(`ex-row ${r.dir ? 'dir' : 'file'}${this.sel.has(r.path) ? ' sel' : ''}${r.path === this.lead ? ' lead' : ''}${r.name.startsWith('.') ? ' hid' : ''}`);
    row.dataset.path = r.path;
    row.draggable = true;
    row.title = r.path;
    const name = div('c-name');
    if (depth != null) name.style.paddingLeft = `${6 + depth * 14}px`;
    if (caret) name.append(Object.assign(document.createElement('span'), { className: 'ex-caret', textContent: r.dir ? (this.expanded.has(r.path) ? '▾' : '▸') : '' }));
    name.append(native ? nicon(r, 'small') : dotIcon(r));
    name.append(Object.assign(document.createElement('span'), { className: 'ex-name', textContent: r.name + (r.link ? ' ↪' : '') }));
    row.append(name);
    if (cols) row.append(div('c-date', fmtDate(r.mtime)), div('c-size', fmtSize(r)), div('c-kind', kindOf(r)));
    if (chevron && r.dir) row.append(div('ex-chev', '›'));
    return row;
  }

  renderTree(list) {
    const frag = document.createDocumentFragment();
    if (list) {
      const head = div('ex-lhead');
      for (const [key, label, cls] of [['name', 'Name', 'c-name'], ['date', 'Date Modified', 'c-date'], ['size', 'Size', 'c-size'], ['kind', 'Kind', 'c-kind']]) {
        const h = div(`${cls} ex-sort${exState.sort.key === key ? ' on' : ''}`, label + (exState.sort.key === key ? (exState.sort.dir > 0 ? ' ▴' : ' ▾') : ''));
        h.dataset.sort = key;
        head.append(h);
      }
      frag.append(head);
    }
    const walk = (dir, depth) => {
      const res = this.cache.get(dir);
      if (!res) return;
      if (!res.ok) { frag.append(Object.assign(div('ex-row ex-note', `⚠ ${res.error}`), { style: `padding-left:${6 + depth * 14}px` })); return; }
      if (!res.items.length) frag.append(Object.assign(div('ex-row ex-note', 'empty'), { style: `padding-left:${6 + depth * 14}px` }));
      for (const it of sortItems(res.items, list)) {
        const r = { ...it, path: joinPath(dir, it.name), depth };
        this.rows.push(r);
        frag.append(this.makeRow(r, { native: list, depth, caret: true, cols: list }));
        if (r.dir && this.expanded.has(r.path)) walk(r.path, depth + 1);
      }
    };
    walk(this.root, 0);
    return frag;
  }

  renderIcons() {
    const grid = div('ex-grid');
    const res = this.cache.get(this.root);
    if (!res) return grid;
    if (!res.ok) { grid.append(div('ex-row ex-note', `⚠ ${res.error}`)); return grid; }
    if (!res.items.length) grid.append(div('ex-row ex-note', 'empty folder'));
    for (const it of sortItems(res.items, true)) {
      const r = { ...it, path: joinPath(this.root, it.name) };
      this.rows.push(r);
      const tile = div(`ex-row tile ${r.dir ? 'dir' : 'file'}${this.sel.has(r.path) ? ' sel' : ''}${r.path === this.lead ? ' lead' : ''}${r.name.startsWith('.') ? ' hid' : ''}`);
      tile.dataset.path = r.path;
      tile.draggable = true;
      tile.title = `${r.name}\n${kindOf(r)}${r.dir ? '' : ' · ' + fmtSize(r)}\n${fmtDate(r.mtime)}`;
      tile.append(nicon(r, 'big'), Object.assign(document.createElement('span'), { className: 'ex-name', textContent: r.name }));
      grid.append(tile);
    }
    return grid;
  }

  renderColumns() {
    const wrap = div('ex-cols');
    this.chain.forEach((dir, i) => {
      const col = div('ex-col');
      col.dataset.dir = dir;
      const res = this.cache.get(dir);
      if (!res) col.append(div('ex-row ex-note', '…'));
      else if (!res.ok) col.append(div('ex-row ex-note', `⚠ ${res.error}`));
      else {
        if (!res.items.length) col.append(div('ex-row ex-note', 'empty'));
        for (const it of sortItems(res.items, false)) {
          const r = { ...it, path: joinPath(dir, it.name) };
          this.rows.push(r);
          const row = this.makeRow(r, { native: true, chevron: true });
          if (this.chain[i + 1] === r.path) row.classList.add('open');
          col.append(row);
        }
      }
      wrap.append(col);
    });
    // A file at the end of the path gets a preview column, like Finder.
    const last = this.chain[this.chain.length - 1];
    const lr = this.lead && this.rows.find((r) => r.path === this.lead);
    if (lr && !lr.dir && parentOf(lr.path) === last) {
      const pv = div('ex-col ex-preview');
      pv.dataset.path = lr.path;
      pv.append(nicon(lr, 'preview'), div('pv-name', lr.name), div('pv-kind', `${kindOf(lr)} · ${fmtSize(lr)}`), div('pv-date', `Modified ${fmtDate(lr.mtime)}`), div('pv-hint', 'double-click to open'));
      wrap.append(pv);
    }
    return wrap;
  }

  // Columns view: show the folders from the root down to dir.
  chainTo(dir) {
    if (!(dir === this.root || dir.startsWith(this.root === '/' ? '/' : this.root + '/'))) return;
    const chain = [];
    for (let d = dir; ; d = parentOf(d)) { chain.unshift(d); if (d === this.root || d === '/') break; }
    this.chain = chain;
  }

  async openInColumns(p) {
    const r = this.byPath.get(p);
    if (!r) return;
    this.chainTo(r.dir ? p : parentOf(p));
    for (const d of this.chain) if (!this.cache.has(d)) await this.loadDir(d);
    this.anchor = p;
    this.sel = new Set([p]);
    this.lead = p;
    this.render();
    const el = this.rowEl(p);
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  rowEl(p) { return this.tree.querySelector(`.ex-row[data-path="${CSS.escape(p)}"]`); }

  async toggleDir(p, open = !this.expanded.has(p)) {
    if (open) { this.expanded.add(p); if (!this.cache.has(p)) await this.loadDir(p); }
    else this.expanded.delete(p);
    this.render();
  }

  // Make p visible: expand folders down to it (tree/list) or open the columns to it.
  async reveal(p) {
    if (!this.root || !(p === this.root || p.startsWith(this.root === '/' ? '/' : this.root + '/'))) return;
    if (this.view === 'columns') { this.chainTo(parentOf(p)); for (const d of this.chain) if (!this.cache.has(d)) await this.loadDir(d); }
    else {
      const chain = [];
      for (let d = parentOf(p); d !== this.root && d.length > this.root.length; d = parentOf(d)) chain.unshift(d);
      for (const d of chain) { this.expanded.add(d); if (!this.cache.has(d)) await this.loadDir(d); }
    }
    this.render();
  }

  setSel(paths, lead = paths[paths.length - 1] || null) {
    this.sel = new Set(paths);
    this.lead = lead;
    this.tree.querySelectorAll('.ex-row.sel, .ex-row.lead').forEach((r) => r.classList.remove('sel', 'lead'));
    for (const p of paths) { const el = this.rowEl(p); if (el) el.classList.add('sel'); }
    const le = lead && this.rowEl(lead);
    if (le) { le.classList.add('lead'); le.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }

  selected() { return this.rows.filter((r) => this.sel.has(r.path)).map((r) => r.path); }

  // Where pasting / new folder goes: a selected folder, else the folder of the selection, else the root.
  targetDir() {
    const r = this.lead && this.byPath.get(this.lead);
    if (!r || !this.sel.has(r.path)) return this.view === 'columns' ? this.chain[this.chain.length - 1] || this.root : this.root;
    return r.dir ? r.path : parentOf(r.path);
  }

  setFollow(on) {
    this.follow = on && !this.isSecond;
    const b = this.el.querySelector('[data-a=follow]');
    if (b) b.classList.toggle('on', this.follow);
    if (this.follow) this.sync();
  }

  async sync() {
    if (!exState.open || !this.follow || this.syncing) return;
    const p = cur && cur.focused;
    if (!p || !p.id || !p.alive) return;
    this.syncing = true;
    try { const cwd = await window.term.cwd(p.id); if (cwd && this.follow) await this.setRoot(cwd); } finally { this.syncing = false; }
  }

  async paste(dest = this.targetDir()) {
    await clipWriting; // a ⌘C a moment ago may still be writing
    const paths = await window.term.clipRead();
    if (!paths.length) return toast('Nothing to paste: copy files first (⌘C here or in Finder)', true);
    const same = fileClip && fileClip.cut && fileClip.paths.length === paths.length && fileClip.paths.every((p, i) => p === paths[i]);
    const mode = same ? 'move' : 'copy';
    if (same) fileClip = null;
    await transfer(paths, dest, mode, this);
  }

  async newFolder(dir = this.targetDir()) {
    const res = await window.term.fsMkdir(dir);
    if (!res.ok) return toast(`⚠ New folder: ${res.error}`, true);
    await refreshAll();
    await this.reveal(res.path);
    this.setSel([res.path]);
    this.rename(res.path);
  }

  rename(p) {
    const row = this.rowEl(p);
    const nameEl = row && row.querySelector('.ex-name');
    if (!nameEl) return;
    const old = p.slice(p.lastIndexOf('/') + 1);
    const input = document.createElement('input');
    input.className = 'ex-rename';
    input.value = old;
    input.spellcheck = false;
    nameEl.replaceWith(input);
    row.draggable = false;
    input.focus();
    const dot = old.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 && !this.byPath.get(p).dir ? dot : old.length); // select the name, not the extension
    let finished = false;
    const done = async (save) => {
      if (finished) return;
      finished = true;
      const name = input.value.trim();
      if (save && name && name !== old) {
        const res = await window.term.fsRename(p, name);
        if (!res.ok) toast(`⚠ Rename: ${res.error}`, true);
        await refreshAll();
        if (res.ok) this.setSel([res.path]);
      } else this.render();
      this.tree.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') done(true);
      if (e.key === 'Escape') done(false);
    });
    input.addEventListener('blur', () => done(true));
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
  }

  async trash(paths = this.selected()) {
    if (!paths.length) return;
    const res = await window.term.fsTrash(paths);
    await refreshAll();
    if (res.errors.length) toast(`⚠ ${res.errors.join(' · ')}`, true);
    else toast(`Moved ${plural(res.done.length, 'item')} to the Trash`);
  }

  async duplicate(paths = this.selected()) {
    const done = [];
    const errors = [];
    for (const p of paths) {
      const res = await window.term.fsTransfer([p], parentOf(p), 'copy');
      done.push(...res.done); errors.push(...res.errors);
    }
    await refreshAll();
    this.setSel(done);
    if (errors.length) toast(`⚠ ${errors.join(' · ')}`, true); else toast(`Duplicated ${plural(done.length, 'item')}`);
  }

  // Where a drop at this event lands, and the element to highlight: a folder row, the folder holding
  // a file, a column, a breadcrumb, or the explorer's root.
  dropInfo(e) {
    const row = e.target.closest('.ex-row[data-path]');
    const r = row && this.byPath.get(row.dataset.path);
    if (r && r.dir) return { dest: r.path, el: row };
    if (r) {
      const dest = parentOf(r.path);
      return { dest, el: this.rowEl(dest) || row.closest('[data-dir]') || this.tree };
    }
    const holder = e.target.closest('[data-dir]');
    if (holder && this.el.contains(holder)) return { dest: holder.dataset.dir, el: holder };
    return { dest: this.root, el: this.tree };
  }

  showDrop(el) {
    this.el.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
    if (el) el.classList.add('drop-target');
  }

  wire() {
    const t = this.tree;
    const rowOf = (e) => e.target.closest('.ex-row[data-path]');
    this.el.addEventListener('mousedown', () => setActiveEx(this));
    t.addEventListener('focus', () => setActiveEx(this));
    this.el.querySelector('.ex-head').addEventListener('click', (e) => {
      const a = e.target.closest('button') && e.target.closest('button').dataset.a;
      if (a === 'follow') this.setFollow(!this.follow);
      if (a === 'up') this.navigate(parentOf(this.root || HOME));
      if (a === 'home') this.navigate(HOME);
      if (a === 'refresh') this.refresh(true);
      if (a === 'hidden') toggleHidden();
      if (a === 'split') setSplit(!exState.split);
    });
    this.el.querySelector('.ex-views').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) this.setView(b.dataset.v);
    });
    this.pathEl.addEventListener('click', (e) => {
      const c = e.target.closest('.ex-crumb');
      if (c && c.dataset.dir !== this.root) this.navigate(c.dataset.dir);
    });
    this.pathEl.addEventListener('dblclick', () => this.root && window.term.fsOpen(this.root));

    t.addEventListener('click', (e) => {
      const sortBy = e.target.closest('.ex-sort');
      if (sortBy) {
        const key = sortBy.dataset.sort;
        exState.sort = { key, dir: exState.sort.key === key ? -exState.sort.dir : 1 };
        localStorage.setItem('ex.sort', JSON.stringify(exState.sort));
        explorers.forEach((x) => (x.view === 'list' || x.view === 'icons') && x.render());
        return;
      }
      const row = rowOf(e);
      if (!row) { if (!e.metaKey && !e.shiftKey && !e.target.closest('.ex-preview')) this.setSel([]); return; }
      const p = row.dataset.path;
      if (e.shiftKey && this.anchor && this.byPath.has(this.anchor)) {
        const a = this.rows.findIndex((r) => r.path === this.anchor);
        const b = this.rows.findIndex((r) => r.path === p);
        this.setSel(this.rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.path), p);
      } else if (e.metaKey) {
        const s = new Set(this.sel);
        s.has(p) ? s.delete(p) : s.add(p);
        this.anchor = p;
        this.setSel([...s], p);
      } else if (this.view === 'columns') {
        this.openInColumns(p);
        if (!this.byPath.get(p).dir && e.detail === 1) viewFile(p, { keepFocus: true });
      } else {
        this.anchor = p;
        this.setSel([p], p);
        const r = this.byPath.get(p);
        // Tree: a click opens/closes a folder. List: only its triangle does (double-click goes into it).
        if (r.dir && e.detail === 1 && (this.view === 'tree' || e.target.closest('.ex-caret'))) this.toggleDir(p);
        else if (!r.dir && e.detail === 1) viewFile(p, { keepFocus: true });
      }
    });
    t.addEventListener('dblclick', (e) => {
      if (e.target.closest('.ex-caret') || e.target.closest('.ex-sort')) return;
      const pv = e.target.closest('.ex-preview');
      if (pv) return openFromExplorer(pv.dataset.path);
      const row = rowOf(e);
      const r = row && this.byPath.get(row.dataset.path);
      if (!r) return;
      // A file opens in the viewer and stays; a folder expands (the icons view has nothing to expand, so it goes in).
      if (!r.dir) openFromExplorer(r.path);
      else if (this.view === 'list') this.toggleDir(r.path);
      else if (this.view === 'icons') this.navigate(r.path);
    });
    t.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      setActiveEx(this);
      const row = rowOf(e);
      if (row) {
        const p = row.dataset.path;
        if (!this.sel.has(p)) { this.anchor = p; this.setSel([p], p); } else this.setSel(this.selected(), p);
        window.term.fsMenu({ path: p, isDir: this.byPath.get(p).dir, count: this.sel.size, split: exState.split });
      } else if (this.root) {
        const holder = e.target.closest('[data-dir]');
        this.setSel([]);
        window.term.fsMenu({ path: holder ? holder.dataset.dir : this.root, isDir: true, count: 0, background: true, split: exState.split });
      }
    });

    // Drag out: to another folder, the other explorer, or a terminal pane.
    t.addEventListener('dragstart', (e) => {
      const row = rowOf(e);
      if (!row) return;
      const p = row.dataset.path;
      if (!this.sel.has(p)) this.setSel([p], p);
      const paths = this.selected();
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
      e.dataTransfer.setData('text/plain', paths.join('\n'));
      e.dataTransfer.effectAllowed = 'copyMove';
    });
    // Drag in, anywhere in this explorer (rows, columns, breadcrumbs): from the explorers (move, ⌥ = copy) or Finder (copy).
    this.el.addEventListener('dragover', (e) => {
      const types = e.dataTransfer.types;
      const own = types.includes(DRAG_TYPE);
      if (!own && !types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = own && !e.altKey ? 'move' : 'copy';
      this.showDrop(this.dropInfo(e).el);
    });
    this.el.addEventListener('dragleave', (e) => { if (!this.el.contains(e.relatedTarget)) this.showDrop(null); });
    this.el.addEventListener('drop', (e) => {
      e.preventDefault();
      const { dest } = this.dropInfo(e);
      this.showDrop(null);
      const ownData = e.dataTransfer.getData(DRAG_TYPE);
      const paths = ownData ? JSON.parse(ownData) : [...e.dataTransfer.files].map((f) => window.term.pathForFile(f)).filter(Boolean);
      transfer(paths, dest, ownData && !e.altKey ? 'move' : 'copy', this);
    });

    t.addEventListener('keydown', (e) => this.onKey(e));
  }

  onKey(e) {
    const v = this.view;
    const i = this.rows.findIndex((r) => r.path === this.lead);
    const r = this.rows[i];
    const pick = (n) => {
      if (!n) return;
      if (v === 'columns' && !e.shiftKey) return this.openInColumns(n.path);
      if (e.shiftKey && this.anchor) {
        const a = this.rows.findIndex((x) => x.path === this.anchor);
        const b = this.rows.indexOf(n);
        this.setSel(this.rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.path), n.path);
      } else { this.anchor = n.path; this.setSel([n.path], n.path); }
    };
    const at = (j) => this.rows[Math.max(0, Math.min(this.rows.length - 1, j))];
    const k = e.key;
    if (k === 'ArrowUp' && e.metaKey) this.navigate(parentOf(this.root));
    else if (k === 'ArrowDown' && e.metaKey && r) r.dir ? this.navigate(r.path) : openFromExplorer(r.path);
    else if (k === 'Backspace' && e.metaKey) this.trash();
    else if (k.toLowerCase() === 'n' && e.metaKey && e.shiftKey) this.newFolder();
    else if (k === 'F2' && r) this.rename(r.path);
    else if (k === 'Escape') cur && cur.focused && cur.focused.term.focus();
    else if (v === 'icons' && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(k)) {
      const tiles = this.tree.querySelectorAll('.tile');
      const perRow = tiles.length ? Math.max(1, Math.round(this.tree.querySelector('.ex-grid').clientWidth / tiles[0].offsetWidth)) : 1;
      pick(at(i < 0 ? 0 : i + { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -perRow, ArrowDown: perRow }[k]));
    } else if (v === 'columns' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) {
      if (!r) pick(this.rows[0]);
      else if (k === 'ArrowUp' || k === 'ArrowDown') {
        const sibs = this.rows.filter((x) => parentOf(x.path) === parentOf(r.path));
        const j = sibs.indexOf(r) + (k === 'ArrowUp' ? -1 : 1);
        if (sibs[j]) pick(sibs[j]);
      } else if (k === 'ArrowRight' && r.dir) {
        const kid = this.rows.find((x) => parentOf(x.path) === r.path);
        if (kid) pick(kid);
      } else if (k === 'ArrowLeft' && parentOf(r.path) !== this.root && this.byPath.has(parentOf(r.path))) pick(this.byPath.get(parentOf(r.path)));
    } else if (k === 'ArrowDown') pick(at(i + 1));
    else if (k === 'ArrowUp') pick(at(i < 0 ? 0 : i - 1));
    else if (k === 'ArrowRight' && r && r.dir) this.expanded.has(r.path) ? pick(at(i + 1)) : this.toggleDir(r.path, true);
    else if (k === 'ArrowLeft' && r) {
      if (r.dir && this.expanded.has(r.path)) this.toggleDir(r.path, false);
      else if (this.byPath.has(parentOf(r.path))) pick(this.byPath.get(parentOf(r.path)));
    } else if (k === 'Enter' && r) {
      if (!r.dir) openFromExplorer(r.path);
      else if (v === 'tree' || v === 'list') this.toggleDir(r.path);
      else if (v === 'icons') this.navigate(r.path);
    } else return;
    e.preventDefault();
  }
}

function setActiveEx(x) {
  activeEx = x;
  explorers.forEach((e) => e.el.classList.toggle('active', e === x));
}

async function refreshAll() { await Promise.all(explorers.map((x) => x.refresh(true))); }

// Move or copy paths into dest, then show the result in the explorer it landed in.
async function transfer(paths, dest, mode, target) {
  if (!paths.length || !dest) return;
  const res = await window.term.fsTransfer(paths, dest, mode);
  await refreshAll();
  if (target && res.done.length) {
    if (target.view !== 'icons' && dest !== target.root && target.byPath.has(dest) && !target.expanded.has(dest)) await target.reveal(res.done[0]);
    target.setSel(res.done);
  }
  if (res.errors.length) toast(`⚠ ${res.errors.join(' · ')}`, true);
  else if (res.done.length) toast(`${mode === 'move' ? 'Moved' : 'Copied'} ${plural(res.done.length, 'item')} → ${tilde(dest)}`);
}

let clipWriting = Promise.resolve();
function clipFiles(x, cut) {
  const paths = x.selected();
  if (!paths.length) return;
  fileClip = { paths, cut };
  clipWriting = window.term.clipWrite(paths);
  toast(`${cut ? 'Cut' : 'Copied'} ${plural(paths.length, 'item')} · select a folder and ⌘V`);
}

// ⌘C / ⌘X / ⌘V come from the Edit menu as clipboard events; take them when an explorer has focus.
const focusedEx = () => explorers.find((x) => x.tree === document.activeElement);
document.addEventListener('copy', (e) => { const x = focusedEx(); if (x) { e.preventDefault(); clipFiles(x, false); } });
document.addEventListener('cut', (e) => { const x = focusedEx(); if (x) { e.preventDefault(); clipFiles(x, true); } });
document.addEventListener('paste', (e) => { const x = focusedEx(); if (x) { e.preventDefault(); x.paste(); } });

function toggleHidden() {
  exState.hidden = !exState.hidden;
  localStorage.setItem('ex.hidden', exState.hidden ? '1' : '0');
  explorers.forEach((x) => { x.el.querySelector('[data-a=hidden]').classList.toggle('on', exState.hidden); x.cache.clear(); x.refresh(true); });
}

async function setSplit(on) {
  exState.split = on;
  localStorage.setItem('ex.split', on ? '1' : '0');
  if (on && explorers.length < 2) {
    const b = new Explorer('EXPLORER 2', false, true);
    explorers.push(b);
    const saved = localStorage.getItem('ex.b.root');
    const ok = saved && (await window.term.list(saved, false)).ok;
    await b.setRoot(ok ? saved : explorers[0].root || HOME);
    if (!exState.open) setExplorer(true);
  } else if (!on && explorers.length > 1) {
    const b = explorers.pop();
    b.el.remove();
    if (activeEx === b) setActiveEx(explorers[0]);
  }
  exEl.classList.toggle('split', on);
}

function syncExplorer() { explorers.forEach((x) => x.sync()); }

function setExplorer(open) {
  exState.open = open;
  localStorage.setItem('ex.open', open ? '1' : '0');
  document.body.classList.toggle('ex-open', open);
  btnFiles.classList.toggle('on', open);
  if (open) { explorers.forEach((x) => { if (!x.root) x.setRoot(HOME); }); syncExplorer(); }
  else cur && cur.focused && cur.focused.term.focus();
}

// Type text into the focused pane (or every pane in the tab while broadcasting).
function sendText(text) {
  const p = cur && cur.focused;
  if (!p) return;
  const targets = broadcast ? cur.panes : [p];
  targets.forEach((t) => t.alive && t.id && !t.cover && window.term.write(t.id, text));
  p.term.focus();
}

// Actions picked from the right-click menu (built in the main process).
window.term.onFsAction((action, p, isDir) => {
  const x = activeEx || explorers[0];
  const dir = isDir ? p : parentOf(p);
  const sel = x.selected().length ? x.selected() : [p];
  if (action === 'cd') sendText(`\x15cd ${shq(p)}\r`);         // \x15 = clear whatever is half-typed
  if (action === 'edit') sendText(`\x15\${EDITOR:-vi} ${shq(p)}\r`);
  if (action === 'insert') sendText(sel.map(shq).join(' ') + ' ');
  if (action === 'pane') addPane(cur, dir);
  if (action === 'root') x.setRoot(dir, false);
  if (action === 'copy') clipFiles(x, false);
  if (action === 'cut') clipFiles(x, true);
  if (action === 'paste') isDir ? x.paste(p) : x.paste();
  if (action === 'duplicate') x.duplicate(sel);
  if (action === 'rename') x.rename(p);
  if (action === 'newfolder') isDir ? x.newFolder(p) : x.newFolder();
  if (action === 'trash') x.trash(sel);
  if (action === 'other') {
    const o = explorers.find((e) => e !== x);
    if (o) o.setRoot(dir, false).then(() => { if (!isDir) o.setSel([p]); });
  }
});

btnFiles.onclick = () => setExplorer(!exState.open);

// Drag the right edge to resize.
exEl.style.width = `${exState.width}px`;
document.getElementById('ex-resize').addEventListener('mousedown', (e) => {
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = (m) => { exState.width = Math.max(180, Math.min(700, m.clientX)); exEl.style.width = `${exState.width}px`; };
  const up = () => {
    document.body.classList.remove('resizing');
    localStorage.setItem('ex.width', exState.width);
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});
// Keep the trees current: follow `cd`s and pick up new/deleted files.
setInterval(() => { if (exState.open && document.hasFocus()) { syncExplorer(); explorers.forEach((x) => x.refresh()); } }, 2000);
window.addEventListener('focus', () => { if (exState.open) { syncExplorer(); explorers.forEach((x) => x.refresh()); } });
// Dropping a file anywhere else must not navigate the window away.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

explorers.push(new Explorer('EXPLORER', true, false));
setActiveEx(explorers[0]);
exHint.textContent = HINT;

// ================= Commands (menu accelerators + toolbar) =================
const commands = {
  'new-tab': () => addTab(4),
  new: () => cur && addPane(cur),
  close: () => !(viewer() && viewer().closeKey()) && cur && askClosePane(cur.focused),
  'close-tab': () => askCloseTab(cur),
  'close-other-tabs': () => askCloseOtherTabs(cur),
  'save-tab': () => cur && saveTabAs(cur),
  'open-saved-tab': () => openLauncher({ savedOnly: true }),
  'next-project': () => cycleProject(1),
  'new-project': () => newProjectDialog(),
  'close-other-projects': () => askCloseOtherProjects(curProject),
  // ⌘Z / ⇧⌘Z: text boxes keep their own undo; otherwise a move is undone only right after a move (typing in a pane
  // ends that), so ⌘Z never does anything surprising in a terminal. Edit › Undo Move chosen with the mouse always works.
  'undo-key': () => (textBoxFocused() ? document.execCommand('undo') : lastWasMove && undoMove()),
  'redo-key': () => (textBoxFocused() ? document.execCommand('redo') : lastWasMove && redoMove()),
  'undo-move': () => (textBoxFocused() ? document.execCommand('undo') : undoMove()),
  'redo-move': () => (textBoxFocused() ? document.execCommand('redo') : redoMove()),
  'prev-project': () => cycleProject(-1),
  'rename-project': () => renameProject(curProject),
  'close-project': () => askCloseProject(curProject),
  'save-project': () => saveProjectAs(curProject),
  'open-saved-project': () => openLauncher({ savedOnly: 'projects' }),
  project: () => openLauncher(),
  'next-attention': () => nextAttention(),
  'rename-tab': () => cur && renameTab(cur),
  'next-tab': () => cycleTab(1),
  'prev-tab': () => cycleTab(-1),
  'cols+': () => { cur.manualCols = Math.min((cur.manualCols || colsFor(cur)) + 1, 8); layout(cur); },
  'cols-': () => { cur.manualCols = Math.max((cur.manualCols || colsFor(cur)) - 1, 1); layout(cur); },
  auto: () => { cur.manualCols = 0; layout(cur); },
  zoom: () => toggleZoom(),
  broadcast: toggleBroadcast,
  'focus-left': () => moveFocus('left'),
  'focus-right': () => moveFocus('right'),
  'focus-up': () => moveFocus('up'),
  'focus-down': () => moveFocus('down'),
  'font+': () => setFont(1),
  'font-': () => setFont(-1),
  find: () => !(viewer() && viewer().find()) && cur && cur.focused && openSearch(cur.focused),
  explorer: () => setExplorer(!exState.open),
  'explorer-split': () => setSplit(!exState.split),
  'next-theme': () => { if (uiAppearance !== 'classic') { notice('Colour themes belong to Classic: this appearance sets its own terminal colours (View › Appearance).'); return; } const k = Object.keys(THEMES); applyTheme(k[(k.indexOf(themeName) + 1) % k.length]); }, // no-op outside Classic
};
// ⌘1…⌘8 jump to that tab, ⌘9 to the last one (browser convention).
for (let i = 1; i <= 9; i++) commands[`project-${i}`] = () => switchProject(i === 9 ? projects[projects.length - 1] : projects[i - 1]);
for (let i = 1; i <= 7; i++) commands[`project-accent-${i}`] = () => setProjectAccent(curProject, i);
for (let i = 1; i <= 9; i++) commands[`tab-${i}`] = () => { const list = projectTabs(curProject); switchTab(i === 9 ? list[list.length - 1] : list[i - 1]); };

window.term.onCommand((cmd) => commands[cmd] && commands[cmd]());

// ================= Signals from programs: "I need you", "I'm done" =================
// Nothing here knows about any particular tool. A program can tell the terminal its state in three standard ways:
//   - the Program Status Protocol (OSC 7501): working / blocked / done / error, with a reason. Coding agents use it.
//   - a desktop-notification escape (OSC 9 or OSC 777)
//   - the plain terminal bell
const b64text = (v) => {
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)));
    return /[\x00-\x1f\x7f-\x9f]/.test(t) ? null : t; // the spec: refuse text that carries control characters
  } catch { return null; }
};
const PS_STATES = ['idle', 'working', 'done', 'blocked', 'error'];
const PS_KINDS = ['permission', 'question', 'auth'];
function statusReport(p, body) {
  if (body === '?') { // "do you support this?": answer yes, with what we understand
    if (p.id && p.alive) window.term.write(p.id, `\x1b]7501;?:states=${PS_STATES.join(',')}:kinds=${PS_KINDS.join(',')}\x07`);
    return;
  }
  const r = {};
  for (const pair of body.split(':')) {
    const i = pair.indexOf('=');
    if (i > 0 && /^[a-z]{1,16}$/.test(pair.slice(0, i)) && /^[A-Za-z0-9_.,+/=-]*$/.test(pair.slice(i + 1))) r[pair.slice(0, i)] = pair.slice(i + 1);
  }
  const id = r.id || '';
  if (id && !/^[A-Za-z0-9_.+-]{1,32}(\/[A-Za-z0-9_.+-]{1,32}){0,7}$/.test(id)) return;
  if (r.state === 'clear') {
    [...p.records.keys()].forEach((k) => { if (!id || k === id || k.startsWith(id + '/')) p.records.delete(k); });
    return renderStatus(p);
  }
  if (!PS_STATES.includes(r.state)) return;
  const rec = { state: r.state, at: Date.now() };
  for (const k of ['msg', 'title']) if (r[k] !== undefined) { const t = b64text(r[k]); if (t === null) return; rec[k] = t; }
  if (r.state === 'blocked' && PS_KINDS.includes(r.kind)) rec.kind = r.kind;
  if (/^(100|[1-9]?[0-9])$/.test(r.progress || '') && (r.state === 'working' || r.state === 'blocked')) rec.progress = Number(r.progress);
  if (/^[A-Za-z0-9_.+-]{1,32}$/.test(r.app || '')) rec.app = r.app;
  if (p.records.size >= 64 && !p.records.has(id)) p.records.delete(p.records.keys().next().value);
  p.records.delete(id);
  p.records.set(id, rec);
  renderStatus(p);
}

function watchSignals(p) {
  p.term.parser.registerOscHandler(7501, (body) => { statusReport(p, body); return true; });
  // OSC 9 is "notify" (but "9;4;…" is a progress bar, not a message); OSC 777 is "notify;title;body".
  p.term.parser.registerOscHandler(9, (body) => { if (!/^4;/.test(body)) note(p, body); return true; });
  p.term.parser.registerOscHandler(777, (body) => {
    const [kind, ...rest] = body.split(';');
    if (kind === 'notify') note(p, rest.filter(Boolean).join(': '));
    return true;
  });
  p.term.onBell(() => note(p, ''));
}
// A bell or notification: "look at me", with an optional message. Ignored if you are already looking.
function note(p, text) {
  if (looking(p)) return;
  p.note = { text: String(text).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200) };
  renderStatus(p);
}
const looking = (p) => document.hasFocus() && p.tab === cur && cur.focused === p;

// What the pane's title bar says, most urgent first: a program blocked on you, then failed, done, working.
const URGENCY = { blocked: 4, error: 3, done: 2, working: 1, idle: 0 };
// Status's ledger (features/status): a task that asked for a report ended without one. Never shown as done.
const stoppedEarly = (p) => !!p.ledger && p.ledger.flag === 'stopped-early';
// Where a state comes from, in plain words.
const SAID = { agent: 'agent said', runcom: 'Runcom saw', guess: 'a guess', none: 'cannot tell' };
// { words, at (0: unknown) } for the state on show, or null without a ledger. A report or a bell that this window shows is
// its own source (the ledger may be a tick behind, and knows nothing of bells).
function stateSource(p, st = currentStatus(p)) {
  if (!p.ledger) return null;
  if (st && st.cls !== 'stopped') {
    if (st.label === '● wants you') return { words: SAID.runcom, at: 0 };
    return { words: SAID.agent, at: topRecord(p).at };
  }
  return { words: SAID[p.ledger.source] || SAID.none, at: p.ledger.at || 0 };
}
// The tile chip's tooltip: the reason, then "4m · agent said".
function chipTitle(p, st = currentStatus(p)) {
  if (!st) return '';
  const src = stateSource(p, st);
  return [st.text, src && [src.at ? ovAge(Date.now() - src.at) : '', src.words].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
}
function currentStatus(p) {
  let top = topRecord(p);
  if (stoppedEarly(p) && !(top && (top.state === 'blocked' || top.state === 'working'))) {
    const quiet = document.documentElement.classList.contains('tour-running');
    if (!quiet && !p.note) return { cls: 'stopped', label: '? stopped early?', text: p.ledger.why || '' };
    if (p.note || (top && top.state === 'done')) top = null; // a bell is shown; "done" never is
  }
  if (top && top.state !== 'idle') {
    const why = top.msg || top.title || '';
    if (top.state === 'blocked') return { cls: 'needs_input', label: '● needs you', text: why || top.kind || '' };
    if (top.state === 'error') return { cls: 'failed', label: '✗ error', text: why };
    if (top.state === 'done') return { cls: 'done', label: '✓ done', text: why };
    return { cls: 'working', label: top.progress !== undefined ? `… working ${top.progress}%` : '… working', text: why };
  }
  if (p.note) return { cls: 'needs_input', label: '● wants you', text: p.note.text };
  return null;
}
function topRecord(p) {
  let top = null;
  for (const r of p.records.values()) if (!top || URGENCY[r.state] > URGENCY[top.state] || (URGENCY[r.state] === URGENCY[top.state] && r.at > top.at)) top = r;
  return top;
}
function renderStatus(p) {
  // Tell the main process what the program last reported (idle included), each time it reports: `runcom wait` reads it.
  const top = topRecord(p);
  p.proto = top ? top.state : null;
  if (p.id && (top ? top.at : 0) !== p.protoAt) {
    p.protoAt = top ? top.at : 0;
    window.term.paneProto(p.id, top ? { state: top.state, text: top.msg || top.title || top.kind || '' } : null);
  }
  const st = currentStatus(p);
  const chip = p.el.querySelector('.status-chip');
  chip.className = `status-chip${st ? ` ${st.cls}` : ''}`;
  // the state and the reason in their own spans (.sc-label, .sc-sep, .sc-why), so an appearance can style them
  // apart; the text is unchanged ("● needs you · why") and Classic, which styles neither, looks the same.
  chip.replaceChildren(...(st ? [['sc-label', st.label], ...(st.text ? [['sc-sep', ' · '], ['sc-why', st.text]] : [])].map(([c, t]) => { const s = document.createElement('span'); s.className = c; s.textContent = t; return s; }) : []));
  chip.title = chipTitle(p, st);
  chip.onmouseenter = () => { chip.title = chipTitle(p); }; // the age in it, as of now
  const was = p.attn;
  p.attn = st && st.cls !== 'working' ? st.cls : null; // something to look at
  p.el.classList.toggle('needs-you', p.attn === 'needs_input');
  p.tab.el.classList.toggle('attention', p.tab.panes.some((x) => x.attn));
  // Tell the person once per change, and only if they aren't already looking at this pane.
  const key = st ? `${st.cls}|${st.text}` : '';
  // "Stopped early?" is said once per task, however often a bell or the tour covers it up in between.
  const stoppedTask = p.attn === 'stopped' ? p.ledger.taskAt || p.ledger.at || 1 : 0;
  if (p.attn && p.attn !== was && key !== p.notified && !(stoppedTask && stoppedTask === p.toldStopped) && !looking(p) && Date.now() - (p.notifiedAt || 0) > 2000 && p.id) {
    p.notified = key;
    p.notifiedAt = Date.now();
    const what = { needs_input: 'Needs you', done: 'Done', failed: 'Failed' }[p.attn];
    const where = p.where || `pane #${p.id}`;
    if (stoppedTask) p.toldStopped = stoppedTask;
    window.term.notify({ id: p.id, title: stoppedTask ? 'Stopped early?' : `${what}: ${where}`, body: stoppedTask ? [where, st.text].filter(Boolean).join(' · ') : st.text, silent: p.attn !== 'needs_input' });
  }
  if (!p.attn) p.notified = '';
  if (p.tab.zoomed) renderSide(p.tab);
  if (window.features) window.features._paneState(p); // modules (features/api.js)
  updateAttention();
}
// You typed in the pane: whatever it finished or rang about has been seen.
function acknowledge(p) {
  let changed = !!p.note;
  p.note = null;
  // Seen, so no longer "done" or "error" to shout about, but the program is still at rest: idle, not unknown.
  for (const r of p.records.values()) if (r.state === 'done' || r.state === 'error') { r.state = 'idle'; delete r.msg; delete r.title; r.at = Date.now(); changed = true; }
  if (changed) renderStatus(p);
}
// The list beside a zoomed pane: one row per other pane in the tab. Click a row to zoom that pane instead.
function renderSide(tab) {
  if (!tab || !tab.side) return;
  // Every pane of every tab and project, grouped project › tab, the zoomed pane's own tab first:
  // drawn by renderOverview (compact). Hidden while the Overview panel is open (style.css), which shows it all.
  const others = tab.zoomed ? allPanes().filter((p) => p !== tab.zoomed && p.id && p.alive) : [];
  tab.grid.classList.toggle('zoom-alone', !!tab.zoomed && !others.length);
  tab.side.innerHTML = '';
  if (!others.length) return;
  renderOverview(tab.side, { compact: true, home: tab, exclude: tab.zoomed });
}

// ⌘J: go to the next pane that has something for you, the ones blocked on you first.
function nextAttention() {
  const list = waitingPanes(); // the one rule: exactly the panes the counters count
  if (!list.length) return;
  const here = cur && cur.focused;
  const at = list.indexOf(here);
  // From a pane that is not waiting: the first waiting pane in the project you are in, else the first of all.
  const next = at >= 0 ? list[(at + 1) % list.length] : list.find((p) => p.tab.project === curProject) || list[0];
  if (next.tab !== cur) switchTab(next.tab);
  setFocus(next);
  next.term.focus();
  if (next === here && list.length === 1) { // nothing else to jump to: say so, and show which tile it is
    notice(`Pane #${next.id} is the one waiting for you, and you are in it`);
    next.el.classList.remove('pulse'); void next.el.offsetWidth; next.el.classList.add('pulse');
    setTimeout(() => next.el.classList.remove('pulse'), 900);
  }
}

// ================= Where each pane is: folder, branch, what's running =================
const PROJECTS = () => localStorage.getItem('projects.root') || `${HOME}/Projects`;
// "aria/reports" for a folder inside the projects folder, otherwise the last two parts of the path.
function prettyDir(dir) {
  const root = PROJECTS();
  if (dir === root) return tilde(dir);
  if (dir.startsWith(root + '/')) return dir.slice(root.length + 1);
  const t = tilde(dir);
  const parts = t.split('/');
  return parts.length > 3 ? '…/' + parts.slice(-2).join('/') : t;
}
const cmdName = (cmd) => { const w = (cmd || '').split(' ')[0]; return w.slice(w.lastIndexOf('/') + 1); };
function showWhere(p) {
  const i = p.info;
  const where = p.el.querySelector('.pane-where');
  p.where = i && i.cwd ? prettyDir(i.cwd) : '';
  where.textContent = p.where ? `${p.where}${i.branch ? `  ⎇ ${i.branch}` : ''}` : '';
  where.title = i && i.cwd ? i.cwd : '';
  // The program's own title if it set one; otherwise the name of what is running.
  p.el.querySelector('.pane-title').textContent = p.title || (i && i.busy ? cmdName(i.cmd) : 'zsh');
}
async function refreshInfo() {
  let info;
  try { info = await window.term.panesInfo(); } catch { return; }
  for (const p of allPanes()) {
    if (!p.id || !info[p.id]) continue;
    if (!p.info || !!p.info.busy !== !!info[p.id].busy) p.busySince = Date.now(); // time in state
    p.info = info[p.id];
    if (p.was && p.info.busy) setWas(p, '');
    if (p.info.busy) clearTyped(p); // run by `runcom key`, say
    // Back at the shell prompt: whatever was "working" or "blocked" is over.
    if (!p.info.busy) {
      let changed = false;
      for (const [k, r] of p.records) if (r.state === 'working' || r.state === 'blocked' || r.state === 'idle') { p.records.delete(k); changed = true; }
      if (changed) renderStatus(p);
    }
    showWhere(p);
  }
  tabs.forEach((t) => { if (t.zoomed) renderSide(t); });
  // A tab you haven't named takes the name of the project most of its panes are in.
  for (const t of tabs) {
    if (!t.auto) continue;
    const count = {};
    const pr = t.project;
    t.panes.forEach((p) => {
      const d = p.info && p.info.cwd;
      let n = '';
      if (d && pr && pr.root !== HOME && (d === pr.root || d.startsWith(pr.root + '/'))) n = d === pr.root ? folderName(pr.root) : d.slice(pr.root.length + 1).split('/')[0];
      else if (d && d.startsWith(PROJECTS() + '/')) n = d.slice(PROJECTS().length + 1).split('/')[0];
      if (n) count[n] = (count[n] || 0) + 1;
    });
    const best = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    if (best && cleanTabName(best) && cleanTabName(best) !== t.name) { t.name = cleanTabName(best); refreshTabLabels(); updateStatus(); }
  }
  saveSession();
  scheduleStrip(); // a shell started or finished a command: "working" in the status strip
}
setInterval(refreshInfo, 3000);

// ================= Session: reopen exactly where you left off =================
// Tabs, their names and layout, and each pane's folder and colour are saved as you work and restored on launch.
// Every window saves its own part of the session (main.js keeps one entry per window).
// A program that was running is not restarted: Runcom offers to type it back at the prompt (per pane, or all at once).
// Command lines that look like they carry a secret are not written to disk: only the program's name is kept.
const SECRETISH = [
  /pass(word|wd)?|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|auth|bearer|cookie/i,
  /(^|\s)(-H|--header)(\s|=|$)/, // any request header
  /\s-p\S/,                       // mysql -pSECRET
  /\s-u\s*\S+:\S/,                // curl -u user:pass
  /:\/\/[^\s/:@]+:[^\s/@]+@/,      // scheme://user:pass@host
];
function safeCmd(cmd) {
  cmd = String(cmd || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 2000);
  return SECRETISH.some((re) => re.test(cmd)) ? cmd.split(' ')[0] : cmd;
}
// The tabs stay one flat list (what 1.1 and 1.2 read); projects list which of them they hold (see main.js withProjects).
function snapshot() {
  const list = tabs.filter((t) => t.panes.length);
  const prs = projects.filter((pr) => list.some((t) => t.project === pr));
  return {
    v: 2,
    active: list.indexOf(cur),
    tabs: list.map((t) => ({
      name: t.name, auto: t.auto, cols: t.manualCols, focused: t.panes.indexOf(t.focused),
      panes: t.panes.map((p) => ({ jid: p.jid, cwd: (p.info && p.info.cwd) || p.startCwd || '', accent: p.accent, name: p.name || '', cmd: safeCmd(p.info && p.info.busy ? p.info.cmd : (p.was || '')) })),
    })),
    projects: prs.map((pr) => ({
      name: pr.name, root: pr.root, accent: pr.accent, uid: pr.uid,
      tabs: list.map((t, i) => (t.project === pr ? i : -1)).filter((i) => i >= 0), active: list.indexOf(pr.lastTab),
    })),
    activeProject: prs.indexOf(curProject),
  };
}
// A saved session, checked piece by piece: anything malformed is dropped rather than stopping the restore.
// Returns null when nothing usable is left, and the window then starts with a fresh tab.
function cleanSnapshot(snap) {
  if (!snap || typeof snap !== 'object' || !Array.isArray(snap.tabs)) return null;
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const int = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo && v <= hi ? v : dflt);
  const kept = []; // index in snap.tabs of each tab kept
  const out = snap.tabs.slice(0, 64).map((t, i) => [t, i]).filter(([t]) => t && typeof t === 'object' && Array.isArray(t.panes)).map(([t, i]) => ({ i,
    name: str(t.name, 200).replace(/[\x00-\x1f\x7f]/g, ' ').trim(), auto: !!t.auto, cols: int(t.cols, 0, 8, 0), focused: int(t.focused, 0, 63, 0),
    panes: t.panes.slice(0, 64).filter((p) => p && typeof p === 'object').map((p) => ({
      jid: /^[a-z0-9]{6,16}$/.test(p.jid || '') ? p.jid : '',
      cwd: str(p.cwd, 4096),
      accent: int(p.accent, 0, ACCENTS.length - 1, 0),
      name: /^[A-Za-z][A-Za-z0-9_.-]{0,23}$/.test(p.name) ? p.name : '',
      cmd: safeCmd(str(p.cmd, 4000)), // also cleans sessions saved by 1.1, which kept whole command lines
    })),
  })).filter((t) => t.panes.length);
  if (!out.length) return null;
  out.forEach((t) => kept.push(t.i));
  const at = (i) => kept.indexOf(i); // old index -> new index, or -1
  // Projects: each claims its tabs (a tab once); unclaimed tabs go to the first project; empty projects are dropped.
  const claimed = new Set();
  const projs = (Array.isArray(snap.projects) ? snap.projects.slice(0, 64) : []).filter((p) => p && typeof p === 'object').map((p) => {
    const own = (Array.isArray(p.tabs) ? p.tabs : []).map((i) => (Number.isInteger(i) ? at(i) : -1)).filter((i) => i >= 0 && !claimed.has(i) && claimed.add(i));
    return { name: str(p.name, 60).replace(/[\x00-\x1f\x7f]/g, ' ').trim(), root: str(p.root, 4096), accent: int(p.accent, 1, ACCENTS.length - 1, 0), uid: /^[0-9a-f]{32}$/.test(p.uid || '') ? p.uid : '', tabs: own, active: Number.isInteger(p.active) ? at(p.active) : -1 };
  }).filter((p) => p.tabs.length);
  const uids = projs.map((p) => p.uid); // one id on two projects is not believed for either
  projs.forEach((p) => { if (uids.indexOf(p.uid) !== uids.lastIndexOf(p.uid)) p.uid = ''; });
  const loose = out.map((_, i) => i).filter((i) => !claimed.has(i));
  // A project that is handed tabs it did not have is not the one the person switched to "don't ask" (trust.js): no id.
  if (loose.length) { if (projs.length) { projs[0].tabs.push(...loose); projs[0].uid = ''; } else projs.push({ name: '', root: '', accent: 0, tabs: loose, active: -1 }); }
  return { active: Math.max(0, at(int(snap.active, 0, 1e6, 0))), tabs: out, projects: projs, migrated: snap.migrated === true };
}
let savedSession = '';
function saveSession() {
  if (restoring || !tabs.length) return;
  const snap = JSON.stringify(snapshot());
  if (snap !== savedSession) { savedSession = snap; window.term.sessionSave(JSON.parse(snap)); }
}
let restoring = false;
async function restoreSession() {
  let snap = null;
  try { snap = cleanSnapshot(await window.term.sessionLoad()); } catch {}
  if (!snap) return false;
  restoring = true;
  const tourDir = localStorage.getItem('tour.dir'); // set while a tour was showing; used for this restore only
  localStorage.removeItem('tour.dir');
  const prevRun = await window.term.journalPrevious().catch(() => null); // where things were (journal.js), by pane jid
  if (prevRun) journalInfo = { closed: prevRun.closed, savedAt: prevRun.savedAt };
  const jidMap = {}; // jid -> pane id now
  try {
    const made = []; // tab index in the snapshot -> the tab
    for (const sp of snap.projects) {
      const firstCwd = (snap.tabs[sp.tabs[0]].panes[0] || {}).cwd;
      const pr = addProject({ name: sp.name, root: sp.root || firstCwd || HOME, accent: sp.accent || undefined, uid: sp.uid });
      for (const ti of sp.tabs) {
        const t = snap.tabs[ti];
        const tab = await addTab(0, t.auto ? undefined : t.name, undefined, pr);
        if (t.auto && t.name) tab.name = t.name;
        tab.manualCols = t.cols;
        for (const p of t.panes) {
          // What was running is offered back (a chip on the pane, one bar for all of them), never typed or started for you.
          // The pane keeps its journal id and, if it can, its old pane number: a brief that said "report to #3" stays right.
          // (The tour was still showing in this folder when Runcom closed: its practice agents are not offered back.)
          const midTour = !!p.cwd && p.cwd === tourDir;
          if (midTour && p.jid) window.term.journalDismiss(p.jid);
          const before = !midTour && p.jid && prevRun && prevRun.panes[p.jid];
          const resume = before && before.resume && before.resume.typed ? before.resume : null;
          const np = await addPane(tab, p.cwd || undefined, { accent: p.accent, name: p.name, was: resume || midTour ? '' : p.cmd, jid: p.jid, wantId: before && before.id ? before.id : undefined, resume });
          if (np && np.jid && np.id) jidMap[np.jid] = np.id;
        }
        const f = tab.panes[t.focused] || tab.panes[0];
        if (f) setFocus(f);
        layout(tab);
        made[ti] = tab;
      }
      pr.lastTab = made[sp.active] || made[sp.tabs[0]];
    }
    switchTab(made[snap.active] || tabs[0]);
    // First launch after the upgrade from 1.1/1.2 (UX §4): say where the tabs went, if they went to several projects.
    if (snap.migrated && projects.length > 1) setTimeout(() => notice(`Your ${plural(tabs.length, 'tab')} are now in ${projects.length} projects: ${projects.map((p) => p.name).join(', ')}. Click the name at the top left to switch.`, false, 12000), 800);
    refreshTabLabels();
  } finally { restoring = false; window.term.journalRestored(jidMap); showRestoreBar(); }
  setTimeout(refreshInfo, 600);
  return tabs.length > 0;
}
window.addEventListener('beforeunload', saveSession);

// ================= Asking before closing something that is running =================
// What is running is looked up afresh first: the 3-second poll may not have seen a program started a moment ago.
async function askClosePane(p) {
  if (!p) return;
  await refreshInfo();
  if (p.info && p.info.busy) {
    const ok = await window.term.confirm({
      message: `Close this pane?`, button: 'Close Pane',
      detail: `${cmdName(p.info.cmd) || 'A program'} is still running${p.where ? ` in ${p.where}` : ''}. Closing the pane ends it.`,
    });
    if (!ok) return;
  }
  closePane(p);
}
async function askCloseTab(tab) {
  if (!tab) return;
  await refreshInfo();
  const busy = tab.panes.filter((p) => p.info && p.info.busy);
  if (busy.length) {
    const ok = await window.term.confirm({
      message: `Close the tab "${tab.name}"?`, button: 'Close Tab',
      detail: `${busy.length === 1 ? 'One pane is' : `${busy.length} panes are`} still running something (${[...new Set(busy.map((p) => cmdName(p.info.cmd)))].join(', ')}). Closing the tab ends ${busy.length === 1 ? 'it' : 'them'}.`,
    });
    if (!ok) return;
  }
  closeTab(tab);
}

// ================= Projects: one level above tabs =================
// A project is a named workspace tied to a root folder, with its own tabs, colour and tab order. A window shows one
// project at a time; shells in the others keep running, exactly like background tabs. A chip in place of the wordmark ("● webshop ▾") opens the switcher list; an
// "elsewhere" pill counts panes in other projects that need you; the toolbar counter counts the whole window.
const TAB_DRAG = 'application/x-gridterm-tab'; // a tab being dragged (its id), e.g. onto a project
const ACCENT_NAMES = ['', 'neon', 'cyan', 'purple', 'yellow', 'red', 'blue', 'pink'];
const brandEl = document.querySelector('#toolbar .brand');
brandEl.classList.add('with-projects');
const pjChip = document.createElement('button');
pjChip.id = 'pj-chip';
pjChip.setAttribute('aria-haspopup', 'listbox');
pjChip.innerHTML = '<span class="pj-dot"></span><span class="pj-name"></span><span class="pj-caret">▾</span>';
const pjElsewhere = document.createElement('button');
pjElsewhere.id = 'pj-elsewhere';
pjElsewhere.hidden = true;
brandEl.prepend(pjChip);
pjChip.after(pjElsewhere);
const pjAttn = document.createElement('button');
pjAttn.id = 'pj-attn';
pjAttn.hidden = true;
pjAttn.title = 'Go to the next pane waiting for you (⌘J)';
document.getElementById('btn-open').before(pjAttn);
pjChip.addEventListener('click', () => toggleSwitcher());
pjChip.addEventListener('dblclick', () => { closeSwitcher(); renameProject(curProject); });
pjChip.addEventListener('contextmenu', (e) => { e.preventDefault(); projectMenu(curProject); });
pjElsewhere.addEventListener('click', () => toggleSwitcher());
pjAttn.addEventListener('click', () => nextAttention());

// ================= Status at a glance: the project strip =================
// A thin row under the toolbar, only while two or more projects are open: one chip per project (colour dot, name, and what
// is going on in it: working, need you, done, failed; zeros hidden), the current one marked, and at the right end the most
// urgent thing in the window, in words. It reads the states the window already holds (the same as the Overview), never a
// pane's content, and redraws when a state changes (at most 4 times a second): nothing is polled for it.
// Click a chip: that project, with the Overview open on it. Click the urgent item: that pane, zoomed.
var pjStrip = document.createElement('div');
pjStrip.id = 'pj-strip';
pjStrip.hidden = true;
pjStrip.setAttribute('role', 'group');
pjStrip.setAttribute('aria-label', 'Status of every project');
document.getElementById('toolbar').after(pjStrip);
var stripTimer = null;
function scheduleStrip() {
  if (stripTimer) return;
  stripTimer = setTimeout(() => { stripTimer = null; renderStrip(); }, 250);
}
// The numbers per project: { pr, waiting, needs, failed, working, done }. "waiting" is the one rule (isWaiting, with needs and
// failed as its two parts); working counts what the Overview's Working filter counts; done is "ready to review" (done and not
// yet looked at).
function stripCounts() {
  const by = new Map(projects.map((pr) => [pr, { pr, waiting: 0, needs: 0, failed: 0, working: 0, done: 0 }]));
  for (const p of allPanes()) {
    if (!p.id || !p.alive) continue;
    const c = by.get(p.tab.project);
    if (!c) continue;
    if (isWaiting(p)) { c.waiting++; if (p.attn === 'failed') c.failed++; else c.needs++; continue; }
    if (p.attn === 'done') { c.done++; continue; }
    const { kind } = ovKind(p);
    if (kind === 'working' || kind === 'running') c.working++;
  }
  return [...by.values()];
}
// The one most urgent item: the project with the most panes waiting for you (more that need you before more that failed).
function stripUrgent(list) {
  const top = list.filter((c) => c.waiting).sort((a, b) => b.waiting - a.waiting || b.needs - a.needs || projects.indexOf(a.pr) - projects.indexOf(b.pr))[0];
  return top ? { c: top, kind: top.needs ? 'needs' : 'error', n: top.waiting, text: `${top.pr.name}: ${top.waiting} waiting` } : null;
}
// The pane to go to for it: of that project's waiting panes, the one that needs you first, and the one waiting longest.
function stripUrgentPane(u) {
  const rows = allPanes().filter((p) => isWaiting(p) && p.tab.project === u.c.pr).map(overviewRow);
  rows.sort((a, b) => ((a.p.attn === 'failed') - (b.p.attn === 'failed')) || ((a.since || Infinity) - (b.since || Infinity)));
  return rows[0] && rows[0].p;
}
function renderStrip() {
  if (!pjStrip) return;
  const multi = projects.length > 1;
  pjStrip.hidden = !multi;
  document.body.classList.toggle('has-strip', multi);
  if (!multi) { pjStrip.replaceChildren(); return; }
  const list = stripCounts();
  const el = (tag, cls, text) => { const d = document.createElement(tag); if (cls) d.className = cls; if (text != null) d.textContent = text; return d; };
  const chips = list.map((c) => {
    const b = el('button', `pj-sc${c.pr === curProject ? ' current' : ''}${c.waiting ? ' has-need' : ''}${c.failed ? ' has-fail' : ''}`);
    b.dataset.project = c.pr.id;
    b.style.setProperty('--accent', ACCENTS[c.pr.accent] || 'var(--neon)');
    if (c.pr === curProject) b.setAttribute('aria-current', 'true');
    b.append(el('span', 'pj-dot'), el('span', 'sc-name', c.pr.name));
    const said = [];
    if (c.waiting) { b.append(el('span', 'sc-n c-need', `● ${waitingText({ total: c.waiting, failed: c.failed })}`)); said.push(`${c.waiting} waiting for you (${waitingWords({ needs: c.needs, failed: c.failed })})`); }
    if (c.working) { b.append(el('span', 'sc-n c-work', `▶ ${c.working} work`)); said.push(`${c.working} working`); }
    if (c.done) { b.append(el('span', 'sc-n c-done', `✓ ${c.done} done`)); said.push(`${c.done} done, ready to review`); }
    b.title = `${c.pr.name}${c.pr === curProject ? ' (showing)' : ''}: ${said.join(', ') || 'nothing running or waiting'}. Click: go to this project and list its panes in the Overview.`;
    b.setAttribute('aria-label', `${c.pr.name}${c.pr === curProject ? ', showing' : ''}: ${said.join(', ') || 'nothing running or waiting'}`);
    b.addEventListener('click', () => showProjectInOverview(c.pr));
    return b;
  });
  const u = stripUrgent(list);
  const children = [...chips, el('span', 'sc-fill')];
  if (u) {
    const b = el('button', 'sc-urgent u-need', `● ${u.text}`);
    b.title = `${u.text} for you (${waitingWords({ needs: u.c.needs, failed: u.c.failed })}). Click: go to the one that needs you first, zoomed.`;
    b.addEventListener('click', () => { const p = stripUrgentPane(u); if (p) goPane(p, { zoom: true }); });
    children.push(b);
  }
  pjStrip.replaceChildren(...children);
  if (cur) requestAnimationFrame(() => cur.panes.forEach(safeFit)); // the row came or went: the panes re-fit
}
// Click on a project's chip: switch to it and open the Overview showing only its panes.
function showProjectInOverview(pr) {
  if (!pr || !projects.includes(pr)) return;
  if (pr !== curProject) switchProject(pr);
  ovState.project = pr;
  ovState.filter = 'all';
  ovState.query = '';
  ovSearch.value = '';
  ovState.sel = 0;
  setOverview(true);
  renderPanel();
}
// Dragging a tab or a pane over the chip opens the switcher list after 400 ms (spring-loaded); its rows take the drop.
let springTimer = null;
pjChip.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes(TAB_DRAG) && !e.dataTransfer.types.includes(PANE_DRAG)) return;
  e.preventDefault();
  pjChip.classList.add('pane-drop');
  if (!springTimer && !switcher) springTimer = setTimeout(() => { springTimer = null; openSwitcher({ dragging: e.dataTransfer.types.includes(TAB_DRAG) ? 'tab' : 'pane' }); }, 400);
});
pjChip.addEventListener('dragleave', () => { pjChip.classList.remove('pane-drop'); clearTimeout(springTimer); springTimer = null; });

function projectTabs(pr) { return tabs.filter((t) => t.project === pr); }
const folderName = (p) => (!p || p === HOME ? 'Home' : p.replace(/\/+$/, '').split('/').pop() || p);
function uniqueProjectName(name, except) {
  const base = String(name || '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24) || 'project';
  let n = base;
  for (let i = 2; projects.some((x) => x !== except && x.name === n); i++) n = `${base.slice(0, 21)} ${i}`;
  return n;
}
// The first colour no open project uses; after seven, colours repeat in order.
const freeAccent = () => [1, 2, 3, 4, 5, 6, 7].find((i) => !projects.some((p) => p.accent === i)) || (projects.length % 7) + 1;
const newProjectUid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
// uid: who this project is, for the person's "don't ask" switch (trust.js). Only a restored session passes one in: a
// project opened, made or recreated gets a new one.
function addProject({ name, root, accent, uid } = {}) {
  const pr = { id: ++projectCounter, root: root || HOME, lastTab: null };
  pr.uid = uid && !projects.some((x) => x.uid === uid) ? uid : newProjectUid();
  pr.accent = Number.isInteger(accent) && accent > 0 && accent < ACCENTS.length ? accent : freeAccent();
  pr.name = uniqueProjectName(name || folderName(pr.root));
  projects.push(pr);
  renderProjects();
  return pr;
}
const shownTab = (pr) => (pr.lastTab && pr.lastTab.project === pr && tabs.includes(pr.lastTab) ? pr.lastTab : projectTabs(pr)[0]);
function removeProject(pr) {
  const i = projects.indexOf(pr);
  if (i < 0) return;
  projects.splice(i, 1);
  if (curProject === pr) curProject = null;
  renderProjects();
}
function switchProject(pr) { const t = pr && shownTab(pr); if (t) switchTab(t); }
function cycleProject(delta) {
  if (projects.length < 2) return;
  const i = projects.indexOf(curProject);
  switchProject(projects[(i + delta + projects.length) % projects.length]);
}

// The chip, the toolbar's colour line (only with two or more projects), the window title, the counters.
function renderProjects() {
  if (!curProject) return;
  pjChip.querySelector('.pj-name').textContent = curProject.name;
  pjChip.title = `${curProject.name} · ${tilde(curProject.root)} · ${plural(projectTabs(curProject).length, 'tab')}`;
  pjChip.style.setProperty('--accent', ACCENTS[curProject.accent] || 'var(--neon)');
  const tb = document.getElementById('toolbar');
  tb.classList.toggle('multi', projects.length > 1);
  tb.style.setProperty('--pj-accent', ACCENTS[curProject.accent] || 'var(--neon)');
  document.title = `${curProject.name} — Runcom${new URLSearchParams(location.search).get('dev') === '1' ? ' (dev)' : ''}`;
  updateAttention();
}

function renameProject(pr = curProject) {
  if (!pr) return;
  if (pr !== curProject) switchProject(pr);
  const nameEl = pjChip.querySelector('.pj-name');
  const input = document.createElement('input');
  input.className = 'pj-rename';
  input.value = pr.name;
  input.maxLength = 24;
  input.spellcheck = false;
  nameEl.replaceWith(input);
  input.focus(); input.select();
  const done = (save) => {
    if (!input.isConnected) return;
    const v = input.value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    if (save && v && v !== pr.name) pr.name = uniqueProjectName(v, pr);
    input.replaceWith(nameEl);
    renderProjects();
    updateStatus();
    saveSession();
    cur && cur.focused && cur.focused.term.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') done(true);
    if (e.key === 'Escape') done(false);
    e.stopPropagation();
  });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('blur', () => done(true));
}

function setProjectAccent(pr, i) {
  if (!pr || !(i >= 1 && i <= 7)) return;
  pr.accent = i;
  renderProjects();
  if (switcher) renderSwitcher();
  saveSession();
}

// The chip's right-click menu (UX §8).
async function projectMenu(pr = curProject) {
  if (!pr) return;
  const setup = window.features?.use('setup'); // "Set up for agents": the offer, or ✓
  const item = setup ? await setup.menuItem(pr.root).catch(() => null) : null;
  const pick = await window.term.menu([
    ...(item ? [item, { type: 'separator' }] : []),
    { id: 'rename', label: 'Rename Project…' },
    { label: 'Colour', submenu: ACCENT_NAMES.slice(1).map((n, i) => ({ id: `accent:${i + 1}`, label: n, checked: pr.accent === i + 1 })) },
    { id: 'save', label: 'Save Project As…' },
    { type: 'separator' },
    { id: 'close', label: 'Close Project…' },
    { id: 'close-others', label: 'Close Other Projects…', enabled: projects.length > 1 },
    { type: 'separator' },
    { id: '', label: `${pr.name} · ${tilde(pr.root)} · ${plural(projectTabs(pr).length, 'tab')}`, enabled: false },
  ]);
  if (!pick || !projects.includes(pr)) return;
  if (pick === 'setup') setup.open(pr.root);
  else if (pick === 'rename') renameProject(pr);
  else if (pick.startsWith('accent:')) setProjectAccent(pr, Number(pick.slice(7)));
  else if (pick === 'save') saveProjectAs(pr);
  else if (pick === 'close') askCloseProject(pr);
  else if (pick === 'close-others') askCloseOtherProjects(pr);
}

// ---- The switcher list (click the chip): the window's projects, New Project…, Open Saved Project… ----
let switcher = null; // { el, sel, dragging }
function toggleSwitcher() { if (switcher) closeSwitcher(); else openSwitcher(); }
function closeSwitcher() {
  if (!switcher) return;
  switcher.el.remove();
  switcher = null;
  document.removeEventListener('mousedown', switcherOutside, true);
  cur && cur.focused && cur.focused.term.focus();
}
function switcherOutside(e) { if (switcher && !switcher.el.contains(e.target) && !pjChip.contains(e.target) && !pjElsewhere.contains(e.target)) closeSwitcher(); }
function openSwitcher({ dragging = null } = {}) {
  closeLauncher();
  if (switcher) { switcher.dragging = dragging; renderSwitcher(); return; }
  const el = document.createElement('div');
  el.id = 'pj-pop';
  el.setAttribute('role', 'listbox');
  el.tabIndex = -1;
  const r = pjChip.getBoundingClientRect();
  el.style.left = `${Math.max(8, r.left)}px`;
  el.style.top = `${r.bottom + 4}px`;
  document.body.appendChild(el);
  switcher = { el, sel: Math.max(0, projects.indexOf(curProject)), dragging };
  renderSwitcher();
  el.addEventListener('keydown', (e) => {
    const rows = [...el.querySelectorAll('.pj-row')];
    if (e.key === 'ArrowDown') { switcher.sel = Math.min(switcher.sel + 1, rows.length - 1); renderSwitcher(); }
    else if (e.key === 'ArrowUp') { switcher.sel = Math.max(switcher.sel - 1, 0); renderSwitcher(); }
    else if (e.key === 'Enter') { if (rows[switcher.sel]) rows[switcher.sel].click(); }
    else if (e.key === 'Escape') closeSwitcher();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener('mousedown', switcherOutside, true);
  el.focus();
}
function renderSwitcher() {
  if (!switcher) return;
  const { el } = switcher;
  el.replaceChildren();
  const div = (cls, text) => { const d = document.createElement('div'); d.className = cls; if (text != null) d.textContent = text; return d; };
  el.append(div('pj-head', 'PROJECTS IN THIS WINDOW'));
  const rows = [];
  projects.forEach((pr, i) => {
    const c = projectCounts(pr);
    const row = div(`pj-row${pr === curProject ? ' current' : ''}`);
    row.setAttribute('role', 'option');
    row.style.setProperty('--accent', ACCENTS[pr.accent] || 'var(--neon)');
    const driven = drivenFromElsewhere(pr);
    row.append(div('pj-dot'), div('pj-rname', pr.name + (driven ? ' ⌁' : '')), div('pj-root', tilde(pr.root)), div('pj-tabs', plural(projectTabs(pr).length, 'tab')),
      div('pj-need', c.total ? `● ${waitingText(c)}` : ''), div('pj-err', ''), div('pj-key', i < 8 ? `⌥⌘${i + 1}` : i === projects.length - 1 ? '⌥⌘9' : ''), div('pj-check', pr === curProject ? '✓' : ''));
    if (driven) row.title = `Pane #${driven.from} in ${driven.project} is driving panes here`;
    row.addEventListener('click', () => { closeSwitcher(); switchProject(pr); });
    dropTarget(row, {
      tab: (t) => { closeSwitcher(); moveTabToProject(t, pr, { follow: true, say: true }); },
      pane: (p) => { closeSwitcher(); movePane(p, shownTab(pr), { follow: true }); },
      hover: () => switchProject(pr), // hovering with a pane shows that project's tabs, so the pane can be dropped on one
    });
    rows.push(row);
    el.append(row);
  });
  if (projects.length === 1) el.append(div('pj-note', 'Projects you open with ⌘P appear here, so you can switch between them.'));
  el.append(div('pj-sep'));
  const add = div('pj-row pj-action', switcher.dragging === 'tab' ? '+ New Project from This Tab' : '+ New Project…');
  add.addEventListener('click', () => { closeSwitcher(); newProjectDialog(); });
  dropTarget(add, { tab: (t) => { closeSwitcher(); newProjectFromTab(t); } });
  const open = div('pj-row pj-action', '▤ Open Saved Project…');
  open.addEventListener('click', () => { closeSwitcher(); openLauncher({ savedOnly: 'projects' }); });
  el.append(add, open, div('pj-hint', '↑↓ move · ↵ switch · esc close'));
  [...el.querySelectorAll('.pj-row')].forEach((r, i) => r.classList.toggle('sel', i === switcher.sel));
}
// Rows of the switcher take dropped tabs and panes; hover (with a pane) runs after 400 ms.
function dropTarget(row, { tab, pane, hover }) {
  let t = null;
  row.addEventListener('dragover', (e) => {
    const ty = e.dataTransfer.types;
    if (!(tab && ty.includes(TAB_DRAG)) && !(pane && ty.includes(PANE_DRAG))) return;
    e.preventDefault();
    row.classList.add('pane-drop');
    if (hover && (ty.includes(PANE_DRAG) || ty.includes(TAB_DRAG)) && !t) t = setTimeout(hover, 400); // tabs too
  });
  row.addEventListener('dragleave', () => { row.classList.remove('pane-drop'); clearTimeout(t); t = null; });
  row.addEventListener('drop', (e) => {
    row.classList.remove('pane-drop');
    clearTimeout(t); t = null;
    document.body.classList.remove('pane-dragging', 'tab-dragging');
    const dt = tabs.find((x) => x.id === Number(e.dataTransfer.getData(TAB_DRAG)));
    const dp = byId.get(Number(e.dataTransfer.getData(PANE_DRAG)));
    if (dt && tab) { e.preventDefault(); e.stopPropagation(); tab(dt); }
    else if (dp && dp.alive && pane) { e.preventDefault(); e.stopPropagation(); pane(dp); }
  });
}
// A project with a pane driven by a pane of another project: { from, project } (the switcher shows ⌁).
function drivenFromElsewhere(pr) {
  for (const p of allPanes()) {
    if (p.tab.project !== pr || !p.drivenBy) continue;
    const d = byId.get(p.drivenBy);
    if (d && d.alive && d.tab.project !== pr) return { from: d.id, project: d.tab.project.name };
  }
  return null;
}

// Project › New Project…: pick a folder, then as ⌘P on it (UX §3.2).
async function newProjectDialog() {
  const dir = await window.term.pickFolder();
  if (dir) await openProjectAt(dir);
}
// A new project holding this tab, rooted at the tab's folder (drag onto "New Project from This Tab", or the tab menu).
function newProjectFromTab(tab) {
  const p0 = tab.panes[0];
  const root = (p0 && ((p0.info && p0.info.cwd) || p0.startCwd)) || HOME;
  moveTabToProject(tab, addProject({ root }), { follow: true, say: true });
  window.features?._projectOpened(root);
}

// Close every tab of a project, after one question if something is running in any of them (UX §3.7). Closing the
// window's only project closes the window, as closing its last tab does; the session keeps it.
async function askCloseProject(pr = curProject) {
  if (!pr || !projects.includes(pr)) return;
  await refreshInfo();
  const ts = projectTabs(pr);
  const busy = ts.flatMap((t) => t.panes.filter((p) => p.info && p.info.busy));
  if (busy.length) {
    const ok = await window.term.confirm({
      message: `Close the project "${pr.name}"?`, button: 'Close Project',
      detail: `${busy.length === 1 ? 'One pane is' : `${busy.length} panes are`} still running something (${[...new Set(busy.map((p) => cmdName(p.info.cmd)))].join(', ')}). `
        + `Closing the project ends ${busy.length === 1 ? 'it' : 'them'} and closes its ${plural(ts.length, 'tab')}. To reopen this layout later, choose Save Project As… first.`,
    });
    if (!ok) return;
  }
  closeProject(pr);
}
function closeProject(pr) {
  // the window shows the next project in the order (or the previous one, if this was the last)
  const i = projects.indexOf(pr);
  const next = projects[i + 1] || projects[i - 1];
  if (next) switchProject(next);
  const name = pr.name;
  projectTabs(pr).forEach((t) => { if (tabs.includes(t)) closeTab(t); });
  if (tabs.length) { notice(`Closed "${name}".`); saveSession(); }
}
async function askCloseOtherProjects(keep = curProject) {
  const others = projects.filter((pr) => pr !== keep);
  if (!keep || !others.length) return;
  await refreshInfo();
  const busy = others.flatMap((pr) => projectTabs(pr).flatMap((t) => t.panes.filter((p) => p.info && p.info.busy)));
  if (busy.length) {
    const ok = await window.term.confirm({
      message: others.length === 1 ? `Close the project "${others[0].name}"?` : `Close the ${others.length} other projects?`, button: others.length === 1 ? 'Close Project' : 'Close Projects',
      detail: `${busy.length === 1 ? 'One pane is' : `${busy.length} panes are`} still running something (${[...new Set(busy.map((p) => cmdName(p.info.cmd)))].join(', ')}). Closing ends ${busy.length === 1 ? 'it' : 'them'}.`,
    });
    if (!ok) return;
  }
  switchProject(keep);
  others.forEach((pr) => projectTabs(pr).forEach((t) => { if (tabs.includes(t)) closeTab(t); }));
  saveSession();
}

// Move a tab, with all its panes running on, into another project; it goes to the end of that project's tab bar.
// A project left without tabs closes. follow: the view goes with it (drag, menu); say: tell the person (UX §8).
function moveTabToProject(tab, pr, { follow = false, say = false, at } = {}) {
  const from = tab && tab.project;
  if (!tab || !pr || from === pr || !tabs.includes(tab) || !projects.includes(pr)) return false;
  const step = { kind: 'tab', tabId: tab.id, from: { project: projectPlace(from), at: projectTabs(from).indexOf(tab) }, to: { project: projectPlace(pr), at: Number.isInteger(at) ? at : projectTabs(pr).length } };
  tab.project = pr;
  placeTabAt(tab, step.to.at);
  const emptied = !projectTabs(from).length;
  if (emptied) removeProject(from);
  else if (from.lastTab === tab) from.lastTab = projectTabs(from)[0];
  if (follow || cur === tab) switchTab(tab); // the tab showing moves: the window follows it
  else if (!pr.lastTab) pr.lastTab = tab;
  refreshTabLabels();
  updateStatus();
  saveSession();
  recordMove(step, `Moved "${tab.name}" to "${pr.name}".${emptied ? ` "${from.name}" had no other tabs, so it closed.` : ''}`, say);
  return true;
}
// A tab can be dragged onto the chip, then onto a project in the switcher (not while it is being renamed).
function tabDragging(tab) {
  tab.el.addEventListener('mousedown', (e) => { tab.el.draggable = !e.target.closest('input'); });
  tab.el.addEventListener('dragstart', (e) => {
    if (e.target !== tab.el) return;
    e.dataTransfer.setData(TAB_DRAG, String(tab.id));
    e.dataTransfer.effectAllowed = 'move';
    document.body.classList.add('tab-dragging');
  });
  tab.el.addEventListener('dragend', () => document.body.classList.remove('tab-dragging'));
}

// ---- Attention roll-up (UX §5) ----
// THE ONE RULE for "waiting for you". A pane is waiting for you when its program says it needs you (blocked on a question or
// permission, or a note "wants you") or it has failed, and you have not yet looked at it (p.attn is cleared when you do, or with
// "Mark seen"). Not counted: panes that are working, panes that are done (those are "ready to review", with their own quiet
// "✓ done" count and no claim on you), and unread messages (the inbox is the agents' mail, not a pane's state). It counts the
// panes of THIS window only, in every project and tab of it: another window shows its own number (there is no cross-window one).
// Every number in the window comes from here: the toolbar pill, the strip chips and its urgent item, the tab counts, the project
// rows, the Overview's Waiting filter and ⌘J (which visits exactly these panes). A second number always says what it is in
// words: "(2 failed)" is part of the "5 waiting", never an addition.
const isWaiting = (p) => !!p && !!p.id && p.alive !== false && (p.attn === 'needs_input' || p.attn === 'failed');
// { needs, failed, total } for some panes (default: every pane of the window)
function waitingCounts(ps = allPanes()) {
  const w = ps.filter(isWaiting);
  const failed = w.filter((p) => p.attn === 'failed').length;
  return { needs: w.length - failed, failed, total: w.length };
}
// "5 waiting" or "5 waiting (2 failed)"
const waitingText = (c) => `${c.total} waiting${c.failed ? ` (${c.failed} failed)` : ''}`;
// "3 need you, 2 failed" for tooltips and screen readers
const waitingWords = (c) => [c.needs ? `${c.needs} need${c.needs === 1 ? 's' : ''} you` : '', c.failed ? `${c.failed} failed` : ''].filter(Boolean).join(', ');
// The panes ⌘J visits, in a FIXED order (so that pressing it again walks the whole list and comes round): needs you before
// failed, then projects in switcher order, then pane number. Where you are does not change the order.
function waitingPanes() {
  const order = { needs_input: 0, failed: 1 };
  return allPanes().filter(isWaiting).sort((a, b) => (order[a.attn] - order[b.attn]) || (projects.indexOf(a.tab.project) - projects.indexOf(b.tab.project)) || a.id - b.id);
}
function projectCounts(pr) {
  const c = waitingCounts(allPanes().filter((p) => p.tab.project === pr));
  return { needs: c.needs, errors: c.failed, failed: c.failed, total: c.total };
}
function updateAttention() {
  const all = waitingCounts();
  const away = [];
  for (const pr of projects) {
    const c = projectCounts(pr);
    if (pr !== curProject && c.total) away.push([pr.name, c.total]);
  }
  scheduleStrip();
  pjAttn.hidden = !all.total;
  pjAttn.innerHTML = '';
  pjAttn.append(`● ${waitingText(all)} `, Object.assign(document.createElement('kbd'), { textContent: '⌘J' }));
  pjAttn.title = `${all.total === 1 ? 'One pane is' : `${all.total} panes are`} waiting for you (${waitingWords(all)}). ⌘J goes to the next one · ⌥-click: the Overview, filtered to Waiting`;
  const n = away.reduce((a, [, k]) => a + k, 0);
  pjElsewhere.hidden = !n;
  pjElsewhere.textContent = `● ${n} waiting elsewhere`;
  pjElsewhere.title = `${n === 1 ? 'One pane' : `${n} panes`} in other projects ${n === 1 ? 'is' : 'are'} waiting for you: ${away.map(([name, k]) => `${name} (${k})`).join(', ')}`;
  if (curProject) pjChip.setAttribute('aria-label', `Project ${curProject.name}, ${plural(projectTabs(curProject).length, 'tab')}.${n ? ` ${pjElsewhere.title}.` : ''}`);
  if (switcher) renderSwitcher();
  scheduleOverview();
}

// ---- Open Project (⌘P) on a folder (UX §3.1) ----
// ↵: the root of an open project → show it; inside an open project → show it, with a new pane in its tab showing, in
// that folder; anywhere else → a new project there (one tab, one pane). ⇧↵ (newTab): a new tab in the folder's project.
async function openProjectAt(dir, { newTab = false } = {}) {
  const exact = projects.find((pr) => pr.root === dir);
  const inside = exact || projects.filter((pr) => pr.root !== HOME && dir.startsWith(pr.root + '/')).sort((a, b) => b.root.length - a.root.length)[0];
  if (inside) {
    switchProject(inside);
    if (newTab) await addTab(1, undefined, dir, inside);
    else if (!exact) await addPane(shownTab(inside), dir);
  } else {
    const pr = addProject({ root: dir });
    await addTab(1, undefined, dir, pr);
    if (projects.length > 1 && !localStorage.getItem('projects.introduced')) {
      localStorage.setItem('projects.introduced', '1');
      const other = projects.find((x) => x !== pr);
      notice(`"${pr.name}" opened as a new project. Your other work is still in "${other.name}": click the name at the top left to switch.`, false, 9000);
    } else notice(`Opened "${pr.name}" as a new project.`);
    window.features?._projectOpened(dir);
  }
  saveSession();
  setTimeout(refreshInfo, 500);
}

// ---- Saved projects: root, colour, tab order, and each tab as a saved-tab setup (UX §3.8) ----
function projectSetup(pr) {
  return { root: pr.root, accent: pr.accent, tabs: projectTabs(pr).map((t) => ({ name: t.name, ...tabSetup(t) })) };
}
async function saveProjectAs(pr = curProject) {
  if (!pr) return;
  const name = await askText({ placeholder: 'Save this project as…  (a name for its layout)', initial: pr.name,
    hint: '<b>↵</b> save &nbsp; <b>esc</b> cancel &nbsp; · its tabs, with their folders, names, colours and commands (typed on reopen, never run)' });
  if (!name || !projects.includes(pr)) return;
  await refreshInfo();
  let res = await window.term.savedProjectPut(name, projectSetup(pr), false);
  if (res && res.exists) {
    const ok = await window.term.confirm({ message: `Replace the saved project "${res.name}"?`, detail: 'A saved project with this name already exists. Replacing it can\'t be undone.', button: 'Replace' });
    if (!ok) return;
    res = await window.term.savedProjectPut(name, projectSetup(pr), true);
  }
  const panesN = projectTabs(pr).reduce((k, t) => k + t.panes.length, 0);
  notice(res && res.ok ? `Saved project "${res.name}" (${plural(res.tabs, 'tab')}, ${plural(panesN, 'pane')}).` : `⚠ Could not save the project: ${(res && res.error) || 'unknown error'}`, !(res && res.ok));
}
// Open a saved project as a new project and show it. If a project with that root is open, the person chooses
// (askOpen; the CLI doesn't ask). A root folder that no longer exists falls back to Home.
async function openSavedProject(name, { follow = true, askOpen = true } = {}) {
  const res = await window.term.savedProjectGet(name);
  if (!res || !res.ok) throw new Error((res && res.error) || `there is no saved project named "${name}"`);
  const setup = res.setup;
  const open = projects.find((pr) => pr.root === setup.root);
  if (open && askOpen) {
    const again = await window.term.confirm({ message: `"${setup.name}" is already open. Open the saved layout as a second project?`, button: 'Open Anyway', cancel: 'Switch to It' });
    if (!again) { switchProject(open); return open; }
  }
  const exists = setup.root ? (await window.term.list(setup.root, false)).ok : false;
  const before = cur;
  const pr = addProject({ name: setup.name, root: exists ? setup.root : HOME, accent: setup.accent });
  for (const t of setup.tabs) await fillTab(await addTab(0, t.name, undefined, pr), t);
  switchTab(projectTabs(pr)[0]);
  if (!follow && before && tabs.includes(before)) switchTab(before);
  if (!exists && setup.root) notice(`${tilde(setup.root)} no longer exists: "${pr.name}" opened in ~ instead.`, true);
  saveSession();
  return pr;
}

// ---- Undo / redo for moves (Edit › Undo Move, ⌘Z right after a move, runcom move --undo) ----
// The last 10 moves of this window: a pane to another tab, a tab to another project, a pane or tab into a new tab or
// project. Undo puts each back where it was, in its old position, making again a tab or project that had closed
// because the move emptied it; nothing that runs in the panes is touched. An entry whose panes and tabs have all
// closed since can no longer apply and is dropped. One `runcom move` of several panes is one entry.
const moveHistory = [];
const moveRedo = [];
let moveBatch = null;     // steps collected while one CLI move runs
let replayingMove = false; // an undo or redo is moving things: don't record it as a new move
let lastWasMove = false;  // ⌘Z undoes a move only while this holds (typing in a pane clears it)
const tabAlias = new Map();     // id of a tab undo/redo had to make again -> the new tab's id
const projectAlias = new Map(); // the same for projects
const aliasOf = (map, id) => { while (map.has(id)) id = map.get(id); return id; };
const resolveTab = (id) => tabs.find((t) => t.id === aliasOf(tabAlias, id)) || null;
const resolveProject = (id) => projects.find((p) => p.id === aliasOf(projectAlias, id)) || null;
// Where a tab or project is: enough to find it again, or to make it again where it was if it has closed since.
function projectPlace(pr) { return { id: pr.id, name: pr.name, root: pr.root, accent: pr.accent, at: projects.indexOf(pr) }; }
function tabPlace(t) { return { tabId: t.id, name: t.name, auto: t.auto, cols: t.manualCols, at: projectTabs(t.project).indexOf(t), project: projectPlace(t.project) }; }
// Put tab t at position `at` among its project's tabs.
function placeTabAt(t, at) {
  if (tabs.includes(t)) tabs.splice(tabs.indexOf(t), 1);
  const mine = projectTabs(t.project);
  const ref = mine[at];
  if (ref) tabs.splice(tabs.indexOf(ref), 0, t);
  else tabs.splice(mine.length ? tabs.indexOf(mine[mine.length - 1]) + 1 : tabs.length, 0, t);
}
function ensureProject(pl) {
  let pr = resolveProject(pl.id);
  if (pr) return pr;
  pr = addProject({ name: pl.name, root: pl.root, accent: pl.accent });
  projects.splice(projects.indexOf(pr), 1);
  projects.splice(Math.min(Math.max(pl.at, 0), projects.length), 0, pr);
  projectAlias.set(pl.id, pr.id);
  renderProjects();
  return pr;
}
async function ensureTab(pl) {
  let t = resolveTab(pl.tabId);
  if (t) return t;
  const pr = ensureProject(pl.project);
  const before = cur;
  t = await addTab(0, pl.auto ? undefined : pl.name, undefined, pr);
  if (pl.auto) t.name = pl.name;
  t.manualCols = pl.cols || 0;
  placeTabAt(t, pl.at);
  tabAlias.set(pl.tabId, t.id);
  if (before && tabs.includes(before)) switchTab(before);
  return t;
}
const stepLive = (st) => (st.kind === 'pane' ? !!(byId.get(st.paneId) || {}).alive : !!resolveTab(st.tabId)); // follow tabAlias
function recordMove(step, text, say = true) {
  if (replayingMove) return;
  if (moveBatch) { moveBatch.push(step); return; }
  pushMove([step]);
  if (say) notice(text, false, 6000, { label: 'Undo', run: undoMove });
}
function pushMove(steps) {
  moveHistory.push(steps);
  if (moveHistory.length > 10) moveHistory.shift();
  moveRedo.length = 0;
  lastWasMove = true;
}
// Run fn as one move (the CLI moving several panes): one history entry, one notice.
async function asOneMove(fn, text) {
  moveBatch = [];
  try { return await fn(); } finally {
    const steps = moveBatch;
    moveBatch = null;
    if (steps.length) { pushMove(steps); notice(text(steps), false, 6000, { label: 'Undo', run: undoMove }); }
  }
}
async function applyStep(st, where, { follow: show }) {
  if (st.kind === 'reorder') { const t = resolveTab(st.tabId); if (t) { // the tab may have been made again by an earlier undo
    placeTabAt(t, st[where].at); refreshTabLabels(); saveSession(); } return null; }
  if (st.kind === 'pane') {
    const p = byId.get(st.paneId);
    const t = await ensureTab(st[where]);
    if (p && p.alive && p.tab !== t) movePane(p, t, { at: st[where].index, follow: show });
    return p && p.tab;
  }
  const t = resolveTab(st.tabId);
  const pr = ensureProject(st[where].project);
  if (t && t.project !== pr) moveTabToProject(t, pr, { at: st[where].at, follow: show });
  return t;
}
// The next entry that can still apply (others are dropped), its steps that can.
function nextEntry(stack) {
  while (stack.length) {
    const live = stack[stack.length - 1].filter(stepLive);
    if (live.length) return live;
    stack.pop();
  }
  return null;
}
async function replay(from, to, where, { follow: show = true } = {}) {
  const steps = nextEntry(from);
  if (!steps) { notice(where === 'from' ? 'Nothing to undo: no move left that can be undone.' : 'Nothing to redo.'); return null; }
  const tag = from[from.length - 1].label; // 'Merge' or 'Reorder' (set where those are recorded), else a move
  from.pop();
  replayingMove = true;
  let last = null;
  try { for (const st of (where === 'from' ? [...steps].reverse() : steps)) last = await applyStep(st, where, { follow: show }) || last; } finally { replayingMove = false; }
  to.push(steps);
  lastWasMove = true;
  // the notice names what was undone or redone (the move, the merge, the reorder), as the Edit menu does.
  const allPanes_ = steps.every((s) => s.kind === 'pane');
  const what = steps.length === 1 ? (steps[0].kind === 'pane' ? `#${steps[0].paneId}` : `"${(resolveTab(steps[0].tabId) || {}).name || 'the tab'}"`) : plural(steps.length, allPanes_ ? 'pane' : 'item');
  // applyStep returns a tab either way: the tab a pane went to, or the tab that moved. A pane is in a tab (and that tab's
  // project when it isn't the one showing); a tab is in a project. (Review fix: undoing a tab move read 'is in "beta"'.)
  const tabStep = steps.every((s) => s.kind === 'tab');
  const place = last && last.project && (tabStep ? `"${last.project.name}"` : `"${last.name}"${last.project !== curProject ? ` in "${last.project.name}"` : ''}`);
  const noun = tag === 'Merge' ? 'merge' : tag === 'Reorder' ? 'reorder' : 'move';
  notice(`${where === 'from' ? 'Undid the' : 'Redid the'} ${noun}: ${what}${place ? ` ${steps.length === 1 ? 'is' : 'are'} ${where === 'from' && noun === 'merge' ? 'back ' : ''}in ${place}` : ''}.`, false, 6000,
    where === 'from' ? { label: 'Redo', run: redoMove } : { label: 'Undo', run: undoMove });
  saveSession();
  return steps;
}
const undoMove = (opts) => replay(moveHistory, moveRedo, 'from', opts);
const redoMove = (opts) => replay(moveRedo, moveHistory, 'to', opts);
const textBoxFocused = () => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && !a.classList.contains('xterm-helper-textarea'); };

// ================= Moving panes between tabs, closing tabs, saved tabs =================
const PANE_DRAG = 'application/x-gridterm-pane'; // a pane's title bar being dragged (its id)

// Let el take a pane dropped on it: destFor(pane) gives the tab it should move to (may be async, e.g. a new tab).
function acceptPaneDrops(el, destFor) {
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(PANE_DRAG)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('pane-drop');
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('pane-drop'); });
  el.addEventListener('drop', async (e) => {
    el.classList.remove('pane-drop');
    document.body.classList.remove('pane-dragging');
    const p = byId.get(Number(e.dataTransfer.getData(PANE_DRAG)));
    if (!p || !p.alive) return;
    e.preventDefault();
    e.stopPropagation();
    if (el.closest('.tab') && el.closest('.tab') === p.tab.el) return; // dropped on its own tab
    movePane(p, await destFor(p), { follow: true });
  });
}

// Show a pane in another tab of this window. Only where it is shown changes: its shell and whatever runs in it keep
// running untouched, and its scrollback, status, name, colour and id stay as they are (so do driver/driven links and
// consent grants, which go by id). Both tabs lay themselves out again; a tab left empty closes.
// follow: switch to the pane's new tab and focus it (the person dragged it); otherwise the view stays where it is.
// at: its place among the tab's panes (default: last). Every move is recorded for Edit › Undo Move (see recordMove).
function movePane(pane, dest, { follow = false, at } = {}) {
  const src = pane.tab;
  if (!dest || dest === src || !tabs.includes(dest) || !pane.alive) return false;
  const idx = src.panes.indexOf(pane);
  if (idx < 0) return false;
  const step = { kind: 'pane', paneId: pane.id, from: { ...tabPlace(src), index: idx }, to: { ...tabPlace(dest), index: Number.isInteger(at) ? Math.min(at, dest.panes.length) : dest.panes.length } };
  src.panes.splice(idx, 1);
  if (src.zoomed === pane) { pane.el.classList.remove('zoomed'); src.zoomed = null; src.grid.classList.remove('has-zoom'); }
  if (src.focused === pane) { pane.el.classList.remove('focused'); src.focused = src.panes[Math.min(idx, src.panes.length - 1)] || null; }
  pane.tab = dest;
  pane.n = ++dest.paneCounter;
  dest.grid.appendChild(pane.el);
  dest.panes.splice(step.to.index, 0, pane);
  if (!src.panes.length) closeTab(src);
  else { layout(src); renderSide(src); if (src === cur && src.focused) setFocus(src.focused); }
  layout(dest);
  renderSide(dest);
  for (const t of [src, dest]) if (tabs.includes(t)) t.el.classList.toggle('attention', t.panes.some((x) => x.attn));
  if (follow) { switchTab(dest); setFocus(pane); } else if (!dest.focused) dest.focused = pane;
  refreshTabLabels();
  updateStatus();
  saveSession();
  recordMove(step, `Moved #${pane.id} to "${dest.name}"${dest.project !== src.project ? ` in "${dest.project.name}"` : ''}`);
  return true;
}

// A tab by what the person (or the CLI) calls it: its number in the tab bar (1, 2, …) or its name.
// A number counts within a project (default: the one showing); a name is looked for there first, then everywhere.
function findTab(spec, project = curProject) {
  const s = String(spec == null ? '' : spec).trim();
  const mine = projectTabs(project);
  if (/^\d+$/.test(s)) return mine[Number(s) - 1] || null;
  for (const list of [mine, tabs]) {
    const named = list.filter((t) => t.name === s);
    if (named.length > 1) throw new Error(`more than one tab is named "${s}": use its number`);
    const t = named[0] || list.find((x) => x.name.toLowerCase() === s.toLowerCase());
    if (t) return t;
  }
  return null;
}

async function paneMenu(pane) {
  const others = tabs.filter((t) => t !== pane.tab);
  const extra = window.features ? window.features._tileMenu(pane.id) : []; // modules
  const pick = await window.term.menu([
    { label: 'Move to Tab', submenu: [
      ...others.filter((t) => t.project === pane.tab.project).map((t) => ({ id: `move:${t.id}`, label: `${projectTabs(t.project).indexOf(t) + 1}  ${t.name}` })),
      { id: 'move:new', label: 'New Tab', enabled: pane.tab.panes.length > 1 || tabs.length > 1 },
      ...projects.filter((pr) => pr !== pane.tab.project).flatMap((pr) => [
        { type: 'separator' },
        { id: '', label: pr.name, enabled: false },
        ...projectTabs(pr).map((t) => ({ id: `move:${t.id}`, label: `${pr.name} › ${t.name}` })),
        { id: `move:newin:${pr.id}`, label: `${pr.name} › New Tab` },
      ]),
    ] },
    { id: 'zoom', label: pane.tab.zoomed === pane ? 'Unzoom Pane' : 'Zoom Pane' },
    ...extra.map((it, i) => ({ id: `mod:${i}`, label: it.label })),
    { type: 'separator' },
    { id: 'close', label: 'Close Pane' },
  ]);
  if (!pick || !pane.alive) return;
  if (pick === 'move:new') movePane(pane, await addTab(0, undefined, undefined, pane.tab.project), { follow: true });
  else if (pick.startsWith('move:newin:')) { const pr = projects.find((x) => x.id === Number(pick.slice(11))); if (pr) movePane(pane, await addTab(0, undefined, undefined, pr), { follow: true }); }
  else if (pick.startsWith('move:')) movePane(pane, tabs.find((t) => t.id === Number(pick.slice(5))), { follow: true });
  else if (pick.startsWith('mod:')) extra[Number(pick.slice(4))].run();
  else if (pick === 'zoom') toggleZoom(pane);
  else if (pick === 'close') askClosePane(pane);
}

async function tabMenu(tab) {
  const pick = await window.term.menu([
    { id: 'rename', label: 'Rename Tab…' },
    { id: 'save', label: 'Save Tab As…' },
    { label: 'Move to Project', submenu: [
      ...projects.filter((pr) => pr !== tab.project).map((pr) => ({ id: `project:${pr.id}`, label: pr.name })),
      ...(projects.length > 1 ? [{ type: 'separator' }] : []),
      { id: 'project:new', label: 'New Project…' },
    ] },
    { label: 'Merge into Tab', enabled: tabs.length > 1, submenu: mergeMenuItems(tab) },
    { type: 'separator' },
    { id: 'close', label: 'Close Tab' },
    { id: 'close-others', label: 'Close Other Tabs', enabled: tabs.length > 1 },
  ]);
  if (!pick || !tabs.includes(tab)) return;
  if (pick === 'rename') renameTab(tab);
  if (pick === 'save') saveTabAs(tab);
  if (pick === 'project:new') newProjectFromTab(tab);
  else if (pick.startsWith('project:')) moveTabToProject(tab, projects.find((pr) => pr.id === Number(pick.slice(8))), { follow: true, say: true });
  if (pick === 'close') askCloseTab(tab);
  if (pick === 'close-others') askCloseOtherTabs(tab);
  if (pick.startsWith('merge:')) mergeTab(tab, tabs.find((t) => t.id === Number(pick.slice(6))), { follow: true });
}

// Every tab but keep, after one question if any of them has something running (like closing a single tab).
async function askCloseOtherTabs(keep = cur) {
  const others = tabs.filter((t) => t !== keep);
  if (!keep || !others.length) return;
  await refreshInfo();
  const busy = others.flatMap((t) => t.panes.filter((p) => p.info && p.info.busy));
  if (busy.length) {
    const ok = await window.term.confirm({
      message: `Close ${others.length === 1 ? `the tab "${others[0].name}"` : `the ${others.length} other tabs`}?`, button: others.length === 1 ? 'Close Tab' : 'Close Tabs',
      detail: `${busy.length === 1 ? 'One pane is' : `${busy.length} panes are`} still running something (${[...new Set(busy.map((p) => cmdName(p.info.cmd)))].join(', ')}). Closing ends ${busy.length === 1 ? 'it' : 'them'}.`,
    });
    if (!ok) return;
  }
  others.forEach((t) => { if (tabs.includes(t)) closeTab(t); });
  if (tabs.includes(keep)) switchTab(keep);
}

// What "Save Tab As…" stores: each pane's folder, name, colour and what it is running (secrets filtered out).
function tabSetup(tab) {
  return {
    cols: tab.manualCols,
    panes: tab.panes.map((p) => ({ cwd: (p.info && p.info.cwd) || p.startCwd || '', name: p.name || '', accent: p.accent, cmd: safeCmd(p.info && p.info.busy ? p.info.cmd : (p.was || '')) })),
  };
}
async function saveTabAs(tab) {
  if (!tab) return;
  const name = await askText({ placeholder: 'Save this tab as…  (a name for its setup)', initial: tab.name,
    hint: '<b>↵</b> save &nbsp; <b>esc</b> cancel &nbsp; · folders, names, colours and the commands running are saved; open it again from Shell › Open Saved Tab… or ⌘P' });
  if (!name || !tabs.includes(tab)) return;
  await refreshInfo();
  let res = await window.term.savedTabPut(name, tabSetup(tab), false);
  if (res && res.exists) {
    const ok = await window.term.confirm({ message: `Replace the saved tab "${res.name}"?`, detail: 'A saved tab with this name already exists. Replacing it can\'t be undone.', button: 'Replace' });
    if (!ok) return;
    res = await window.term.savedTabPut(name, tabSetup(tab), true);
  }
  notice(res && res.ok ? `Saved tab "${res.name}" (${plural(res.panes, 'pane')})` : `⚠ Could not save the tab: ${(res && res.error) || 'unknown error'}`, !(res && res.ok));
}

// Open a saved tab as a new tab. Each pane opens in its folder with its name and colour; the command it was running
// is typed at its prompt WITHOUT Enter, as on session restore: the person checks it and presses ↵.
// follow: switch to the new tab (the person opened it); otherwise (the CLI) the view stays where it is.
async function openSavedTab(name, { follow = true, project } = {}) {
  const res = await window.term.savedTabGet(name);
  if (!res || !res.ok) throw new Error((res && res.error) || `there is no saved tab named "${name}"`);
  const before = cur;
  const tab = await addTab(0, res.setup.name, undefined, project);
  await fillTab(tab, res.setup);
  if (!follow && before && tabs.includes(before)) switchTab(before);
  saveSession();
  return tab;
}
// Panes for a saved tab setup (a saved tab, or a tab of a saved project). Commands are typed, never run.
async function fillTab(tab, setup) {
  tab.manualCols = setup.cols || 0;
  const taken = new Set(allPanes().map((x) => x.name).filter(Boolean));
  for (const sp of setup.panes) {
    const nm = sp.name && !taken.has(sp.name) ? sp.name : ''; // a name already in use stays with the pane that has it
    if (nm) taken.add(nm);
    const p = await addPane(tab, sp.cwd || undefined, { accent: sp.accent, name: nm });
    const cmd = safeCmd(sp.cmd);
    // \x15 clears anything half-typed; no Enter (see runWas: the line may have lost its quoting)
    if (cmd) promptDrawn(p).then(() => { if (p.alive && p.id && !(p.info && p.info.busy)) window.term.write(p.id, `\x15${cmd}`); });
  }
  layout(tab);
  if (tab.panes[0]) setFocus(tab.panes[0]);
}
// Resolves once a new pane's shell has drawn its prompt: it has printed, then gone quiet (at most 4 s).
function promptDrawn(p, max = 4000) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const check = () => (!p.alive || Date.now() - t0 > max || (p.lastOut && Date.now() - p.lastOut > 300) ? resolve() : setTimeout(check, 100));
    check();
  });
}

// One line of text from the person, in the Open Project box's style. Resolves to the text, or null if cancelled.
function askText({ placeholder, initial = '', hint = '' }) {
  closeLauncher();
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.id = 'launcher';
    el.innerHTML = `<div class="box"><input spellcheck="false" /><div class="hint">${hint}</div></div>`;
    const input = el.querySelector('input');
    input.placeholder = placeholder;
    input.value = initial;
    document.body.appendChild(el);
    launcher = el;
    const done = (v) => { if (launcher === el) closeLauncher(); else el.remove(); resolve(v); };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim() || null); }
      else if (e.key === 'Escape') { e.preventDefault(); done(null); }
      e.stopPropagation();
    });
    el.addEventListener('mousedown', (e) => { if (e.target === el) done(null); });
    input.focus();
    input.select();
  });
}

// A short message at the bottom of the window that goes away by itself.
let noticeTimer;
// action: { label, run } adds a button (e.g. Undo after a move). ms: how long it stays.
function notice(msg, isErr, ms, action) {
  let el = document.getElementById('notice');
  if (!el) { el = document.createElement('div'); el.id = 'notice'; document.body.appendChild(el); }
  el.replaceChildren(msg);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { el.remove(); action.run(); };
    el.append(' · ', b);
  }
  el.className = isErr ? 'err' : '';
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => el.remove(), ms || (isErr ? 7000 : action ? 6000 : 3500));
}

// ================= Open Project (⌘P): a pane in any project or workstream folder =================
let launcher = null;
// Saved tabs are listed first (▣); savedOnly (Shell › Open Saved Tab…) lists only them. ⌘⌫ deletes a saved tab.
async function openLauncher({ savedOnly = false } = {}) {
  if (launcher) return closeLauncher();
  const root = PROJECTS();
  const el = document.createElement('div');
  el.id = 'launcher';
  el.innerHTML = savedOnly
    ? `<div class="box"><input placeholder="${savedOnly === 'projects' ? 'Open a saved project…' : 'Open a saved tab…'}  (type to filter)" spellcheck="false" /><div class="list"></div>
    <div class="hint"><b>↵</b> open${savedOnly === 'projects' ? ' as a new project' : ' as a new tab in this project'} &nbsp; <b>⌘⌫</b> delete it &nbsp; <b>esc</b> close</div></div>`
    : `<div class="box"><input placeholder="Open a pane in…  (type to filter ${tilde(root)})" spellcheck="false" /><div class="list"></div>
    <div class="hint"><b>↵</b> go to its project (or open one) &nbsp; <b>⇧↵</b> new tab in its project &nbsp; <b>⌘↵</b> new pane here &nbsp; <b>⌥↵</b> show in files &nbsp; <b>▤ ▣</b> saved: <b>⌘⌫</b> delete &nbsp; <b>esc</b> close</div></div>`;
  document.body.appendChild(el);
  launcher = el;
  const input = el.querySelector('input');
  const list = el.querySelector('.list');
  let items = [];
  let shown = [];
  let sel = 0;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    // every typed character must appear, in order
    const match = (label) => { let i = 0; for (const ch of label.toLowerCase()) if (ch === q[i]) i++; return i === q.length; };
    shown = items.filter((it) => !q || match(it.label));
    if (q) shown.sort((a, b) => (b.label.toLowerCase().includes(q) - a.label.toLowerCase().includes(q)) || a.label.length - b.label.length);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.innerHTML = '';
    shown.slice(0, 200).forEach((it, i) => {
      const row = document.createElement('div');
      row.className = `row${i === sel ? ' sel' : ''}${it.sub ? ' sub' : ''}`;
      row.textContent = it.label;
      row.onclick = () => pick(it, {});
      list.appendChild(row);
    });
    if (!shown.length) list.innerHTML = `<div class="row empty">${items.length ? 'Nothing matches' : savedOnly === 'projects' ? 'No saved projects yet. Set up a project the way you like it, then choose Save Project As… in the Project menu.' : savedOnly ? 'No saved tabs yet: right-click a tab › Save Tab As…' : `No folders in ${tilde(root)}`}</div>`;
    const cur_ = list.querySelector('.sel');
    if (cur_) cur_.scrollIntoView({ block: 'nearest' });
  };
  const pick = async (it, e) => {
    closeLauncher();
    if (it.project) { if (projects.includes(it.project)) switchProject(it.project); return; }
    if (it.savedProject) { openSavedProject(it.savedProject).catch((err) => notice(`⚠ ${err.message}`, true)); return; }
    if (it.saved) { openSavedTab(it.saved).catch((err) => notice(`⚠ ${err.message}`, true)); return; }
    if (e.altKey) { setExplorer(true); (activeEx || explorers[0]).setRoot(it.path, false); return; }
    if (!cur || !e.metaKey) { await openProjectAt(it.path, { newTab: e.shiftKey }); return; } // ↵ / ⇧↵: the folder's project
    await addPane(cur, it.path); // ⌘↵: a new pane there, in this tab and project
    setTimeout(refreshInfo, 500);
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { if (shown[sel]) pick(shown[sel], e); e.preventDefault(); }
    else if (e.key === 'Escape') { closeLauncher(); e.preventDefault(); }
    else if (e.key === 'Backspace' && e.metaKey && shown[sel] && (shown[sel].saved || shown[sel].savedProject)) { e.preventDefault(); deleteSaved(shown[sel]); }
    e.stopPropagation();
  });
  el.addEventListener('mousedown', (e) => { if (e.target === el) closeLauncher(); });
  input.focus();
  const deleteSaved = async (it) => {
    const what = it.savedProject ? 'project' : 'tab';
    const name = it.savedProject || it.saved;
    const ok = await window.term.confirm({ message: `Delete the saved ${what} "${name}"?`, detail: `${what === 'project' ? 'Projects' : 'Tabs'} that are open stay open. This can\'t be undone.`, button: 'Delete' });
    if (launcher === el) input.focus();
    if (!ok) return;
    const res = await (it.savedProject ? window.term.savedProjectDelete(name) : window.term.savedTabDelete(name));
    if (res && res.ok) { items = items.filter((x) => x !== it); saved = saved.filter((x) => x !== it); if (launcher === el) draw(); notice(`Deleted the saved ${what} "${name}"`); }
    else notice(`⚠ Could not delete "${name}": ${(res && res.error) || 'not found'}`, true);
  };
  // Saved tabs first, then projects, then the workstream folders inside each.
  // Open projects (●), then saved projects (▤), then saved tabs (▣), then folders (UX §3.1).
  const [list0, listP] = await Promise.all([window.term.savedTabs(), window.term.savedProjects()]);
  if (launcher !== el) return;
  let saved = [
    ...(savedOnly ? [] : projects.map((pr) => { const c = projectCounts(pr); return { label: `● ${pr.name}  · ${plural(projectTabs(pr).length, 'tab')}${c.total ? `  ● ${waitingText(c)}` : ''}${pr === curProject ? '  (showing)' : ''}`, project: pr }; })),
    ...(savedOnly === true ? [] : (Array.isArray(listP) ? listP : []).map((p) => ({ label: `▤ ${p.name}  · saved project, ${plural(p.tabs, 'tab')}${p.missing ? ' · folder no longer exists' : ''}`, savedProject: p.name }))),
    ...(savedOnly === 'projects' ? [] : (Array.isArray(list0) ? list0 : []).map((t) => ({ label: `▣ ${t.name}  · saved tab, ${plural(t.panes, 'pane')}`, saved: t.name }))),
  ];
  items = saved;
  draw();
  if (savedOnly) return;
  const top = await window.term.list(root, false);
  if (launcher !== el) return;
  const folders = top.ok ? top.items.filter((d) => d.dir) : []; // was `projects`, which shadowed the open projects above
  items = [...saved, ...folders.map((d) => ({ label: d.name, path: `${root}/${d.name}` }))];
  draw();
  const subs = await Promise.all(folders.map((d) => window.term.list(`${root}/${d.name}`, false)));
  if (launcher !== el) return;
  items = [...saved];
  folders.forEach((d, i) => {
    items.push({ label: d.name, path: `${root}/${d.name}` });
    if (subs[i].ok) subs[i].items.filter((x) => x.dir && x.name !== 'node_modules').forEach((x) => items.push({ label: `${d.name}/${x.name}`, path: `${root}/${d.name}/${x.name}`, sub: true }));
  });
  draw();
}
function closeLauncher() {
  if (!launcher) return;
  launcher.remove();
  launcher = null;
  cur && cur.focused && cur.focused.term.focus();
}

// ================= Control (the `runcom` CLI, see control.js) =================
// What a pane shows, as text: wrapped rows are joined back into the lines the program printed.
async function paneText(p, lines) {
  await new Promise((r) => p.term.write('', r)); // let output that is still queued reach the screen
  const b = p.term.buffer.active;
  const out = [];
  for (let i = 0; i < b.length; i++) {
    const l = b.getLine(i);
    if (!l) continue;
    const s = l.translateToString(true);
    if (l.isWrapped && out.length) out[out.length - 1] += s; else out.push(s);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return (lines > 0 ? out.slice(-lines) : out).join('\n');
}
const ctlPane = (id) => { const p = byId.get(id); if (!p || !p.alive) throw new Error(`no pane ${id}`); return p; };
const control = {
  state: () => tabs.flatMap((t, ti) => t.panes.filter((p) => p.id && p.alive).map((p) => ({
    id: p.id, tab: t.name, tabIndex: ti + 1, tabId: t.id, project: t.project.name, projectId: t.project.id, pane: p.n, title: p.el.querySelector('.pane-title').textContent,
    focused: t === cur && t.focused === p, visible: t === cur, cols: p.term.cols, rows: p.term.rows,
    status: (() => { const st = currentStatus(p); return st ? { state: st.cls, text: st.text } : null; })(),
    name: p.name || '', reported: p.proto || null, was: p.was || '', jid: p.jid, agentTitle: p.title || '',
  }))),
  read: async (a) => ({ text: await paneText(ctlPane(a.id), a.lines) }),
  bracketed: (a) => ctlPane(a.id).term.modes.bracketedPasteMode,
  // The screen cell by cell, for telling typed text from a program's dim placeholder (features/park/rules.js).
  cells: (a) => {
    const t = ctlPane(a.id).term;
    const b = t.buffer.active;
    const rows = [];
    const cell = b.getNullCell();
    for (let y = b.baseY; y < b.baseY + t.rows; y++) {
      const line = b.getLine(y);
      const row = { text: [], dim: '', inverse: '' };
      for (let x = 0; line && x < t.cols; x++) {
        line.getCell(x, cell);
        row.text.push(cell.getChars() || ' ');
        row.dim += cell.isDim() ? '1' : '0';
        row.inverse += cell.isInverse() ? '1' : '0';
      }
      rows.push(row);
    }
    return rows;
  },
  // A program that was ended may leave its modes on: mouse reporting, the other screen, the keyboard protocol, no cursor.
  resetModes: (a) => new Promise((done) => {
    const t = ctlPane(a.id).term;
    const alt = t.buffer.active.type === 'alternate';
    t.write(`${alt ? '\x1b[?1049l' : ''}\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[<u\x1b[>4;0m\x1b[?1l\x1b>\x1b[?25h\x1b[0m`, () => done(true));
  }),
  // Show which panes are being driven, and by whom.
  flash: (a) => a.ids.forEach((id) => {
    const p = byId.get(id);
    if (!p) return;
    if (a.task) p.task = String(a.task).replace(/\s+/g, ' ').trim().slice(0, 160); // what it was last asked
    const d = byId.get(a.from);
    p.drivenBy = a.from || 0;
    p.el.querySelector('.ctl-badge').textContent = a.from ? `⌁ driven by #${a.from}${d && d.tab.project !== p.tab.project ? ` (${d.tab.project.name})` : ''}` : '⌁ driven';
    updateAttention(); // the switcher marks projects driven from another project
    p.el.classList.add('driven');
    clearTimeout(p.drivenTimer);
    p.drivenTimer = setTimeout(() => dropDriven(p), 2500); // kept while the pane works or waits on you
  }),
  // After a restart: who was driving this pane (no badge; the Overview's Drivers tab reads it).
  relate: (a) => { const p = byId.get(a.worker); if (p && a.driver && byId.has(a.driver)) p.drivenBy = a.driver; },
  // The pane giving the orders: a badge naming the panes it controls and what it is waiting on, kept while it stays active.
  driver: (a) => {
    const p = byId.get(a.from);
    if (!p) return;
    p.driving = p.driving || new Set();
    a.ids.forEach((id) => p.driving.add(id));
    if (a.waiting === true) p.waitingOn = a.ids;
    if (a.waiting === false) p.waitingOn = null;
    // Panes in the driver's own project as #2 #3; panes in other projects as "#7 in api-platform".
    const tag = (ids) => {
      const live = ids.filter((id) => byId.has(id)).sort((x, y) => x - y);
      const here = live.filter((id) => byId.get(id).tab.project === p.tab.project).map((id) => `#${id}`);
      const away = new Map();
      live.filter((id) => byId.get(id).tab.project !== p.tab.project).forEach((id) => { const n = byId.get(id).tab.project.name; away.set(n, [...(away.get(n) || []), `#${id}`]); });
      return [here.join(' '), ...[...away].map(([n, l]) => `${l.join(' ')} in ${n}`)].filter(Boolean).join(' · ');
    };
    const live = tag([...p.driving]);
    const wait = p.waitingOn ? (p.waitingOn.length ? ` · waiting on ${tag(p.waitingOn)}` : ' · waiting for messages') : '';
    p.el.querySelector('.driver-badge').textContent = `◆ driver${live ? ` → ${live}` : ''}${wait}`;
    p.el.classList.add('driver');
    if (p.tab.zoomed) renderSide(p.tab);
    clearTimeout(p.driverTimer);
    if (!p.waitingOn) p.driverTimer = setTimeout(() => { p.el.classList.remove('driver'); p.driving = null; }, 90000); // 90s after its last command
  },
  mail: (a) => {
    const p = byId.get(a.id);
    if (p) p.el.querySelector('.mail-badge').textContent = a.count ? `✉ ${a.count}` : '';
  },
  name: (a) => {
    const p = ctlPane(a.id);
    const name = String(a.name || '').trim();
    if (name && (!/^[A-Za-z][A-Za-z0-9_.-]{0,23}$/.test(name) || name === 'others' || name === 'driver')) throw new Error('a name starts with a letter and uses letters, digits, "-", "_" or "." (up to 24)');
    if (name && allPanes().some((x) => x !== p && x.name === name)) throw new Error(`another pane is already named "${name}"`);
    setName(p, name);
    saveSession();
    return { id: a.id, name };
  },
  // The journal's resume (journal.js): type each pane's agent-resume command at its prompt, without Enter.
  resume: (a) => {
    const started = [];
    const skipped = [];
    a.ids.forEach((id) => {
      const p = byId.get(id);
      const why = !p ? 'no such pane' : !p.resume || !p.resume.typed ? 'nothing to resume here' : !p.alive ? 'the pane has ended' : p.info && p.info.busy ? 'something is running there' : '';
      const cmd = why ? null : resumePane(p);
      if (cmd) started.push({ id, cmd }); else skipped.push({ id, why: why || 'could not type it' });
    });
    return { started, skipped };
  },
  rerun: (a) => ({ started: a.ids.map((id) => { const p = byId.get(id); const cmd = p && runWas(p); return cmd ? { id, cmd } : null; }).filter(Boolean) }),
  // One call opens at most NEW_MAX tiles. Asked for more, it opens NEW_MAX and says how many it did not.
  // --tab <name>: the tab of that name in the project if there is one (tiles are added to it), else a new tab of that name.
  new: async (a) => {
    const count = Math.max(1, Math.floor(Number(a.count)) || 1); // what was asked for
    const before = cur;
    const focused = cur && cur.focused;
    // One pane takes the name as given; several take it with a number: scratch1, scratch2 … (skipping any in use).
    const taken = () => new Set(allPanes().map((x) => x.name).filter(Boolean));
    const base = a.name ? String(a.name).trim() : '';
    if (base && !/^[A-Za-z][A-Za-z0-9_.-]{0,20}$/.test(base)) throw new Error('a name starts with a letter and uses letters, digits, "-", "_" or "." (up to 21)');
    if (base && count === 1 && taken().has(base)) throw new Error(`another pane is already named "${base}"`);
    let n = 0;
    const nameFor = () => {
      if (!base) return '';
      if (count === 1) return base;
      do { n += 1; } while (taken().has(`${base}${n}`));
      return `${base}${n}`;
    };
    // --project: that project (made, rooted at --cwd or home, if no project has that name), in its tab showing or a new one.
    // --project <folder>: the project rooted there, or a new one there (panes open in that folder unless --cwd).
    let project = null;
    const caller = byId.get(a.from);
    if (a.projectRoot) {
      project = projects.find((pr) => pr.root === a.projectRoot) || addProject({ root: a.projectRoot });
      a = { ...a, cwd: a.cwd || a.projectRoot };
    } else if (a.project) {
      project = projects.find((pr) => pr.name === a.project) || projects.find((pr) => pr.name.toLowerCase() === String(a.project).toLowerCase());
      if (!project) { project = addProject({ name: a.project, root: a.cwd || HOME }); if (before) switchTab(before); }
    }
    let failed = ''; // why a tile got no shell: the ids that did open are still reported
    const report = (tab, ids, names, reused) => ({ failed, ids, names, project: tab.project.name, tab: tab.name, reused: !!reused, requested: count, opened: ids.length, notOpened: count - ids.length, limit: NEW_MAX, tabPanes: tab.panes.length });
    if (a.tab || (project && !projectTabs(project).length)) {
      // No project named: the CALLER's project, whatever the person is looking at. (A caller outside any pane, such as
      // a script in another terminal, has none: then the one showing.)
      const home = project || (caller ? caller.tab.project : curProject);
      const want = typeof a.tab === 'string' ? cleanTabName(a.tab) : '';
      let same = want && home ? projectTabs(home).filter((t) => t.name === want) : [];
      if (want && home && !same.length) same = projectTabs(home).filter((t) => t.name.toLowerCase() === want.toLowerCase());
      if (same.length > 1) throw new Error(`more than one tab in "${home.name}" is named "${want}": use another name, or close one (runcom tabs)`);
      if (same.length) { // the tab is there: add to it
        const tab = same[0];
        const ids = [];
        const names = [];
        for (let i = 0; i < Math.min(count, NEW_MAX) && !failed; i++) { const name = nameFor(); const p = await addPane(tab, a.cwd, name ? { name } : {}); if (p.id) { names.push(name); ids.push(p.id); } else failed = p.failed; }
        if (focused && focused.alive && tab === cur) setFocus(focused);
        saveSession();
        return report(tab, ids, names, true);
      }
      const tab = await addTab(Math.min(count, NEW_MAX), typeof a.tab === 'string' ? a.tab : undefined, a.cwd, home);
      const made = tab.panes.filter((p) => p.id);
      failed = (tab.panes.find((p) => p.failed) || {}).failed || '';
      made.forEach((p) => setName(p, nameFor()));
      if (before && tabs.includes(before)) switchTab(before); // don't pull the person away from what they're looking at
      saveSession();
      return report(tab, made.map((p) => p.id), made.map((p) => p.name), false);
    }
    const from = caller;
    const tab = project && !(from && from.tab.project === project) ? shownTab(project) : from ? from.tab : cur;
    const ids = [];
    const names = [];
    for (let i = 0; i < Math.min(count, NEW_MAX) && !failed; i++) { const name = nameFor(); const p = await addPane(tab, a.cwd, name ? { name } : {}); if (p.id) { names.push(name); ids.push(p.id); } else failed = p.failed; }
    if (focused && focused.alive && tab === cur) setFocus(focused); // the new pane must not steal the keyboard
    return report(tab, ids, names, false);
  },
  close: (a) => { const p = byId.get(a.id); if (p) closePane(p); },
  // This window's tabs, in tab-bar order.
  // index counts within the tab's project (as ⌘1… and the tab bar do).
  tabs: () => tabs.map((t) => ({ tabId: t.id, index: projectTabs(t.project).indexOf(t) + 1, name: t.name, panes: t.panes.filter((p) => p.id && p.alive).map((p) => p.id), current: t === cur,
    project: t.project.name, projectId: t.project.id, projectShown: t.project === curProject })),
  projects: () => projects.map((pr, i) => {
    const ts = projectTabs(pr);
    const ps = ts.flatMap((t) => t.panes.filter((p) => p.id && p.alive));
    return { projectId: pr.id, uid: pr.uid, index: i + 1, name: pr.name, root: pr.root, colour: ACCENT_NAMES[pr.accent] || '', shown: pr === curProject,
      tabs: ts.map((t) => t.name), panes: ps.map((p) => p.id), needsYou: ps.filter(isWaiting).map((p) => p.id) }; // waiting for you: needs you or failed (the one rule)
  }),
  projectSetup: async (a) => {
    const pr = projects.find((x) => x.id === a.projectId);
    if (!pr) throw new Error('that project has just closed');
    await refreshInfo();
    return { name: pr.name, setup: projectSetup(pr) };
  },
  openSavedProject: async (a) => {
    // askOpen: false. A saved project whose folder is already open opens as a second project: the caller never gets
    // an existing project's panes (it did not create them) and the person's view is never switched or asked.
    const pr = await openSavedProject(a.name, { follow: false, askOpen: false });
    const ps = projectTabs(pr).flatMap((t) => t.panes);
    return { project: pr.name, tabs: projectTabs(pr).map((t) => t.name), ids: ps.map((p) => p.id), names: ps.map((p) => p.name) };
  },
  // Move panes of this window to one of its tabs (a.tab: number or name) or to a new tab (a.newTab: true or a name).
  // The person's view stays where it is.
  // a.tabId (resolved by the server) wins; a.projectId names the project for --new-tab (or a.project, made if new).
  move: async (a) => {
    const ps = a.ids.map(ctlPane);
    let dest = a.tabId ? tabs.find((t) => t.id === a.tabId) : a.newTab ? null : findTab(a.tab);
    if (!a.newTab && !dest) throw new Error(`no tab "${a.tab}" in that pane's window (its tabs: ${tabs.map((t) => `"${t.project.name} › ${t.name}"`).join(', ')}). Panes move only between tabs of one window.`);
    const before = cur;
    if (a.newTab) {
      let pr = projects.find((x) => x.id === a.projectId) || (a.project && projects.find((x) => x.name === a.project));
      if (!pr && a.project) pr = addProject({ name: a.project, root: ((ps[0].info && ps[0].info.cwd) || ps[0].startCwd) || HOME });
      const into = pr || ps[0].tab.project;
      const nm = typeof a.newTab === 'string' ? cleanTabName(a.newTab) : '';
      if (nm && projectTabs(into).some((t) => t.name === nm)) throw new Error(`"${into.name}" already has a tab named "${nm}": move into it with --tab "${nm}", or give the new tab another name`);
      dest = await addTab(0, typeof a.newTab === 'string' ? a.newTab : undefined, undefined, into);
    }
    // one CLI move is one Undo entry, with one "Moved … · Undo" notice
    const moved = await asOneMove(() => ps.filter((p) => movePane(p, dest)).map((p) => p.id),
      (steps) => `Moved ${steps.map((x) => `#${x.paneId}`).join(', ')} to "${dest.name}"${dest.project !== (before && before.project) ? ` in "${dest.project.name}"` : ''}`);
    if (a.newTab && !dest.panes.length) closeTab(dest);
    if (before && tabs.includes(before) && before !== cur) switchTab(before); // don't pull the person away
    return { moved, tab: dest.name, tabIndex: projectTabs(dest.project).indexOf(dest) + 1, project: dest.project.name };
  },
  // runcom move --undo / --redo: first which panes the next undo (redo) would move (for consent), then do it.
  movePeek: (a) => {
    const steps = nextEntry(a.redo ? moveRedo : moveHistory);
    if (!steps) return { ids: [] };
    const ids = [...new Set(steps.flatMap((st) => (st.kind === 'pane' ? [st.paneId] : (tabs.find((t) => t.id === st.tabId) || { panes: [] }).panes.map((p) => p.id))))];
    return { ids, steps: steps.length };
  },
  moveUndo: async (a) => {
    const steps = await (a.redo ? redoMove : undoMove)({ follow: false });
    if (!steps) throw new Error(`nothing to ${a.redo ? 'redo' : 'undo'}: no move in this window that can still be ${a.redo ? 'redone' : 'undone'}`);
    return { steps: steps.length, text: (document.getElementById('notice') || {}).textContent || '' };
  },
  // a.ids: the panes the server checked and asked about. Only those close; the tab closes only if nothing
  // else is in it now (a pane moved in while the question was on screen stays, and is reported back).
  closeTab: (a) => {
    const t = tabs.find((x) => x.id === a.tabId);
    if (!t) return { closed: false };
    if (Array.isArray(a.ids)) {
      const extra = t.panes.filter((p) => !a.ids.includes(p.id));
      if (extra.length) {
        a.ids.forEach((id) => { const p = byId.get(id); if (p && p.tab === t) closePane(p); });
        return { closed: false, kept: extra.map((p) => p.id) };
      }
    }
    closeTab(t);
    return { closed: true };
  },
  tabSetup: async (a) => {
    const t = tabs.find((x) => x.id === a.tabId);
    if (!t) throw new Error('that tab has just closed');
    await refreshInfo(); // folders and commands as they are now
    return { name: t.name, setup: tabSetup(t) };
  },
  openSaved: async (a) => {
    // a.from: the pane that asked; the tab opens in ITS project, not the one the person is looking at
    const caller = byId.get(a.from);
    const t = await openSavedTab(a.name, { follow: false, project: caller ? caller.tab.project : undefined });
    return { tab: t.name, tabIndex: tabs.indexOf(t) + 1, ids: t.panes.map((p) => p.id), names: t.panes.map((p) => p.name) };
  },
  focus: (a) => { const p = ctlPane(a.id); if (p.tab !== cur) switchTab(p.tab); setFocus(p); p.term.focus(); },
};
// ---- The first-launch notice (see NOTICE in control.js; the answer is kept by the main process) ----
// One button. Only that button answers "yes": Escape, a click outside, a second request or the window closing never do.
let noticeOpen = null;
function showNotice(n) {
  if (noticeOpen) return noticeOpen;
  noticeOpen = new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'fr-overlay'; ov.id = 'notice-overlay'; ov.setAttribute('role', 'alertdialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-labelledby', 'notice-h');
    ov.innerHTML = `<div class="fr-card"><h2 id="notice-h"></h2><p id="notice-text"></p><p><a href="#" id="notice-link"></a></p><div class="fr-foot"><button id="notice-ok" type="button"></button></div></div>`;
    ov.querySelector('#notice-h').textContent = n.title;
    ov.querySelector('#notice-text').textContent = n.text;
    ov.querySelector('#notice-link').textContent = n.link;
    const ok = ov.querySelector('#notice-ok'); ok.textContent = n.button;
    const done = (yes) => { document.removeEventListener('keydown', key, true); ov.remove(); noticeOpen = null; resolve(yes === true); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } else if (e.key === 'Tab') { e.preventDefault(); ok.focus(); } };
    document.addEventListener('keydown', key, true);
    ov.querySelector('#notice-link').onclick = (e) => { e.preventDefault(); window.term.openLegal(); };
    ok.onclick = () => done(true);
    document.body.appendChild(ov);
    ok.focus();
  });
  return noticeOpen;
}
control.notice = (a) => showNotice(a);
window.term.onControl((op, args) => {
  if (!control[op]) throw new Error(`unknown control request "${op}"`);
  return control[op](args);
});
document.getElementById('btn-new-tab').onclick = () => addTab(4);
acceptPaneDrops(document.getElementById('btn-new-tab'), () => addTab(0)); // a pane dropped on "+" moves into a new tab
document.getElementById('btn-new').onclick = () => addPane(cur);
document.getElementById('btn-open').onclick = () => commands.project();
setTimeout(wirePaletteButton); // shown only once a command palette exists (after the whole script has run)
if (themeSelect) {
  Object.keys(THEMES).forEach((n) => themeSelect.add(new Option(n, n)));
  themeSelect.onchange = () => { applyTheme(themeSelect.value); cur && cur.focused && cur.focused.term.focus(); };
}
window.addEventListener('resize', () => cur && cur.panes.forEach(safeFit));

// A copy run from source (npm start) is marked DEV, so it can't be mistaken for the installed app.
if (new URLSearchParams(location.search).get('dev') === '1') {
  document.body.classList.add('dev');
  document.querySelector('#status .mode').textContent = 'RUNCOM DEV';
  const tag = document.createElement('span');
  tag.className = 'dev-tag';
  tag.textContent = 'DEV';
  tag.title = 'Running from source, not the installed app';
  document.querySelector('#toolbar .brand').appendChild(tag);
}

// ================= Start: one tab with a 2×2 matrix =================
const startCount = Number(new URLSearchParams(location.search).get('panes')) || 4;
setExplorer(exState.open);
if (exState.split) setSplit(true);
// A restore that fails part-way keeps what it made; one that made nothing leaves a fresh tab, never a blank window.
Promise.resolve().then(uxNewProfileInit); // once the whole script has run (FR_KEY exists), and before the welcome card marks the profile as seen
restoreSession().catch((err) => { console.error('session restore:', err); return false; }).then((ok) => { if (ok) localStorage.setItem('onboarding.v1', 'done'); return ok; }).then((ok) => ok || tabs.length || (firstRunDue() ? addTab(1).then(() => showWelcome()) : addTab(startCount))).then(() => { applyTheme(themeName); setTimeout(refreshInfo, 800); });
applyTheme(themeName);

// ================= the Overview (every pane, everywhere) and tab merge =================
// One renderer, renderOverview(container, { compact }), draws both (a) the
// list beside a zoomed pane (renderSide) and (b) the Overview panel docked on the right of the window (⌘I, the toolbar
// button, View › Show Overview). Tabs merge when one is dropped on the middle of another, reorder when dropped on
// their outer quarters, and Tab menu › Merge into Tab ▸; both go through the move-undo history (⌘Z, the notice).
var ovState = { // var (not const): renderSide/updateAttention may run before this line during startup
  open: false,
  width: Math.max(300, Math.min(640, Number(localStorage.getItem('ov.width')) || 380)),
  filter: 'all', // all | needs | working | done
  query: '',
  sel: 0, // keyboard selection: index into the rows shown in the panel
  collapsed: new Set(), // "p<projectId>" / "t<tabId>" groups folded in the panel
  project: null, // only this project's panes (set by a click on its chip in the status strip); null: all
};
const OV_ORDER = { needs: 0, error: 1, stopped: 2, working: 3, running: 4, done: 5, prompt: 6 };
const OV_FILTERS = [['all', 'All'], ['needs', 'Waiting'], ['working', 'Working'], ['done', 'Done'], ['drivers', 'Drivers']];

// 45s, 12m, 1h 4m, 2d
function ovAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d`;
}
// "#2 #3 · #9 in api-platform": ids grouped by project, the given project's own first.
function ovIds(ids, home) {
  const live = [...ids].filter((id) => byId.has(id) && byId.get(id).alive).sort((x, y) => x - y);
  const here = live.filter((id) => byId.get(id).tab.project === home).map((id) => `#${id}`);
  const away = new Map();
  live.filter((id) => byId.get(id).tab.project !== home).forEach((id) => { const n = byId.get(id).tab.project.name; away.set(n, [...(away.get(n) || []), `#${id}`]); });
  return [here.join(' '), ...[...away].map(([n, l]) => `${l.join(' ')} in ${n}`)].filter(Boolean).join(' · ');
}

// Everything a row shows about pane p (SPEC §4).
// A pane's state as the Overview names it (needs | error | stopped | working | done | running | prompt), and its chip text.
function ovKind(p, st = currentStatus(p)) {
  const i = p.info || {};
  if (st && st.cls === 'needs_input') return { kind: 'needs', chip: st.label };
  if (st && st.cls === 'failed') return { kind: 'error', chip: '✗ error' };
  if (st && st.cls === 'stopped') return { kind: 'stopped', chip: st.label };
  if (st && st.cls === 'working') return { kind: 'working', chip: st.label };
  if (st && st.cls === 'done') return { kind: 'done', chip: '✓ done' };
  if (i.busy) return { kind: 'running', chip: '▶ running' };
  return { kind: 'prompt', chip: '○ at prompt' };
}
function overviewRow(p) {
  const st = currentStatus(p);
  const top = topRecord(p);
  const i = p.info || {};
  const { kind, chip } = ovKind(p, st);
  // time in this state: the program's own report, else when its foreground program started or ended
  const src = stateSource(p, st);
  const since = (src && src.at) || (st && !p.note && top ? top.at : p.busySince || 0);
  const program = i.busy ? cmdName(i.cmd) : 'shell';
  const d = p.drivenBy && byId.get(p.drivenBy);
  const driven = d && d.alive ? `⌁ driven by #${d.id}${d.tab.project !== p.tab.project ? ` ${d.tab.project.name}` : ''}` : '';
  const driving = p.driving && p.driving.size && p.el.classList.contains('driver') ? ovIds(p.driving, p.tab.project) : '';
  return {
    p, kind, chip, since,
    age: [since ? `${ovAge(Date.now() - since)}${kind === 'done' ? ' ago' : ''}` : '', src && src.words].filter(Boolean).join(' · '),
    who: `#${p.id}${p.name ? ` ${p.name}` : ''} · ${program}`,
    where: `${p.tab.project.name} › ${p.tab.name}${p.where ? `  ·  ${p.where}` : ''}${i.branch ? ` ⎇ ${i.branch}` : ''}`,
    doing: (st && st.text) || p.title || '',
    task: p.task || '',
    was: p.resume && p.resume.typed ? resumeLine(p.resume) : '',
    drive: driving ? `◆ driving ${driving}` : driven,
    hay: [p.name, program, p.where, i.cwd, p.tab.name, p.tab.project.name, p.task, p.title, p.resume && p.resume.title, p.resume && p.resume.label, `#${p.id}`].filter(Boolean).join(' ').toLowerCase(),
  };
}
const ovMatch = (hay, q) => { let k = 0; for (const ch of hay) if (ch === q[k]) k++; return k === q.length; }; // fuzzy, like ⌘P
const ovKeep = (r, filter) => filter === 'all' || filter === 'drivers' || (filter === 'needs' ? isWaiting(r.p)
  : filter === 'working' ? r.kind === 'working' || r.kind === 'running' : r.kind === 'done');

// Groups: the home tab's project first (home tab first inside it), then the others in switcher order. Rows inside a
// tab by urgency (needs you, error, working, running, done, at prompt), then longest in that state first.
function overviewGroups({ home = cur, exclude = null, filter = 'all', query = '', only = null } = {}) {
  const q = query.trim().toLowerCase();
  const first = home ? home.project : curProject;
  const order = [first, ...projects.filter((x) => x !== first)].filter((x) => x && (!only || x === only));
  return order.map((pr) => {
    const ts = projectTabs(pr);
    const tabsInOrder = home && home.project === pr ? [home, ...ts.filter((t) => t !== home)] : ts;
    return {
      pr,
      tabs: tabsInOrder.map((t) => ({
        t,
        rows: t.panes.filter((p) => p.id && p.alive && p !== exclude).map(overviewRow)
          .filter((r) => ovKeep(r, filter) && (!q || ovMatch(r.hay, q)))
          .sort((a, b) => (OV_ORDER[a.kind] - OV_ORDER[b.kind]) || ((a.since || Infinity) - (b.since || Infinity))),
      })).filter((g) => g.rows.length),
    };
  }).filter((g) => g.tabs.length);
}
function overviewCounts(exclude) {
  const rows = allPanes().filter((p) => p.id && p.alive && p !== exclude && (!ovState.project || p.tab.project === ovState.project)).map(overviewRow);
  const c = { all: rows.length };
  for (const [k] of OV_FILTERS.slice(1)) c[k] = k === 'drivers' ? ovDrivers(exclude).length : rows.filter((r) => ovKeep(r, k)).length;
  return c;
}
// The Drivers tab: every pane that is driving others (it sent them tasks), with its workers, across all projects and tabs.
// The relation is the one the control server keeps (a worker's driver = whoever last gave it instructions; it comes back
// after a restart with the journal). A pane with no driver and no workers is not here. Each entry: { d: row, workers: [rows],
// sums: { working, needs, done, failed } }. Needing attention first (needs you, then working), then in project order.
function ovDrivers(exclude = null) {
  const live = allPanes().filter((p) => p.id && p.alive && p !== exclude);
  const by = new Map();
  for (const w of live) {
    const d = w.drivenBy && w.drivenBy !== w.id ? byId.get(w.drivenBy) : null;
    if (d && d.alive && d.id && d !== exclude && (!ovState.project || d.tab.project === ovState.project)) by.set(d, [...(by.get(d) || []), w]);
  }
  const rank = (e) => (e.sums.needs ? 0 : e.sums.failed ? 1 : e.sums.working ? 2 : 3);
  return [...by].map(([d, ws]) => {
    const workers = ws.map(overviewRow).sort((a, b) => (OV_ORDER[a.kind] - OV_ORDER[b.kind]) || a.p.id - b.p.id);
    const sums = { working: 0, needs: 0, done: 0, failed: 0, waiting: 0 };
    workers.forEach((r) => { if (isWaiting(r.p)) { sums.waiting++; if (r.p.attn === 'failed') sums.failed++; else sums.needs++; } else if (r.kind === 'done') sums.done++; else if (r.kind === 'working' || r.kind === 'running') sums.working++; });
    return { d: overviewRow(d), workers, sums };
  }).sort((a, b) => rank(a) - rank(b) || projects.indexOf(a.d.p.tab.project) - projects.indexOf(b.d.p.tab.project) || a.d.p.id - b.d.p.id);
}
const ovRoll = (e) => `${plural(e.workers.length, 'worker')}: ${e.sums.working} working · ${waitingText({ total: e.sums.waiting, failed: e.sums.failed })} · ${e.sums.done} done`;

// Draws the list into container. compact: the zoom side list (its own small header; click = zoom that pane when it
// is in the zoomed tab). home: whose tab and project come first; exclude: a pane not to list (the zoomed one).
function renderOverview(container, { compact = false, home = cur, exclude = null } = {}) {
  if (!container || !ovState) return [];
  const filter = compact ? 'all' : ovState.filter;
  const query = compact ? '' : ovState.query;
  const el = (tag, cls, text) => { const d = document.createElement(tag); if (cls) d.className = cls; if (text != null) d.textContent = text; return d; };
  if (filter === 'drivers') return renderDriversList(container, { exclude, query, el });
  const groups = overviewGroups({ home, exclude, filter, query, only: compact ? null : ovState.project });
  container.replaceChildren();
  const shown = [];
  if (compact) {
    const head = el('div', 'ov-head-compact');
    const total = groups.reduce((n, g) => n + g.tabs.reduce((k, t) => k + t.rows.length, 0), 0);
    head.append(el('span', '', `ALL PANES · ${total}`));
    const link = el('button', 'ov-open-link', 'Open as panel ⌘I');
    link.addEventListener('click', (e) => { e.stopPropagation(); setOverview(true, { focus: true }); });
    head.append(link);
    container.append(head);
  }
  for (const g of groups) {
    const pk = `p${g.pr.id}`;
    const pc = projectCounts(g.pr);
    const ph = el('div', `ov-project${g.pr === curProject ? ' current' : ''}`);
    ph.style.setProperty('--accent', ACCENTS[g.pr.accent] || 'var(--neon)');
    ph.append(el('span', 'ov-caret', ovState.collapsed.has(pk) && !compact ? '▸' : '▾'), el('span', 'pj-dot'), el('span', 'ov-pname', g.pr.name),
      el('span', 'ov-need', pc.total ? `● ${waitingText(pc)}` : ''), el('span', 'ov-err', ''));
    if (!compact) ph.addEventListener('click', () => { ovState.collapsed.has(pk) ? ovState.collapsed.delete(pk) : ovState.collapsed.add(pk); renderPanel(); });
    container.append(ph);
    if (!compact && ovState.collapsed.has(pk)) continue;
    for (const tg of g.tabs) {
      const tk = `t${tg.t.id}`;
      const n = projectTabs(tg.t.project).indexOf(tg.t);
      const th = el('div', `ov-tab${tg.t === cur ? ' current' : ''}${tabDragSrc === tg.t ? ' dragging' : ''}`,
        `${!compact && ovState.collapsed.has(tk) ? '▸' : '▾'} ${n < 9 ? `⌘${n + 1} ` : ''}${tg.t.name} · ${plural(tg.t.panes.length, 'pane')}`);
      if (!compact) th.addEventListener('click', () => { ovState.collapsed.has(tk) ? ovState.collapsed.delete(tk) : ovState.collapsed.add(tk); renderPanel(); });
      container.append(th);
      if (!compact && ovState.collapsed.has(tk)) continue;
      for (const r of tg.rows) {
        const row = el('div', `ov-row k-${r.kind}${cur && r.p === cur.focused && r.p.tab === cur ? ' current' : ''}${tabDragSrc === r.p.tab ? ' dragging' : ''}`);
        row.setAttribute('role', 'option');
        row.dataset.id = r.p.id;
        const top = el('div', 'ov-top');
        top.append(el('span', `ov-chip k-${r.kind}`, r.chip), el('span', 'ov-who', r.who), el('span', 'ov-age', r.age));
        row.append(top);
        if (!compact || r.p.tab !== home) row.append(el('div', 'ov-where', r.where));
        if (r.doing) row.append(el('div', 'ov-doing', r.doing));
        if (r.task && r.task !== r.doing) row.append(el('div', 'ov-task', `asked: ${r.task}`));
        if (r.was) row.append(el('div', 'ov-was', r.was));
        if (r.drive) row.append(el('div', 'ov-drive', r.drive));
        if (!compact) {
          const pull = el('button', 'ov-pull', '⇲ pull here');
          pull.title = 'Move this pane into the tab you\'re in';
          pull.disabled = !cur || r.p.tab === cur;
          pull.addEventListener('click', (e) => { e.stopPropagation(); pullHere(r.p); });
          row.append(pull);
        }
        row.title = OV_ROW_TITLE;
        row.addEventListener('click', (e) => goPane(r.p, { zoom: !e.altKey })); // click: go to it, full screen · ⌥-click: go, no zoom
        row.addEventListener('contextmenu', (e) => { e.preventDefault(); overviewMenu(r.p); });
        shown.push(r);
        container.append(row);
      }
    }
  }
  return shown;
}

const OV_ROW_TITLE = 'Click to go to this pane, full screen · ⌥-click: go to it without zooming';
// The Drivers tab: one row per driver, its workers nested under it. Rows are the same rows as everywhere else (click, ↵,
// right-click, pull here all work), so the keyboard walks driver, worker, worker, next driver …
function renderDriversList(container, { exclude, query, el }) {
  const q = query.trim().toLowerCase();
  container.replaceChildren();
  const shown = [];
  const mk = (r, cls) => {
    const row = el('div', `ov-row k-${r.kind} ${cls}${cur && r.p === cur.focused && r.p.tab === cur ? ' current' : ''}`);
    row.setAttribute('role', 'option');
    row.dataset.id = r.p.id;
    const top = el('div', 'ov-top');
    top.append(el('span', `ov-chip k-${r.kind}`, r.chip), el('span', 'ov-who', r.who), el('span', 'ov-age', r.age));
    row.append(top, el('div', 'ov-where', r.where));
    if (r.doing) row.append(el('div', 'ov-doing', r.doing));
    if (r.task && r.task !== r.doing) row.append(el('div', 'ov-task', `asked: ${r.task}`));
    if (r.drive && cls.includes('nested')) row.append(el('div', 'ov-drive', r.drive));
    row.title = OV_ROW_TITLE;
    row.addEventListener('click', (e) => goPane(r.p, { zoom: !e.altKey }));
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); overviewMenu(r.p); });
    shown.push(r);
    container.append(row);
    return row;
  };
  for (const e of ovDrivers(exclude)) {
    const dHit = !q || ovMatch(e.d.hay, q);
    const ws = e.workers.filter((w) => dHit || ovMatch(w.hay, q));
    if (!dHit && !ws.length) continue;
    const row = mk(e.d, 'ov-driver');
    const roll = el('div', `ov-roll${e.sums.needs ? ' has-needs' : e.sums.failed ? ' has-failed' : ''}`, `◆ ${ovRoll(e)}`);
    row.insertBefore(roll, row.children[1]);
    ws.forEach((w) => mk(w, 'nested'));
  }
  return shown;
}

// ---- The panel (b) ----
const ovEl = document.createElement('aside');
ovEl.id = 'overview';
ovEl.hidden = true;
ovEl.setAttribute('aria-label', 'Overview of all panes');
ovEl.innerHTML = '<div id="ov-resize" title="Drag to resize"></div>'
  + '<div class="ov-header"><span class="ov-title">Overview</span><span class="ov-sum"></span><button class="ov-close" title="Hide the Overview (⌘I)">✕</button></div>'
  + '<div class="ov-filters"></div>'
  + '<input class="ov-search" placeholder="Filter by name, folder, program…" spellcheck="false" />'
  + '<div class="ov-body" role="listbox" tabindex="0"></div>'
  + '<div class="ov-foot"><div class="ov-keys">↑↓ move · ↵ go, full screen · ⇧↵ go, no zoom · ⌘↵ zoom on/off · ⌥↵ pull here · ⌘⌫ close · esc back to pane</div></div>'
  + '<div id="ov-announce" class="ov-sr" aria-live="polite"></div>';
document.getElementById('workspace').appendChild(ovEl);
const ovBody = ovEl.querySelector('.ov-body');
const ovSearch = ovEl.querySelector('.ov-search');
var ovRows = []; // the rows the panel shows, in order (for the keyboard)
const btnOverview = document.createElement('button');
btnOverview.id = 'btn-overview';
btnOverview.title = 'All panes in every tab and project (⌘I)';
btnOverview.setAttribute('aria-label', 'Overview of all panes');
btnOverview.innerHTML = 'Overview <kbd>⌘I</kbd>';
pjAttn.after(btnOverview);
btnOverview.addEventListener('click', () => setOverview(!ovState.open, { focus: true }));
ovEl.querySelector('.ov-close').addEventListener('click', () => setOverview(false));
pjAttn.title = 'Go to the next pane waiting for you (⌘J) · ⌥-click: the Overview, filtered to Waiting';
pjAttn.addEventListener('click', (e) => { if (e.altKey) { e.stopImmediatePropagation(); ovState.filter = 'needs'; setOverview(true, { focus: true }); } }, true);

function setOverview(open, { focus = false } = {}) {
  ovState.open = open;
  localStorage.setItem('ov.open', open ? '1' : '0');
  ovEl.hidden = !open;
  ovEl.style.width = `${ovState.width}px`;
  document.body.classList.toggle('ov-open', open);
  btnOverview.classList.toggle('on', open);
  ovNarrow();
  if (open) { renderPanel(); if (focus) ovBody.focus(); }
  else if (ovEl.contains(document.activeElement) && cur && cur.focused) cur.focused.term.focus();
  // the grid re-fits, as when the explorer opens (the zoom side list hides while the panel is open)
  requestAnimationFrame(() => { if (cur) { cur.panes.forEach(safeFit); renderSide(cur); } });
}
// ⌘I: open (and focus the list); open but not focused: focus it; focused: close.
function toggleOverview() {
  if (!ovState.open) return setOverview(true, { focus: true });
  if (!ovEl.contains(document.activeElement)) { ovBody.focus(); return; }
  setOverview(false);
}
commands.overview = toggleOverview;
// Narrower than 900 px: the panel lies over the grid instead of beside it, and esc closes it.
function ovNarrow() { document.body.classList.toggle('ov-overlay', ovState.open && window.innerWidth < 900); }
window.addEventListener('resize', ovNarrow);

function renderPanel() {
  if (!ovState || !ovState.open) return;
  const c = overviewCounts(null);
  ovEl.querySelector('.ov-sum').textContent = `${plural(c.all, 'pane')} · ${plural(projects.length, 'project')}`;
  const fl = ovEl.querySelector('.ov-filters');
  fl.replaceChildren(...OV_FILTERS.map(([k, label]) => {
    const b = document.createElement('button');
    b.textContent = `${label} ${c[k]}`;
    b.className = ovState.filter === k ? 'on' : '';
    b.addEventListener('click', () => { ovState.filter = k; ovState.sel = 0; renderPanel(); });
    return b;
  }));
  if (ovState.project && !projects.includes(ovState.project)) ovState.project = null; // that project has closed
  if (ovState.project) {
    const pill = document.createElement('button');
    pill.className = 'ov-projfilter';
    pill.textContent = `Project: ${ovState.project.name} ✕`;
    pill.title = 'Showing one project. Click to show every project again.';
    pill.addEventListener('click', () => { ovState.project = null; ovState.sel = 0; renderPanel(); });
    fl.append(pill);
  }
  ovRows = renderOverview(ovBody, { home: cur });
  const empty = (text) => { const d = document.createElement('div'); d.className = 'ov-empty'; d.textContent = text; ovBody.append(d); return d; };
  if (!ovRows.length) {
    if (ovState.query.trim()) empty(`No pane matches "${ovState.query.trim()}".`);
    else if (ovState.filter === 'needs') {
      empty('Nothing is waiting for you. ✓');
      const more = empty('');
      [['working', 'Working'], ['done', 'Done']].forEach(([k, label], i) => {
        const a = document.createElement('button');
        a.className = 'ov-link';
        a.textContent = `${label} ${c[k]}`;
        a.addEventListener('click', () => { ovState.filter = k; renderPanel(); });
        if (i) more.append(' · ');
        more.append(a);
      });
    } else if (ovState.filter === 'drivers') empty('No pane is driving others yet. A pane that sends tasks to other panes (runcom send) appears here with its workers.');
    else if (ovState.filter !== 'all') empty('Nothing here.');
  } else if (c.all === 1 && ovState.filter === 'all') empty('Only one pane. Panes you or your agents open appear here.');
  ovState.sel = Math.max(0, Math.min(ovState.sel, ovRows.length - 1));
  const rowsEls = ovBody.querySelectorAll('.ov-row');
  rowsEls.forEach((r, i) => r.classList.toggle('sel', i === ovState.sel));
}
ovSearch.addEventListener('input', () => { ovState.query = ovSearch.value; ovState.sel = 0; renderPanel(); });
// Keys in the panel (SPEC §5): ↑↓ move, ↵ go and zoom, ⇧↵ go only, ⌘↵ zoom on/off, ⌥↵ pull here, ⌘⌫ close, ⌫ mark seen, esc back to the pane.
ovEl.addEventListener('keydown', (e) => {
  const inSearch = e.target === ovSearch;
  const r = ovRows[ovState.sel];
  const k = e.key;
  if (k === 'ArrowDown' || k === 'ArrowUp') { ovState.sel = Math.max(0, Math.min(ovRows.length - 1, ovState.sel + (k === 'ArrowDown' ? 1 : -1))); renderPanel(); const s = ovBody.querySelector('.ov-row.sel'); if (s) s.scrollIntoView({ block: 'nearest' }); }
  else if (k === 'Enter' && r) {
    if (e.altKey) pullHere(r.p);
    else if (e.metaKey) { if (r.p.tab.zoomed === r.p) { goPane(r.p); toggleZoom(r.p); } else goPane(r.p, { zoom: true }); } // ⌘↵ again: back to the grid
    else goPane(r.p, { zoom: !e.shiftKey }); // ↵: go and zoom · ⇧↵: go only
  }
  else if (k === 'Escape') { if (document.body.classList.contains('ov-overlay')) setOverview(false); else if (cur && cur.focused) cur.focused.term.focus(); }
  else if (!inSearch && k === 'Backspace' && r) { if (e.metaKey) askClosePane(r.p); else acknowledge(r.p); }
  else return;
  e.preventDefault();
  e.stopPropagation();
});
// Drag the left edge to resize (300 to 640 px).
ovEl.querySelector('#ov-resize').addEventListener('mousedown', (e) => {
  e.preventDefault();
  document.body.classList.add('resizing');
  const move = (m) => { ovState.width = Math.max(300, Math.min(640, window.innerWidth - m.clientX)); ovEl.style.width = `${ovState.width}px`; };
  const up = () => {
    document.body.classList.remove('resizing');
    localStorage.setItem('ov.width', ovState.width);
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    if (cur) cur.panes.forEach(safeFit);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// Re-render at most four times a second while the panel or a zoom is open; durations tick every 2 s.
var ovTimer = null;
function scheduleOverview() {
  if (!ovState || ovTimer || (!ovState.open && !tabs.some((t) => t.zoomed))) return;
  ovTimer = setTimeout(() => {
    ovTimer = null;
    renderPanel();
    tabs.forEach((t) => { if (t.zoomed) renderSide(t); });
  }, 250);
}
setInterval(() => { if (ovState.open || tabs.some((t) => t.zoomed)) scheduleOverview(); }, 2000);

// ---- Row actions ----
// Go to a pane: its project and tab, focus it (like ⌘J); zoom: then zoom it (a click or ↵ in the Overview does). The panel stays open.
function goPane(p, { zoom = false } = {}) {
  if (!p || !p.alive) return;
  if (p.tab !== cur) switchTab(p.tab);
  setFocus(p);
  p.term.focus();
  if (zoom && p.tab.zoomed !== p) toggleZoom(p);
  const a = document.getElementById('ov-announce');
  if (a) a.textContent = `Pane ${p.id}${p.name ? `, ${p.name}` : ''}, in ${p.tab.project.name} › ${p.tab.name}`;
}
// Pull a pane into the tab you're in (with the move notice and Undo).
function pullHere(p) {
  if (!p || !p.alive || !cur || p.tab === cur) return false;
  return movePane(p, cur, { follow: false });
}
// Right-click a row: Go to Pane first, then the pane's own actions (the same flattened Move to Tab as paneMenu).
async function overviewMenu(pane) {
  const others = tabs.filter((t) => t !== pane.tab);
  const pick = await window.term.menu([
    { id: 'zoom', label: 'Go and Zoom' },
    { id: 'go', label: 'Go to Pane, No Zoom' },
    { id: 'pull', label: 'Pull into This Tab', enabled: !!cur && pane.tab !== cur },
    { id: 'seen', label: 'Mark Seen', enabled: !!pane.attn },
    { type: 'separator' },
    { label: 'Move to Tab', submenu: [
      ...others.filter((t) => t.project === pane.tab.project).map((t) => ({ id: `move:${t.id}`, label: `${projectTabs(t.project).indexOf(t) + 1}  ${t.name}` })),
      { id: 'move:new', label: 'New Tab', enabled: pane.tab.panes.length > 1 || tabs.length > 1 },
      ...projects.filter((pr) => pr !== pane.tab.project).flatMap((pr) => [
        { type: 'separator' },
        { id: '', label: pr.name, enabled: false },
        ...projectTabs(pr).map((t) => ({ id: `move:${t.id}`, label: `${pr.name} › ${t.name}` })),
        { id: `move:newin:${pr.id}`, label: `${pr.name} › New Tab` },
      ]),
    ] },
    { type: 'separator' },
    { id: 'close', label: 'Close Pane' },
  ]);
  if (!pick || !pane.alive) return;
  if (pick === 'go') goPane(pane);
  else if (pick === 'zoom') goPane(pane, { zoom: true });
  else if (pick === 'pull') pullHere(pane);
  else if (pick === 'seen') acknowledge(pane);
  else if (pick === 'close') askClosePane(pane);
  else if (pick === 'move:new') movePane(pane, await addTab(0, undefined, undefined, pane.tab.project), { follow: true });
  else if (pick.startsWith('move:newin:')) { const pr = projects.find((x) => x.id === Number(pick.slice(11))); if (pr) movePane(pane, await addTab(0, undefined, undefined, pr), { follow: true }); }
  else if (pick.startsWith('move:')) movePane(pane, tabs.find((t) => t.id === Number(pick.slice(5))), { follow: true });
}

// ---- Tab merge and reorder (SPEC §6) ----
// Merge every pane of src (or only ids, when the CLI checked them) into dst, in order, at the end of its grid; their
// programs, scrollback, badges, names and driver links are untouched (movePane). src closes once empty. One Undo
// entry (asOneMove): undo makes src again where it was, with its name, and moves the same panes back.
async function mergeTab(src, dst, { follow = true, ids = null } = {}) {
  if (!src || !dst || src === dst || !tabs.includes(src) || !tabs.includes(dst)) return null;
  const ps = src.panes.filter((p) => p.alive && p.id && (!ids || ids.includes(p.id)));
  if (!ps.length) return null;
  const focusP = ps.includes(src.focused) ? src.focused : ps[0];
  const srcName = src.name;
  const across = dst.project !== src.project;
  await asOneMove(() => ps.forEach((p) => movePane(p, dst)),
    () => `Merged "${srcName}" into "${dst.name}"${across ? ` in ${dst.project.name}` : ''} (${plural(ps.length, 'pane')}).`
      + (dst.panes.length > 9 ? ` "${dst.name}" now has ${dst.panes.length} panes; ⌘] / ⌘[ change its columns.` : ''));
  if (follow && tabs.includes(dst)) { switchTab(dst); if (focusP.alive) setFocus(focusP); }
  scheduleOverview();
  return { moved: ps.map((p) => p.id), into: dst.name, closed: !tabs.includes(src) };
}
// Put src before tab `before` (null: at the end) within its project; ⌘1–9 renumber. Undo through the move history.
function reorderTab(src, before) {
  if (!src || !tabs.includes(src) || (before && (before === src || before.project !== src.project))) return false;
  const mine = projectTabs(src.project);
  const fromAt = mine.indexOf(src);
  const others = mine.filter((t) => t !== src);
  const toAt = before ? others.indexOf(before) : others.length;
  if (fromAt === toAt) return false;
  placeTabAt(src, toAt);
  refreshTabLabels();
  saveSession();
  recordMove({ kind: 'reorder', tabId: src.id, from: { at: fromAt }, to: { at: toAt } }, before ? `Moved "${src.name}" before "${before.name}".` : `Moved "${src.name}" to the end.`);
  return true;
}
// Tab menu › Merge into Tab ▸: this project's other tabs, then each other project's (two menu levels at most).
function mergeMenuItems(tab) {
  const count = (t) => plural(t.panes.length, 'pane');
  const items = projectTabs(tab.project).filter((t) => t !== tab).map((t) => ({ id: `merge:${t.id}`, label: `${t.name} · ${count(t)}` }));
  projects.filter((pr) => pr !== tab.project).forEach((pr) => {
    items.push({ type: 'separator' }, { id: '', label: pr.name, enabled: false });
    projectTabs(pr).forEach((t) => items.push({ id: `merge:${t.id}`, label: `${pr.name} › ${t.name} · ${count(t)}` }));
  });
  return items.length ? items : [{ id: '', label: 'No other tab', enabled: false }];
}

// Dragging a tab over the tab bar: the middle of a tab merges into it, the outer quarters (or a gap) reorder.
var tabDragSrc = null;
const tabInsertBar = document.createElement('div');
tabInsertBar.id = 'tab-insert';
tabInsertBar.hidden = true;
const tabMergeLabel = document.createElement('div');
tabMergeLabel.id = 'tab-merge-label';
tabMergeLabel.hidden = true;
document.body.append(tabInsertBar, tabMergeLabel);
tabbar.addEventListener('dragstart', (e) => {
  const el = e.target && e.target.closest ? e.target.closest('.tab') : null;
  tabDragSrc = el ? tabs.find((t) => t.el === el) || null : null;
  if (tabDragSrc) scheduleOverview(); // the panel dims that tab's rows
});
document.addEventListener('dragend', () => { if (tabDragSrc) { tabDragSrc = null; showTabDrop(null); scheduleOverview(); } }, true);
// What a drop here would do: { kind: 'merge', target } or { kind: 'reorder', before } (before: a tab, or null = end).
function tabDropAt(e) {
  if (!tabDragSrc || !tabs.includes(tabDragSrc) || !e.dataTransfer.types.includes(TAB_DRAG)) return null;
  const vis = projectTabs(curProject);
  const el = e.target && e.target.closest ? e.target.closest('.tab') : null;
  const t = el ? vis.find((x) => x.el === el) : null;
  if (t === tabDragSrc) return null;
  if (t) {
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left;
    const outer = Math.min(Math.max(16, r.width * 0.25), r.width / 2); // each outer zone at least 16 px; the middle shrinks first
    if (x >= outer && x <= r.width - outer) return { kind: 'merge', target: t };
    return reorderAt(x < outer ? t : vis[vis.indexOf(t) + 1] || null);
  }
  return reorderAt(vis.find((x) => { const r = x.el.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; }) || null);
}
function reorderAt(before) {
  if (tabDragSrc.project !== curProject) return null; // reorder stays within the project showing (to move: the chip)
  const vis = projectTabs(curProject);
  const i = vis.indexOf(tabDragSrc);
  if (before === tabDragSrc || before === vis[i + 1] || (before === null && i === vis.length - 1)) return null; // where it is
  return { kind: 'reorder', before };
}
function showTabDrop(d, e) {
  tabs.forEach((t) => t.el.classList.remove('merge-target'));
  tabInsertBar.hidden = !(d && d.kind === 'reorder');
  tabMergeLabel.hidden = !(d && d.kind === 'merge');
  if (!d) return;
  if (d.kind === 'merge') {
    d.target.el.classList.add('merge-target');
    tabMergeLabel.textContent = `Merge into "${d.target.name}" · +${plural(tabDragSrc.panes.length, 'pane')}`;
    tabMergeLabel.style.left = `${e.clientX + 12}px`;
    tabMergeLabel.style.top = `${e.clientY + 16}px`;
    return;
  }
  const vis = projectTabs(curProject);
  const ref = d.before ? d.before.el.getBoundingClientRect() : vis[vis.length - 1].el.getBoundingClientRect();
  const bar = tabbar.getBoundingClientRect();
  tabInsertBar.style.left = `${(d.before ? ref.left : ref.right) - 1}px`;
  tabInsertBar.style.top = `${bar.top + 4}px`;
  tabInsertBar.style.height = `${Math.max(16, bar.height - 8)}px`;
}
tabbar.addEventListener('dragover', (e) => {
  const d = tabDropAt(e);
  showTabDrop(d, e);
  if (d) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
});
tabbar.addEventListener('dragleave', (e) => { if (!tabbar.contains(e.relatedTarget)) showTabDrop(null); });
tabbar.addEventListener('drop', (e) => {
  const d = tabDropAt(e);
  const src = tabDragSrc;
  showTabDrop(null);
  if (!d) return;
  e.preventDefault();
  e.stopPropagation();
  document.body.classList.remove('tab-dragging');
  tabDragSrc = null;
  if (d.kind === 'merge') mergeTab(src, d.target, { follow: true });
  else reorderTab(src, d.before);
});

// The CLI (runcom merge-tab, see control.js): merge exactly the panes the server checked and asked about.
control.mergeTab = async (a) => {
  const src = tabs.find((t) => t.id === a.from);
  const dst = tabs.find((t) => t.id === a.into);
  if (!src || !dst) throw new Error('that tab has just closed; nothing was merged');
  const before = cur;
  const res = await mergeTab(src, dst, { follow: false, ids: Array.isArray(a.ids) ? a.ids : null });
  if (!res) throw new Error(`nothing to merge: none of pane ${(a.ids || []).join(', ')} is still in "${src.name}"`);
  if (before && tabs.includes(before) && before !== cur) switchTab(before); // don't pull the person away
  return { ...res, project: dst.project.name, left: tabs.includes(src) ? src.panes.map((p) => p.id) : [] };
};

if (localStorage.getItem('ov.open') === '1') setTimeout(() => setOverview(true), 0);
// ================= Toolbar and chrome =================
// The status line summarises the visible tab: how many panes need you, failed, are working, are done; most urgent first.
function renderStatusSummary() {
  const el = document.getElementById('st-sum');
  if (!el || !cur) return;
  // (Declared in here, not at the top level: updateStatus can run before the end of this file has been reached.)
  const SUMMARY_ORDER = [
    ['needs_input', 's-need', (k) => `● ${k} need${k === 1 ? 's' : ''} you`],
    ['failed', 's-err', (k) => `✗ ${k} error${k === 1 ? '' : 's'}`],
    ['stopped', 's-stop', (k) => `? ${k} stopped early?`],
    ['working', 's-work', (k) => `… ${k} working`],
    ['done', 's-done', (k) => `✓ ${k} done`],
  ];
  const count = {};
  for (const p of cur.panes) { const s = currentStatus(p); if (s) count[s.cls] = (count[s.cls] || 0) + 1; }
  el.replaceChildren(...SUMMARY_ORDER.filter(([cls]) => count[cls]).map(([cls, c, text]) => {
    const s = document.createElement('span');
    s.className = c;
    s.textContent = text(count[cls]);
    return s;
  }));
  el.setAttribute('aria-label', el.textContent ? `This tab: ${[...el.children].map((c) => c.textContent.replace(/^\S+\s/, '')).join(', ')}` : '');
}
// Each tab says how many of its panes are waiting for you ("● 2"), not only that some are. Panes that are only done don't count.
function renderTabNeeds() {
  for (const t of tabs) {
    const k = waitingCounts(t.panes).total; // the one rule
    t.el.classList.toggle('stopped-early', t.panes.some((p) => p.attn === 'stopped')); // never the "done" tick
    const name = t.el.querySelector('.tab-name'); // the count is drawn by its ::after, and attr() reads that element
    for (const el of [t.el, name]) if (el) { if (k) el.dataset.need = k; else delete el.dataset.need; }
    t.el.title = k ? `${t.name}: ${k === 1 ? '1 pane is' : `${k} panes are`} waiting for you` : '';
  }
}
// "⌁ driven by #N" stays while the driven pane is working or waiting on you; it goes on the next status change after that.
function dropDriven(p) {
  const s = currentStatus(p);
  p.keepDriven = !!s && (s.cls === 'working' || s.cls === 'needs_input');
  if (!p.keepDriven) p.el.classList.remove('driven');
}
// Every status change refreshes the summary, the tab counts and a kept driven badge. Wrapped, not edited, so other
// packages that wrap renderStatus too keep working whichever order they run in.
const renderStatusBeforeA = renderStatus;
renderStatus = function renderStatusA(p) { // eslint-disable-line no-func-assign
  renderStatusBeforeA(p);
  if (p.keepDriven) dropDriven(p);
  renderTabNeeds();
  if (p.tab === cur) renderStatusSummary();
};
// The ⌘⇧P button opens the command palette when one is built in (openPalette); without one it stays hidden.
function wirePaletteButton() {
  const b = document.getElementById('btn-palette');
  if (!b) return;
  // openPalette may be declared further down this file in any form (function, const), or set as commands.palette.
  const palette = () => {
    try { if (typeof openPalette === 'function') return openPalette; } catch { /* declared later with const/let */ } // eslint-disable-line no-undef
    return typeof commands.palette === 'function' ? commands.palette : null;
  };
  b.hidden = !palette();
  b.onclick = () => { const f = palette(); if (f) f(); };
}
// ================= Command palette (⌘⇧P) and shortcut sheet (⌘/) =================
// Everything is new code: openLauncher and the commands map are
// untouched; the two new commands are registered at the end with plain assignments.
// COMMAND_LABELS: [commandId, label, section, shortcut]. One row per key of `commands`; the palette and the sheet are
// both built from it. A row whose command doesn't exist (yet) is left out, so rows for other packages' commands can
// sit here ahead of them. id null: a key handled outside `commands` (sheet only). Section '': not listed in the
// palette (key-only variants). Ids ending in '*' stand for a numbered family (tab-1…9): one row in the sheet, and the
// palette lists the real tabs / projects / colours instead. The menu bar (main.js) can't read this table (other
// process); keep the shortcuts in step with buildMenu by hand (see CHANGES-palette.md for the check).
const COMMAND_LABELS = [
  ['next-attention', 'Go to the next pane waiting for you', 'Agents', '⌘J'],
  ['overview', 'Show Overview: every pane in every tab and project', 'Agents', '⌘I'], // integration: the overview package's ⌘I command (was a 'needs-panel' placeholder)
  ['zoom', 'Zoom pane, list the others beside it', 'Agents', '⌘↵'],
  ['broadcast', 'Broadcast typing to all panes in this tab', 'Agents', '⌘⇧B'],
  ['palette', 'All commands', 'Agents', '⌘⇧P'],
  ['shortcuts', 'Show all keyboard shortcuts', 'Agents', '⌘/'],

  ['new', 'New pane in this tab', 'Panes & tabs', '⌘D'],
  ['new-tab', 'New tab', 'Panes & tabs', '⌘T'],
  ['close', 'Close pane', 'Panes & tabs', '⌘W'],
  ['close-tab', 'Close tab', 'Panes & tabs', '⌘⇧W'],
  ['close-other-tabs', 'Close other tabs', 'Panes & tabs', ''],
  ['rename-tab', 'Rename tab…', 'Panes & tabs', '⌘⇧R'],
  ['move-pane', 'Move pane to tab…', 'Panes & tabs', ''],
  ['merge-tab', 'Merge this tab into…', 'Panes & tabs', ''],
  ['save-tab', 'Save tab as…', 'Panes & tabs', ''],
  ['open-saved-tab', 'Open saved tab…', 'Panes & tabs', ''],
  ['undo-move', 'Undo last move', 'Panes & tabs', '⌘Z'],
  ['redo-move', 'Redo last move', 'Panes & tabs', '⇧⌘Z'],
  ['undo-key', 'Undo last move (key)', '', '⌘Z'],
  ['redo-key', 'Redo last move (key)', '', '⇧⌘Z'],
  ['next-tab', 'Next tab', 'Panes & tabs', '⌃⇥'],
  ['prev-tab', 'Previous tab', 'Panes & tabs', '⌃⇧⇥'],
  ['tab-*', 'Go to tab 1–8 / last', 'Panes & tabs', '⌘1…8 ⌘9'],
  ['focus-left', 'Focus the pane to the left', 'Panes & tabs', '⌘⌥←'],
  ['focus-right', 'Focus the pane to the right', 'Panes & tabs', '⌘⌥→'],
  ['focus-up', 'Focus the pane above', 'Panes & tabs', '⌘⌥↑'],
  ['focus-down', 'Focus the pane below', 'Panes & tabs', '⌘⌥↓'],
  [null, 'New window', 'Panes & tabs', '⌘N'],

  ['project', 'Open a pane in a project…', 'Projects', '⌘P'],
  ['new-project', 'New project…', 'Projects', ''],
  ['open-saved-project', 'Open saved project…', 'Projects', ''],
  ['save-project', 'Save project as…', 'Projects', ''],
  ['rename-project', 'Rename project…', 'Projects', ''],
  ['next-project', 'Next project', 'Projects', '⌘⌥]'],
  ['prev-project', 'Previous project', 'Projects', '⌘⌥['],
  ['project-*', 'Go to project 1–8 / last', 'Projects', '⌘⌥1…8 ⌘⌥9'],
  ['project-accent-*', 'Project colour', 'Projects', ''],
  ['close-project', 'Close project…', 'Projects', ''],
  ['close-other-projects', 'Close other projects…', 'Projects', ''],

  ['cols+', 'More columns', 'View', '⌘]'],
  ['cols-', 'Fewer columns', 'View', '⌘['],
  ['auto', 'Auto layout', 'View', '⌘0'],
  ['next-theme', 'Next colour theme', 'View', '⌘⇧T'],
  ['welcome', 'Welcome to Runcom', 'View', ''], // integration: first-run package (Help menu)
  ['demo', 'Try Runcom with agents (guided demo)', 'View', ''], // integration: first-run package
  ['font+', 'Bigger text', 'View', '⌘='],
  ['font-', 'Smaller text', 'View', '⌘-'],

  ['find', 'Find in pane', 'Find & text', '⌘F'],
  [null, 'Overview: go to a pane, full screen (click or ↵)', 'Agents', '↵'],
  [null, 'Overview: go to a pane without zooming (⌥-click or ⇧↵)', 'Agents', '⇧↵'],
  [null, 'Clear pane', 'Find & text', '⌘K'],

  ['explorer', 'Show / hide file explorer', 'Files', '⌘B'],
  ['explorer-split', 'Second file explorer', 'Files', '⌘⇧E'],
  [null, 'Move to Trash (in the explorer)', 'Files', '⌘⌫'],
  [null, 'Rename (in the explorer)', 'Files', 'F2'],
  [null, 'New folder (in the explorer)', 'Files', '⌘⇧N'],
];
const PALETTE_SECTIONS = ['Panes', 'Tabs', 'Agents', 'Panes & tabs', 'Projects', 'View', 'Find & text', 'Files', 'Other'];

// Is a family row (tab-*) or a plain row present in `commands`?
const labelPresent = (id) => (id.endsWith('*') ? Object.keys(commands).some((k) => k.startsWith(id.slice(0, -1)) && /^\d+$/.test(k.slice(id.length - 1))) : id in commands);
// Every command key with its row; keys nobody labelled (added by another package) get one made from the id.
function commandRows() {
  const rows = COMMAND_LABELS.filter(([id]) => id === null || (labelPresent(id) && !(id === 'next-theme' && uiAppearance !== 'classic'))); // themes are Classic's
  const covered = (k) => COMMAND_LABELS.some(([id]) => id && (id === k || (id.endsWith('*') && k.startsWith(id.slice(0, -1)) && /^\d+$/.test(k.slice(id.length - 1)))));
  for (const k of Object.keys(commands)) if (!covered(k)) rows.push([k, k.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), 'Other', '']);
  return rows;
}

// Every typed character must appear, in order (the same match() as ⌘P's openLauncher, copied so neither depends on the other).
const paletteMatch = (q) => (label) => { let i = 0; for (const ch of label.toLowerCase()) if (ch === q[i]) i++; return i === q.length; };

// Keycaps: '⌘1…8 ⌘9' becomes two caps.
function keycaps(text) {
  const span = document.createElement('span');
  span.className = 'kcs';
  for (const part of String(text || '').split(' ').filter(Boolean)) {
    const k = document.createElement('kbd');
    k.className = 'kc';
    k.textContent = part;
    span.appendChild(k);
  }
  return span;
}

// ---- the palette's list box: one overlay, #palette, in the launcher's style; stage 2 (pick a tab) reuses it ----
let palette = null;
function closePalette({ refocus = true } = {}) {
  if (!palette) return;
  palette.remove();
  palette = null;
  if (refocus && cur && cur.focused) cur.focused.term.focus();
}
// items: { label, detail?, chip?, chipCls?, keys? (shortcut text), section, search: [strings], run(e) }
function paletteBox({ placeholder, items, footer, empty }) {
  closePalette({ refocus: false });
  closeShortcuts({ refocus: false });
  if (typeof launcher !== 'undefined' && launcher) closeLauncher();
  const el = document.createElement('div');
  el.id = 'palette';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Command palette');
  el.innerHTML = '<div class="box"><input spellcheck="false" role="combobox" aria-expanded="true" aria-controls="palette-list" /><div class="list" id="palette-list" role="listbox"></div><div class="hint"></div></div>';
  const input = el.querySelector('input');
  const list = el.querySelector('.list');
  const hint = el.querySelector('.hint');
  input.placeholder = placeholder;
  document.body.appendChild(el);
  palette = el;
  let shown = [];
  let sel = 0;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const m = paletteMatch(q);
    const hit = (it) => (it.search || [it.label]).some((s) => s && m(s));
    // 2: the label itself contains the text (pane "#5 docs" for "doc"); 1: another field does (its tab "api-docs"); 0: fuzzy only
    const contains = (it) => (it.label.toLowerCase().includes(q) ? 2 : (it.search || []).some((s) => s && s.toLowerCase().includes(q)) ? 1 : 0);
    const pool = items.filter((it) => (q ? hit(it) : !it.queryOnly));
    // Sections keep their order; within one, exact substrings first, then shorter labels (as ⌘P sorts).
    shown = [];
    for (const s of PALETTE_SECTIONS.concat([...new Set(pool.map((it) => it.section))].filter((s) => !PALETTE_SECTIONS.includes(s)))) {
      const part = pool.filter((it) => it.section === s);
      if (q) part.sort((a, b) => (contains(b) - contains(a)) || a.label.length - b.label.length);
      shown.push(...part);
    }
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.replaceChildren();
    let last = null;
    shown.forEach((it, i) => {
      if (it.section !== last) {
        last = it.section;
        const h = document.createElement('div');
        h.className = 'ps';
        h.textContent = it.section;
        list.appendChild(h);
      }
      const row = document.createElement('div');
      row.className = `row${i === sel ? ' sel' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === sel));
      const lab = document.createElement('span');
      lab.className = 'pl';
      lab.textContent = it.label;
      row.appendChild(lab);
      if (it.detail) { const d = document.createElement('span'); d.className = 'pd'; d.textContent = it.detail; row.appendChild(d); }
      if (it.chip) { const c = document.createElement('span'); c.className = `pc ${it.chipCls || ''}`; c.textContent = it.chip; row.appendChild(c); }
      if (it.keys) row.appendChild(keycaps(it.keys));
      row.onmousemove = () => { if (sel !== i) { sel = i; draw(); } };
      row.onclick = (e) => pick(it, e);
      list.appendChild(row);
    });
    if (!shown.length) {
      const r = document.createElement('div');
      r.className = 'row empty';
      r.textContent = q ? 'Nothing matches' : (empty || 'Nothing here');
      list.appendChild(r);
    }
    hint.replaceChildren();
    const keys = document.createElement('span');
    keys.innerHTML = (footer && footer.keys) || '<b>↑ ↓</b> move &nbsp; <b>↵</b> run &nbsp; <b>esc</b> close';
    const count = document.createElement('span');
    count.className = 'pcount';
    count.textContent = footer && footer.count ? footer.count(shown, q) : `${shown.length} results`;
    hint.append(keys, count);
    const s = list.querySelector('.row.sel');
    if (s) s.scrollIntoView({ block: 'nearest' });
  };
  // Close first, then run: commands that check the focused text box (⌘Z's undo-move) or open their own box (askText,
  // ⌘P) must not find the palette still there.
  const pick = (it, e) => { closePalette(); it.run(e || {}); };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[sel]) pick(shown[sel], e); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    e.stopPropagation();
  });
  el.addEventListener('mousedown', (e) => { if (e.target === el) closePalette(); });
  draw();
  input.focus();
  return { el, input, redraw: draw };
}

// Go to a pane (switching tab and project if needed); zoom: show it zoomed.
function paletteGoTo(p, zoom) {
  if (!p || !p.alive) return;
  if (p.tab !== cur) switchTab(p.tab);
  setFocus(p);
  if (zoom && p.tab.zoomed !== p) toggleZoom(p);
  p.term.focus();
}

// Turning broadcast on asks first when any pane in the tab is busy with a program: from the menu, ⌘⇧B and the palette
// alike (commands.broadcast is this function; it used to ask from the palette only). Turning it off never asks.
async function paletteBroadcast() {
  if (!broadcast && cur) {
    const busy = cur.panes.filter((p) => p.info && p.info.busy);
    if (busy.length) {
      const ok = await window.term.confirm({
        message: `Broadcast to ${plural(cur.panes.length, 'pane')}, including ${busy.length === 1 ? 'one that is running a program' : `${busy.length} that are running programs`}?`, // wording
        detail: `Everything you type goes to every pane in this tab, including ${[...new Set(busy.map((p) => cmdName(p.info.cmd)))].join(', ')}. ⌘⇧B turns it off.`,
        button: 'Broadcast',
      });
      if (!ok) { cur && cur.focused && cur.focused.term.focus(); return; }
    }
  }
  toggleBroadcast();
}
commands.broadcast = paletteBroadcast; // the menu item and ⌘⇧B ask too

// Stage 2 of "Move pane to tab…": the same destinations as the pane's title-bar menu (paneMenu).
function paletteMoveTo(pane) {
  if (!pane || !pane.alive) return;
  const here = pane.tab.project;
  const items = [
    ...projectTabs(here).filter((t) => t !== pane.tab).map((t) => ({ label: `${projectTabs(here).indexOf(t) + 1}  ${t.name}`, detail: plural(t.panes.length, 'pane'), section: here ? here.name : 'Tabs', run: () => movePane(pane, t, { follow: true }) })),
    ...(pane.tab.panes.length > 1 || tabs.length > 1 ? [{ label: 'New tab', section: here ? here.name : 'Tabs', run: async () => movePane(pane, await addTab(0, undefined, undefined, pane.tab.project), { follow: true }) }] : []),
    ...projects.filter((pr) => pr !== here).flatMap((pr) => [
      ...projectTabs(pr).map((t) => ({ label: `${pr.name} › ${t.name}`, detail: plural(t.panes.length, 'pane'), section: pr.name, run: () => movePane(pane, t, { follow: true }) })),
      { label: `${pr.name} › New tab`, section: pr.name, run: async () => movePane(pane, await addTab(0, undefined, undefined, pr), { follow: true }) },
    ]),
  ];
  paletteBox({
    placeholder: `Move pane #${pane.id}${pane.name ? ` ${pane.name}` : ''} to…`,
    items,
    empty: 'No other tab to move it to',
    footer: { keys: '<b>↑ ↓</b> move &nbsp; <b>↵</b> move it there (⌘Z undoes) &nbsp; <b>esc</b> close', count: (s) => plural(s.length, 'place') },
  });
}

// The palette's rows: commands (from COMMAND_LABELS), then the live things: panes, tabs, projects, colours.
function paletteItems() {
  const items = [];
  const busyHere = cur ? cur.panes.filter((p) => p.info && p.info.busy).length : 0;
  for (const [id, label, section, keys] of commandRows()) {
    if (!id || !section || id === 'palette' || id.endsWith('*')) continue;
    const it = { label, section, keys, search: [label, id], run: () => commands[id]() };
    if (id === 'next-attention') { const n = waitingCounts().total; if (n) it.detail = `${n} waiting`; }
    if (id === 'broadcast') {
      if (broadcast) it.label = 'Stop broadcasting typing';
      else if (cur) { it.label = `Broadcast typing to all ${plural(cur.panes.length, 'pane')}`; if (busyHere) it.detail = `${busyHere} running: asks first`; }
      it.search.push('broadcast');
      it.run = () => paletteBroadcast();
    }
    if (id === 'next-theme') { it.label = `Theme: ${themeName}`; it.detail = `${Object.keys(THEMES).length} themes · ↵ next`; it.search.push('theme', 'colour theme'); }
    if (id === 'move-pane' && !(cur && cur.focused)) continue;
    items.push(it);
  }
  // "Move pane to tab…" is the palette's own (no menu item); listed unless another package adds a real command.
  if (!('move-pane' in commands) && cur && cur.focused) items.push({ label: 'Move pane to tab…', section: 'Panes & tabs', search: ['Move pane to tab', 'move'], run: () => paletteMoveTo(cur && cur.focused) });
  // Projects: switch to each open one; colours of this one.
  if (labelPresent('project-*')) projects.filter((pr) => pr !== curProject).forEach((pr) => {
    const n = projectCounts(pr).total;
    items.push({ label: `Switch to project: ${pr.name}`, detail: `${plural(projectTabs(pr).length, 'tab')}${n ? ` · ● ${n} waiting` : ''}`, keys: projects.indexOf(pr) < 8 ? `⌘⌥${projects.indexOf(pr) + 1}` : '', section: 'Projects', search: [`switch project ${pr.name}`, pr.name], run: () => switchProject(pr) });
  });
  if (labelPresent('project-accent-*') && curProject) ACCENT_NAMES.slice(1).forEach((c, i) => {
    if (`project-accent-${i + 1}` in commands) items.push({ label: `Project colour: ${c}`, section: 'Projects', search: [`project colour ${c}`, `project color ${c}`], queryOnly: true, run: () => commands[`project-accent-${i + 1}`]() });
  });
  // Tabs (only when typing): ↵ goes there.
  tabs.forEach((t) => {
    const n = projectTabs(t.project).indexOf(t) + 1;
    items.push({ label: t.name, detail: `${t.project && t.project !== curProject ? `${t.project.name} · ` : ''}${plural(t.panes.length, 'pane')}`, keys: t.project === curProject && n < 9 ? `⌘${n}` : '', section: 'Tabs', queryOnly: true, search: [t.name, t.project ? `${t.project.name} ${t.name}` : ''], run: () => switchTab(t) });
  });
  // Panes (only when typing): by name, folder, program, tab, project or #id. ↵ goes there, ⌘↵ zooms it.
  allPanes().forEach((p) => {
    const i = p.info || {};
    const prog = i.busy ? cmdName(i.cmd) : '';
    const st_ = currentStatus(p);
    items.push({
      label: `#${p.id}${p.name ? ` ${p.name}` : ''}`,
      detail: [p.tab.project && p.tab.project.name, p.tab.name, prog, p.where].filter(Boolean).join(' · '),
      chip: st_ ? st_.label : '',
      chipCls: st_ ? st_.cls : '',
      section: 'Panes',
      queryOnly: true,
      pane: p,
      search: [p.name, p.where, i.cwd, prog, p.tab.name, p.tab.project && p.tab.project.name, `#${p.id}`, p.title],
      run: (e) => paletteGoTo(p, !!e.metaKey),
    });
  });
  return items;
}

// ⌘⇧P (View › Command Palette…, and the toolbar's ⌘⇧P button once package A lands). Pressed again, it closes.
function openPalette() {
  if (palette) return closePalette();
  const items = paletteItems();
  const nCmd = items.filter((it) => !it.queryOnly && !it.pane).length;
  const nPane = allPanes().length;
  paletteBox({
    placeholder: 'Type a command, a pane name, or a folder…',
    items,
    footer: {
      keys: '<b>↑↓</b> move &nbsp; <b>↵</b> run &nbsp; <b>⌘↵</b> zoom pane &nbsp; <b>esc</b> close',
      count: (shown, q) => (q ? plural(shown.length, 'result') : `${plural(nCmd, 'command')} · ${plural(nPane, 'pane')}`),
    },
  });
}

// ---- ⌘/: the shortcut sheet, built from the same table; searchable ----
let shortcutSheet = null;
function closeShortcuts({ refocus = true } = {}) {
  if (!shortcutSheet) return;
  shortcutSheet.remove();
  shortcutSheet = null;
  if (refocus && cur && cur.focused) cur.focused.term.focus();
}
function openShortcuts() {
  if (shortcutSheet) return closeShortcuts();
  closePalette({ refocus: false });
  if (typeof launcher !== 'undefined' && launcher) closeLauncher();
  const rows = commandRows().filter(([id, , section, keys]) => section && keys && id !== 'undo-key' && id !== 'redo-key');
  const el = document.createElement('div');
  el.id = 'shortcuts';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Keyboard shortcuts');
  el.innerHTML = '<div class="box"><div class="sh-head"><span class="sh-title">Keyboard shortcuts</span><input spellcheck="false" placeholder="⌕ Search shortcuts" aria-label="Search shortcuts" /><span class="sh-esc">esc</span></div><div class="sh-body"></div><div class="hint"><span>⌘K works in a pane; ⌘⌫, F2, ⌘⇧N in the file explorer; every other shortcut is also in the menu bar. <b>⌘⇧P</b> lists all commands.</span></div></div>';
  const input = el.querySelector('input');
  const body = el.querySelector('.sh-body');
  document.body.appendChild(el);
  shortcutSheet = el;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const m = paletteMatch(q);
    body.replaceChildren();
    const sections = [...new Set(rows.map((r) => r[2]))];
    for (const s of sections) {
      const part = rows.filter((r) => r[2] === s && (!q || m(r[1]) || m(r[3])));
      if (!part.length) continue;
      const g = document.createElement('div');
      g.className = 'sh-group';
      const h = document.createElement('div');
      h.className = 'ps';
      h.textContent = s;
      g.appendChild(h);
      for (const [, label, , keys] of part) {
        const r = document.createElement('div');
        r.className = 'sh-row';
        const l = document.createElement('span');
        l.textContent = label;
        r.append(l, keycaps(keys));
        g.appendChild(r);
      }
      body.appendChild(g);
    }
    if (!body.children.length) { const r = document.createElement('div'); r.className = 'sh-row empty'; r.textContent = 'Nothing matches'; body.appendChild(r); }
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeShortcuts(); }
    e.stopPropagation();
  });
  el.addEventListener('mousedown', (e) => { if (e.target === el) closeShortcuts(); });
  draw();
  input.focus();
}

// A menu key (⌘P, a Rename… box) can open the launcher's own box while the palette or the sheet is up: they give way
// to it rather than stack (openLauncher and askText are not edited).
new MutationObserver((list) => {
  if (!palette && !shortcutSheet) return;
  if (list.some((m) => [...m.addedNodes].some((n) => n.id === 'launcher'))) { closePalette({ refocus: false }); closeShortcuts({ refocus: false }); }
}).observe(document.body, { childList: true });

commands.palette = openPalette;
commands.shortcuts = openShortcuts;
window.openPalette = openPalette;
window.openShortcuts = openShortcuts;

// ================= Integration (overview + chrome + palette), 19 Dec 2026 =================
// Glue that needs more than one package. Keep this block last; later packages (first run) go after it.
// Palette › "Merge this tab into…" (row 'merge-tab'): pick a tab, then mergeTab (overview package): one Undo entry.
function paletteMergeTab(tab = cur) {
  if (!tab || !tabs.includes(tab)) return;
  const here = tab.project;
  const n = (t) => plural(t.panes.length, 'pane');
  const items = [
    ...projectTabs(here).filter((t) => t !== tab).map((t) => ({ label: `${projectTabs(here).indexOf(t) + 1}  ${t.name}`, detail: n(t), section: here.name, run: () => mergeTab(tab, t, { follow: true }) })),
    ...projects.filter((pr) => pr !== here).flatMap((pr) => projectTabs(pr).map((t) => ({ label: `${pr.name} › ${t.name}`, detail: n(t), section: pr.name, run: () => mergeTab(tab, t, { follow: true }) }))),
  ];
  paletteBox({
    placeholder: `Merge tab "${tab.name}" (${n(tab)}) into…`,
    items,
    empty: 'No other tab to merge it into',
    footer: { keys: '<b>↑ ↓</b> move &nbsp; <b>↵</b> merge into it (⌘Z undoes) &nbsp; <b>esc</b> close', count: (s) => plural(s.length, 'tab') },
  });
}
commands['merge-tab'] = () => paletteMergeTab(cur);
// Integration, part 2. Edit › Undo / Redo name the last action: Undo Merge, Undo Reorder, else Undo Move. Merge and
// reorder entries are tagged here (wrapping mergeTab / reorderTab), and main.js is told whenever the history changes.
const undoKindOf = (e) => (e && e.label) || 'Move';
// the entry ⌘Z would act on: the newest one that can still apply (replay drops the others).
const liveTop = (stack) => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].some(stepLive)) return stack[i]; return null; };
let undoSent = '';
function sendUndoLabels() {
  const u = undoKindOf(liveTop(moveHistory));
  const r = undoKindOf(liveTop(moveRedo));
  if (`${u}|${r}` === undoSent) return;
  undoSent = `${u}|${r}`;
  window.term.undoLabels({ undo: `Undo ${u}`, redo: `Redo ${r}` });
}
{ const f = pushMove; pushMove = function (steps) { f(steps); sendUndoLabels(); }; } // eslint-disable-line no-func-assign
// replay hands a fresh array to the other stack: carry the entry's tag (Merge, Reorder) across, so Redo names it too.
{ const f = replay; replay = async function (from, to, ...a) { nextEntry(from); /* drop dead entries first (replay does the same), so the label is read from the entry that is replayed */ const tag = from.length ? from[from.length - 1].label : undefined; const r = await f(from, to, ...a); if (r && tag && to.length) to[to.length - 1].label = tag; sendUndoLabels(); return r; }; } // eslint-disable-line no-func-assign
{ const f = mergeTab; mergeTab = async function (...a) { const top = moveHistory[moveHistory.length - 1]; const r = await f(...a); const now = moveHistory[moveHistory.length - 1]; if (r && now && now !== top) now.label = 'Merge'; sendUndoLabels(); return r; }; } // eslint-disable-line no-func-assign
{ const f = reorderTab; reorderTab = function (...a) { const top = moveHistory[moveHistory.length - 1]; const r = f(...a); const now = moveHistory[moveHistory.length - 1]; if (r && now && now !== top) now.label = 'Reorder'; sendUndoLabels(); return r; }; } // eslint-disable-line no-func-assign
window.addEventListener('focus', () => { undoSent = ''; sendUndoLabels(); }); // the menu follows the focused window

// The shortcut sheet lists commands that have a shortcut; Help › Welcome and the guided demo have none, so they get a
// small Help group of their own (same markup as the sheet's groups, filtered by its search).
{
  const f = openShortcuts;
  openShortcuts = function (...a) { // eslint-disable-line no-func-assign
    const r = f(...a);
    const el = shortcutSheet;
    if (!el) return r;
    const body = el.querySelector('.sh-body');
    const input = el.querySelector('input');
    const extra = [['Welcome to Runcom', 'Help menu'], ['Try Runcom with agents (guided demo)', '⌘⇧P › demo']];
    const add = () => {
      const q = input.value.trim().toLowerCase();
      const m = paletteMatch(q);
      const part = extra.filter(([l]) => !q || m(l.toLowerCase()) || m(l));
      if (!part.length) return;
      const empty = body.querySelector('.sh-row.empty');
      if (empty) empty.remove();
      const g = document.createElement('div');
      g.className = 'sh-group';
      const h = document.createElement('div');
      h.className = 'ps';
      h.textContent = 'Help';
      g.appendChild(h);
      for (const [label, where] of part) {
        const row = document.createElement('div');
        row.className = 'sh-row';
        const l = document.createElement('span');
        l.textContent = label;
        const k = document.createElement('span');
        k.className = 'kcs';
        k.textContent = where;
        row.append(l, k);
        g.appendChild(row);
      }
      body.appendChild(g);
    };
    add();
    input.addEventListener('input', add);
    return r;
  };
  commands.shortcuts = openShortcuts;
  window.openShortcuts = openShortcuts;
}

// ================= First run: welcome card, "where is your code?", guided demo =================
// Shown once, on a launch with no saved session (see the start line above); Help › Welcome to Runcom shows it again.
// Everything here is new: it watches the app by wrapping renderStatus and control.driver (at the end), never by
// editing them. All state is local (localStorage).
const FR_KEY = 'onboarding.v1';
const FR_AGENTS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
const FR_STANDIN = 'stand-in';
const frEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let frCard = null; // the first-run card on screen: { id, el, close }
let frAgentsP = null; // the agent detection, run once
let frOrigProject = null; // ⌘P as it was before the first-run wrapper (set at the end)
const frProjectCmd = () => frOrigProject && frOrigProject();

// ?panes= (GRIDTERM_PANES) is for tests: it skips the card, as does a window opened after the first run.
// Review m1: only a genuinely fresh profile, and only its first window: main says fresh=1 for the first window of a launch
// whose user-data folder has no saved session; this window's localStorage must also have been empty when it started.
// A new window of an existing user (⌘N) never gets the card and keeps the usual 4 panes.
function firstRunDue() {
  const q = new URLSearchParams(location.search);
  return !localStorage.getItem(FR_KEY) && !q.has('panes') && q.get('fresh') === '1' && !PROFILE_HAD_STATE;
}
function frFocusShell() {
  const p = cur && cur.focused;
  if (p && p.alive) p.term.focus();
}

// A card over a dim backdrop: role=dialog, focus kept inside (Tab / ⇧Tab wrap), Esc closes it.
function frOverlay(id, html, { onEsc, label, className = '' } = {}) {
  if (frCard) frCard.close(true);
  const el = document.createElement('div');
  el.id = id;
  el.className = 'fr-overlay';
  el.innerHTML = `<div class="fr-card ${className}" role="dialog" aria-modal="true"${label ? ` aria-labelledby="${label}"` : ''}>${html}</div>`;
  document.body.appendChild(el);
  const card = { id, el, closed: false };
  card.close = (silent) => {
    if (card.closed) return;
    card.closed = true;
    el.remove();
    if (frCard === card) frCard = null;
    if (!silent) frFocusShell();
  };
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); (onEsc || card.close)(); return; }
    if (e.key === 'Tab') {
      const f = [...el.querySelectorAll('button:not([disabled]), [tabindex="0"], input')].filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? f[f.length - 1] : f[i - 1]) : (i < 0 || i === f.length - 1 ? f[0] : f[i + 1]);
      next.focus();
      e.preventDefault();
    }
    e.stopPropagation(); // keys in the card never reach the terminal under it
  });
  // The choice with focus is also marked with a class, so it shows even before the window itself has focus.
  el.addEventListener('focusin', (e) => { el.querySelectorAll('.fr-cur').forEach((x) => x.classList.remove('fr-cur')); e.target.classList.add('fr-cur'); });
  // A click on the backdrop keeps the card (it is one keypress away from closing: Esc).
  el.addEventListener('mousedown', (e) => { if (e.target === el) e.preventDefault(); });
  frCard = card;
  return card;
}
// ↑ / ↓ move between a card's choices.
function frArrows(card, sel) {
  card.el.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const opts = [...card.el.querySelectorAll(sel)];
    const i = opts.indexOf(document.activeElement);
    const n = opts[(i + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length];
    if (n) n.focus();
    e.preventDefault();
  }, true);
}

// ----- Which agents are on the PATH (main.js agents:detect: `command -v`, `--version`, no network) -----
function frDetectAgents() {
  if (!frAgentsP) frAgentsP = (window.term.detectAgents ? window.term.detectAgents() : Promise.resolve([])).catch(() => []);
  return frAgentsP;
}
// Versions that report their state (OSC 7501): Claude Code ≥ 2.1.295, Codex ≥ 0.163.0, OpenCode 2.
function frReportsState(a) {
  const m = String(a.version || '').match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  const v = [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
  const min = { claude: [2, 1, 295], codex: [0, 163, 0], opencode: [2, 0, 0] }[a.name];
  if (!min) return null;
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
}
function frAgentLine(list) {
  const found = list.filter((a) => a.found);
  if (!list.length) return 'could not check';
  const parts = list.map((a) => {
    if (!a.found) return `${frEsc(a.name)} <span class="fr-no">not found</span>`;
    const ok = frReportsState(a);
    return `${frEsc(a.name)} ${ok === false ? `<span class="fr-warn">update it to see status badges</span>` : '<span class="fr-ok">✓ reports its state</span>'}`;
  });
  return parts.join(' · ') + (found.length ? '' : ' <span class="fr-no">· the demo uses a scripted stand-in</span>');
}

// ----- The welcome card -----
// The welcome card in plain words: one primary button, two quiet choices. The "Found on your PATH" box
// is gone; one line appears only when Claude Code is found and too old to report its state. The primary button does what
// "Open a project" did (the folder picker and "start Claude there" are the next step), so its line under it says only that.
function showWelcome() {
  localStorage.setItem(FR_KEY, 'done'); // shown once, whatever is picked (Help › Welcome to Runcom shows it again)
  const card = frOverlay('welcome', `
    <div class="fr-hello">Welcome to Runcom</div>
    <h2 id="fr-welcome-h">Get more done with Claude, without getting lost.</h2>
    <p class="fr-lead">Start with one Claude. When you want two things done at once, add a helper. Runcom tells you when one says it needs you.</p>
    <button class="fr-opt fr-primary" data-act="open"><span class="fr-ic">▶</span><span class="fr-tx"><b>Pick a folder to work in</b>Runcom opens a terminal there. Type claude to start Claude.</span><kbd>↵</kbd></button>
    <button class="fr-opt" data-act="demo"><span class="fr-ic">◆</span><span class="fr-tx"><b>Show me around (3 minutes)</b>A practice run in a new folder that Runcom makes. No AI or account needed.</span></button>
    <div class="fr-alt"><button class="fr-link" data-act="term">Just give me a terminal</button><kbd>esc</kbd></div>
    <div class="fr-old" role="status" hidden>Your Claude Code is a little old, so Runcom can’t show what each Claude is doing. Updating it fixes that.</div>
    <div class="fr-foot"><span>Runcom’s own code sends nothing over the network. Bring this back any time: Help › Welcome to Runcom.</span></div>`,
  { label: 'fr-welcome-h', className: 'fr-welcome', onEsc: () => frWelcomeAct('term') });
  frArrows(card, '.fr-opt');
  card.el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => frWelcomeAct(b.dataset.act)));
  card.el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 't' || e.key === 'T') { e.preventDefault(); frWelcomeAct('demo'); }
  }, true);
  card.el.querySelector('.fr-opt').focus();
  frDetectAgents().then((list) => {
    const c = list.find((a) => a.name === 'claude' && a.found);
    if (!card.closed && c && frReportsState(c) === false) card.el.querySelector('.fr-old').hidden = false;
  });
  return card;
}
function frWelcomeAct(act) {
  if (frCard && frCard.id === 'welcome') frCard.close(act !== 'term');
  if (act === 'open') frOpenProject();
  else if (act === 'demo') startDemo();
  else { frFocusShell(); frShowTip(); }
}

// ----- "Where do you keep your code?": the projects folder ⌘P lists (localStorage projects.root) -----
const FR_CODE_DIRS = ['Projects', 'code', 'dev', 'src', 'Developer', 'GitHub'];
async function askCodeFolder() {
  const found = await Promise.all(FR_CODE_DIRS.map(async (n) => {
    const dir = `${HOME}/${n}`;
    const r = await window.term.list(dir, false).catch(() => null);
    return { dir, ok: !!(r && r.ok), folders: r && r.ok ? r.items.filter((d) => d.dir).length : 0 };
  }));
  const have = found.filter((f) => f.ok);
  const current = localStorage.getItem('projects.root');
  let pick = current && have.some((f) => f.dir === current) ? current : (have.find((f) => f.folders) || have[0] || {}).dir || null;
  return new Promise((resolve) => {
    let done = false;
    const finish = (dir) => {
      if (done) return;
      done = true;
      if (dir) { localStorage.setItem('projects.root', dir); localStorage.setItem('projects.asked', '1'); }
      card.close(!!dir);
      resolve(dir || null);
    };
    const card = frOverlay('fr-code', `
      <div class="fr-hd"><h2 id="fr-code-h">Where do you keep your code?</h2><p>⌘P lists the folders in it, and their subfolders.</p></div>
      <div class="fr-list" role="radiogroup" aria-labelledby="fr-code-h">
        ${have.map((f) => `<button class="fr-it" role="radio" data-dir="${frEsc(f.dir)}"><span class="fr-rad"></span>${frEsc(tilde(f.dir))}<span class="fr-ct">${plural(f.folders, 'folder')}</span></button>`).join('')}
        <button class="fr-it" role="radio" data-choose="1"><span class="fr-rad"></span>Choose another folder…<span class="fr-ct"></span></button>
        ${found.filter((f) => !f.ok).map((f) => `<div class="fr-it fr-off"><span class="fr-rad"></span>${frEsc(tilde(f.dir))}<span class="fr-ct">doesn’t exist</span></div>`).join('')}
      </div>
      <div class="fr-ft"><span>Looked in ${FR_CODE_DIRS.map((n) => `~/${n}`).join(', ')}</span><span class="fr-sp"></span><button class="fr-sbtn" data-act="cancel">Cancel</button><button class="fr-pbtn" data-act="use"></button></div>`,
    { label: 'fr-code-h', className: 'fr-code', onEsc: () => finish(null) });
    const useBtn = card.el.querySelector('[data-act="use"]');
    const draw = () => {
      card.el.querySelectorAll('.fr-it[role="radio"]').forEach((b) => {
        const on = !!b.dataset.dir && b.dataset.dir === pick;
        b.classList.toggle('sel', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      useBtn.textContent = pick ? `Use ${tilde(pick)} ↵` : 'Use this folder ↵';
      useBtn.disabled = !pick;
    };
    const choose = async () => {
      const dir = await window.term.pickFolder().catch(() => null);
      if (dir) finish(dir);
    };
    card.el.querySelectorAll('.fr-it[role="radio"]').forEach((b) => {
      b.addEventListener('click', () => { if (b.dataset.choose) choose(); else { pick = b.dataset.dir; draw(); } });
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' && b.dataset.dir) { e.preventDefault(); e.stopPropagation(); finish(b.dataset.dir); } });
      b.addEventListener('focus', () => { if (b.dataset.dir) { pick = b.dataset.dir; draw(); } });
    });
    card.el.querySelector('[data-act="cancel"]').addEventListener('click', () => finish(null));
    useBtn.addEventListener('click', () => finish(pick));
    frArrows(card, '.fr-it[role="radio"]');
    draw();
    (card.el.querySelector('.fr-it.sel') || card.el.querySelector('.fr-it[role="radio"]')).focus();
  });
}
// Open a project: asks where the code is the first time (or when the default ~/Projects doesn't exist), then ⌘P.
async function frOpenProject() {
  if (!localStorage.getItem('projects.asked')) {
    const dir = await askCodeFolder();
    if (!dir) { frFocusShell(); return; }
  }
  frProjectCmd();
}

// ----- The tip bar after "Just a terminal" (goes away after ⌘D or ⌘P has been used twice, or with ✕) -----
let frTipUses = 0;
function frShowTip() {
  if (document.documentElement.classList.contains('ux-new')) return; // a new profile has the labelled buttons instead of this tip
  if (localStorage.getItem('onboarding.tip') || document.getElementById('fr-tip')) return;
  const el = document.createElement('div');
  el.id = 'fr-tip';
  el.setAttribute('role', 'note');
  el.innerHTML = '<span class="fr-t">Tip</span><span><kbd>⌘D</kbd> adds a pane · <kbd>⌘P</kbd> opens a project · <kbd>⌘⇧P</kbd> shows every command</span><span class="fr-sp"></span><button aria-label="Dismiss tip">✕</button>';
  el.querySelector('button').addEventListener('click', () => frHideTip());
  const st = document.getElementById('status');
  if (st) st.parentNode.insertBefore(el, st); else document.body.appendChild(el);
  window.dispatchEvent(new Event('resize'));
}
function frHideTip() {
  const el = document.getElementById('fr-tip');
  if (!el) return;
  el.remove();
  localStorage.setItem('onboarding.tip', 'done');
  window.dispatchEvent(new Event('resize'));
  frFocusShell();
}
function frTipUsed() { if (document.getElementById('fr-tip') && ++frTipUses >= 2) frHideTip(); }

// ================= The guided demo: a driver and two workers in ~/Runcom Demo =================
// Copies the bundled sample project (assets/demo) to a new scratch folder, opens it as its own project with a tab of
// three panes there, starts the chosen agent (or the scripted stand-in) in the first, and types a request without
// pressing Enter. Coach marks follow what really happens: the driver badge, the first worker working, the first
// "needs you", the driver done. Commands are only ever typed into the demo tab's own panes, in the scratch folder.
let demo = null;
const DEMO_STEPS = [
  null,
  { label: 'driver at work' },
  { label: 'workers busy' },
  { label: 'answer a question' },
  { label: 'results back' },
];
function demoAlive() { return demo && tabs.includes(demo.tab); }
function demoRequest(d) {
  const t = d.tests.id, o = d.docs.id;
  const who = d.agent === FR_STANDIN ? 'an agent' : d.agent;
  return `Use the other panes. In pane #${t} (tests), start ${who} and have it run the tests and fix the bug that makes them fail (briefs/fix-test.txt is a ready brief). `
    + `In pane #${o} (docs), start ${who} and have it write docs/cart.md (briefs/write-docs.txt). Wait for both and tell me what changed.`
    + (d.agent === FR_STANDIN ? '' : ` Use only panes #${t} and #${o}; do not read any other pane.`); // a real agent looked at the person's own pane
}

// The consent screen: what opens, where it writes, what it spends. Resolves to the agent's name, or null.
async function demoConsent() {
  const list = await frDetectAgents();
  const found = list.filter((a) => a.found && (a.name === 'claude' || a.name === 'codex'));
  const choices = [FR_STANDIN, ...found.map((a) => a.name)];
  let agent = choices[0];
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; card.close(!!v); resolve(v); };
    const card = frOverlay('fr-demo', `
      <h2 id="fr-demo-h">Show me around</h2>
      <p>Runcom makes a small practice folder, <code>~/Runcom Demo</code>, with three panes. One pane asks the other two to fix a bug and write a page. You press Return to begin and give Runcom your permission. If an agent asks something, a card says which key.</p>
      <div class="fr-agent" role="radiogroup" aria-label="Agent"><span class="fr-lab">Agent</span>${choices.map((c) => `<button class="fr-ch" role="radio" data-agent="${frEsc(c)}">${c === FR_STANDIN ? 'Practice run: no AI, no account' : frEsc(c)}</button>`).join('')}</div>
      <div class="fr-warn-box"><span>⚠</span><span class="fr-cost"></span></div>
      <div class="fr-ft"><span class="fr-sp"></span><button class="fr-sbtn" data-act="cancel">Cancel</button><button class="fr-pbtn" data-act="start">Start ↵</button></div>`,
    { label: 'fr-demo-h', className: 'fr-demo', onEsc: () => finish(null) });
    const draw = () => {
      card.el.querySelectorAll('.fr-ch').forEach((b) => { const on = b.dataset.agent === agent; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
      card.el.querySelector('.fr-cost').innerHTML = agent === FR_STANDIN
        ? '<b>No AI and no account.</b> The stand-in is a short script that behaves like an agent, so you can see how Runcom works. Nothing outside <code>~/Runcom Demo</code> is touched, and you can delete the folder at the end.'
        : `<b>Uses your ${frEsc(FR_AGENTS[agent] || agent)} account.</b> A short run, a few requests. Nothing outside <code>~/Runcom Demo</code> is touched, and you can delete the folder at the end.`;
    };
    card.el.querySelectorAll('.fr-ch').forEach((b) => b.addEventListener('click', () => { agent = b.dataset.agent; draw(); }));
    card.el.querySelector('[data-act="cancel"]').addEventListener('click', () => finish(null));
    card.el.querySelector('[data-act="start"]').addEventListener('click', () => finish(agent));
    draw();
    card.el.querySelector('[data-act="start"]').focus();
  });
}

async function startDemo() {
  if (demoAlive()) { switchTab(demo.tab); demoCoachRefresh(); return; }
  const agent = await demoConsent();
  if (!agent) { frFocusShell(); return; }
  const res = await window.term.demoCreate().catch((err) => ({ ok: false, error: err.message }));
  if (!res || !res.ok) { notice(`⚠ Could not make the demo folder: ${(res && res.error) || 'unknown error'}`, true); return; }
  const dir = res.path;
  const pr = addProject({ root: dir });
  const tab = await addTab(3, 'demo', dir, pr);
  const [driver, tests, docs] = tab.panes;
  // "driver" is reserved as a pane name (runcom msg driver), so the driver pane is known by its ◆ badge.
  const free = (base) => { let n = base; for (let i = 2; allPanes().some((p) => p.name === n); i++) n = `${base}${i}`; return n; };
  setName(tests, free('tests'));
  setName(docs, free('docs'));
  demo = { tab, dir, agent, driver, tests, docs, seen: new Set(), shown: 0, typed: false, enterAt: 0, coach: null, timer: null, ended: false };
  demoOverviewAway();
  localStorage.setItem('tour.dir', dir);
  driver.term.onData((d) => { if (demo && demo.driver === driver && demo.typed && d.includes('\r') && !demo.enterAt) { demo.enterAt = Date.now(); demoWatchSilence(); } });
  demo.timer = setInterval(demoTick, 400);
  demoProgress();
  setFocus(driver);
  // Wait for the shells to come up, then start the agent in the driver pane: visible, as if typed.
  await new Promise((r) => setTimeout(r, 700));
  if (!demoAlive() || !driver.alive || !driver.id) return;
  if (agent === FR_STANDIN) {
    window.term.write(driver.id, `${shellQuote(`${dir}/demo-agent`)} driver ${tests.id} ${docs.id}\r`); // absolute path, so a profile that cd's elsewhere still finds it // the request is typed when it says it is ready (idle)
  } else {
    window.term.write(driver.id, `${agent}\r`); // the folder is set up already (main.js demo:create)
  }
  demoCoach(0);
  setTimeout(saveSession, 500);
}
// Type the request into the driver, without Enter.
function demoTypeRequest() {
  if (!demoAlive() || !demo.driver.alive || !demo.driver.id || demoQuestion(demo.driver)) return;
  window.term.write(demo.driver.id, demoRequest(demo));
  demo.typed = true;
  demo.driver.term.focus();
  demoCoach(0);
}
// No state report 60 s after the request was sent: badges won't appear with this agent. The demo still works.
function demoWatchSilence() {
  const at = demo.enterAt;
  setTimeout(() => {
    if (!demoAlive() || demo.ended || demo.enterAt !== at || demo.agent === FR_STANDIN || demo.reported) return;
    if (demo.coachStep === 0) demoCoach('silent');
  }, 60000);
}
// A real event: tick its step in the status line and show its coach mark (never an earlier one after a later one).
function demoEvent(n, pane) {
  if (!demoAlive() || demo.seen.has(n)) return;
  demo.seen.add(n);
  demo.anchorPane = demo.anchorPane || {};
  demo.anchorPane[n] = pane;
  demoProgress();
  if (n > demo.shown && !demo.ended) demoCoach(n);
  // Step 4 says "press ⌘↵ on the driver": put the keyboard in the driver so that it is true.
  if (n === 4 && !demo.ended && cur === demo.tab && demo.driver.alive) { setFocus(demo.driver); demo.driver.term.focus(); }
}
function demoStatusHook(p) {
  if (!demo || !demo.tab || p.tab !== demo.tab) return;
  const st = currentStatus(p);
  if (p === demo.driver && p.proto) demo.reported = true;
  if (p === demo.driver && demo.agent === FR_STANDIN && !demo.typed && p.proto === 'idle') demoTypeRequest();
  if (!st) return demoCoachRefresh();
  // A request the person typed themselves counts as sent too.
  if (p === demo.driver && st.cls === 'working' && !demo.enterAt) demo.enterAt = Date.now();
  // A question before the request is sent is a start-up question (trust this folder), not step 3: step 0 handles it.
  const startUp = p === demo.driver && !demo.enterAt && !demo.seen.size;
  if (st.cls === 'working' && p !== demo.driver) demoEvent(2, p);
  // The stand-in reports its questions; a guess from the screen while its command is still starting is not one.
  if (st.cls === 'needs_input' && !startUp && (demo.agent !== FR_STANDIN || p.proto)) demoEvent(3, p);
  if (st.cls === 'done' && p === demo.driver && !startUp) demoEvent(4, p);
  if (st.cls === 'failed' && p === demo.driver && !demo.seen.has(1) && demo.coachStep !== 'failed' && !demo.ended) demoCoach('failed');
  demoCoachRefresh();
}
function demoDriverHook(a) {
  if (!demo || !demo.tab) return;
  const p = byId.get(a.from);
  if (p && p.tab === demo.tab) demoEvent(1, p);
}

// The coach mark: anchored to an element, read out politely, moved with the layout, hidden outside the demo tab.
// Every card: one thing to do, the key named, and what happens next. All the wording is here.
const K = (k) => `<kbd>${k}</kbd>`;
const AFTER_SEND = 'Runcom then asks your permission, maybe more than once. Each time, click the button that starts with <b>“Let it”</b>. (The first time, click <b>I understand</b> before that.) Do not press Return there: it means Not now.';
const TOUR_TEXT = {
  starting: (who) => `<b>${who} is starting.</b> Press nothing: the next card comes by itself.`,
  // start-up questions, asked in the driver pane before the request is sent
  trustDown: () => `<b>Press the Down arrow (${K('↓')}), then ${K('Return')}.</b> That chooses “Yes, I trust this folder”. It is safe: Runcom made this folder just now. Return alone would choose “No” and close Claude.`,
  trustYes: () => `<b>Press ${K('Return')}.</b> “Yes, I trust this folder” is chosen. It is safe: Runcom made this folder just now.`,
  trustCodex: () => `<b>Press ${K('Return')}.</b> That trusts the folder. It is safe: Runcom made this folder just now.`,
  startOther: (n) => `<b>Pane #${n} has a start-up question.</b> Answer it with the keys it shows, then press ${K('Return')}.`,
  type: () => `<b>Click “Type the request”.</b> It is typed for you but not sent.`,
  send: () => `<b>Press ${K('Return')} to send the request.</b> ${AFTER_SEND}`,
  sent: () => `<b>Sent.</b> ${AFTER_SEND}`,
  closed: (who) => `<b>${who} has closed. Click “Start it again”.</b> Then press ${K('↓')} and ${K('Return')} to trust the folder.`,
  failed: () => `<b>Nothing was done, because permission was not given.</b> Wait one minute, then click <b>Try again</b> and choose the button that starts with <b>Let it</b>.`,
  silent: () => `<b>Your agent isn’t reporting its state, so badges won’t appear.</b> Click “Finish” to end the tour. ${K('⌘J')} and ${K('⌘↵')} still work.`,
  watch: () => `<b>Watch.</b> The left pane is asking the other two to work. If Runcom asks your permission, click the button that starts with <b>“Let it”</b>. Otherwise press nothing.`,
  answered: () => `<b>Answered.</b> If Runcom asks your permission, click the button that starts with <b>“Let it”</b>. Otherwise wait: the next card comes by itself.`,
  jump: (n) => `<b>Press ${K('⌘J')}</b> (hold Command, press J). It takes you to pane #${n}, which has a question.`,
  askYn: (n) => `<b>Press ${K('y')} to say yes.</b> Pane #${n} then writes one page in the practice folder.`,
  askOnce: () => `<b>Press ${K('1')}</b> (yes, this once; ${K('Esc')} refuses).`,
  askCodex: () => `<b>Press ${K('y')}</b> (yes, this once; ${K('Esc')} refuses).`,
  askOther: (n) => `<b>Answer pane #${n}.</b> Use the keys its question shows, then press ${K('Return')}.`,
  done: () => `<b>Done: the bug is fixed and the page is written.</b> Press ${K('⌘ and Return')} to make this pane big.`,
  zoomed: () => `<b>This is zoom. The other panes are listed on the right.</b> Press ${K('⌘ and Return')} again to go back, then click <b>Finish</b>.`,
  back: () => `<b>You are back. Click “Finish”.</b>`,
};
// The visible bottom of a pane's screen, now.
function demoScreen(p) {
  const b = p.term.buffer.active;
  const out = [];
  for (let i = b.baseY; i < b.baseY + p.term.rows; i++) { const l = b.getLine(i); if (l) out.push(l.translateToString(true)); }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.slice(-24).join('\n');
}
// Which question is on this pane's screen? The keys differ: Claude Code's trust question has "No, exit" highlighted.
function demoQuestion(p) {
  const d = demo;
  const text = demoScreen(p);
  if (d.agent === FR_STANDIN) return /Allow edit to[\s\S]*$/.test(text) ? 'yn' : '';
  if (/Yes, I trust|Yes, proceed/.test(text) && /No, exit/.test(text)) return /[❯>]\s*(\d\.\s*)?No, exit/.test(text) ? 'trustDown' : 'trustYes';
  if (d.agent === 'codex' && /Trust this folder\?/i.test(text)) return 'trustCodex';
  if (d.agent === 'claude' && /Do you want to (proceed|make this edit|create|overwrite|allow)/i.test(text)) return 'askOnce';
  if (d.agent === 'codex' && /Would you like to (run the following command|make the following edits)|Do you want to approve/i.test(text)) return 'askCodex';
  return '';
}
// The demo pane that is waiting for the person now (the focused one first).
function demoAsker() {
  const w = waitingPanes().filter((p) => p.tab === demo.tab && p.attn === 'needs_input');
  return w.find((p) => cur && p === cur.focused) || w[0] || null;
}
// Ready for the request: it said it is idle, or shows its input screen, or (an agent that reports nothing) it has been
// running a while. Never while it asks something.
function demoAgentReady() {
  const p = demo.driver;
  const st = currentStatus(p);
  if (!demo.agentRan || !p.info || !p.info.busy || (st && st.cls === 'needs_input') || demoQuestion(p)) return false;
  return p.proto === 'idle' || /\? for shortcuts|shift\+tab to cycle/i.test(demoScreen(p)) || Date.now() - demo.agentSince > 15000;
}
// "Type the request": what runs there is read again at the click.
async function demoTypeClicked() {
  await refreshInfo();
  if (demoAlive() && demoAgentReady()) demoTypeRequest();
  else demoCoachRefresh();
}
function demoRestartAgent() {
  if (!demoAlive() || !demo.driver.alive) return;
  demo.agentRan = false;
  window.term.write(demo.driver.id, `${demo.agent}\r`);
  setFocus(demo.driver);
  demo.driver.term.focus();
}

// Permission was refused: ask again (it is asked again after a minute).
function demoTryAgain() {
  if (!demoAlive() || !demo.driver.alive) return;
  demo.enterAt = 0;
  demo.typed = false;
  demo.coachStep = 0;
  demo.driver.records.clear(); // the refusal's "error" would bring the same card straight back
  renderStatus(demo.driver);
  if (demo.agent === FR_STANDIN) window.term.write(demo.driver.id, `${shellQuote(`${demo.dir}/demo-agent`)} driver ${demo.tests.id} ${demo.docs.id}\r`);
  else demoTypeClicked();
  demoCoach(0);
  setFocus(demo.driver);
  demo.driver.term.focus();
}
function demoCoachContent(step) {
  const d = demo;
  const who = frEsc(d.agent === FR_STANDIN ? 'The driver' : FR_AGENTS[d.agent] || d.agent);
  const onDriver = () => d.driver.el;
  if (step === 0) {
    const card = (key, extra) => ({ title: 'Start', html: TOUR_TEXT[key](key.startsWith('start') && key !== 'starting' ? d.driver.id : who), anchor: onDriver, beside: d.driver, ...extra });
    if (d.enterAt) return card('sent');
    if (d.agent === FR_STANDIN) return card(d.typed ? 'send' : 'starting');
    if (d.agentRan && d.driver.info && !d.driver.info.busy) return card('closed', { button: ['Start it again', demoRestartAgent] });
    const q = demoQuestion(d.driver);
    if (q.startsWith('trust')) return card(q);
    if (currentStatus(d.driver) && currentStatus(d.driver).cls === 'needs_input') return card('startOther');
    if (d.typed) return card('send');
    return demoAgentReady() ? card('type', { button: ['Type the request', demoTypeClicked] }) : card('starting');
  }
  if (step === 'failed') return { title: 'Start', html: TOUR_TEXT.failed(), button: ['Try again', demoTryAgain], anchor: onDriver };
  if (step === 'silent') return { title: 'Watch', html: TOUR_TEXT.silent(), button: ['Finish', demoEndCard], anchor: onDriver };
  const p = (d.anchorPane && d.anchorPane[step]) || d.driver;
  // Steps 1 and 2 are one card that stays until a pane needs you.
  if (step === 1 || step === 2) return { title: 'Watch', html: TOUR_TEXT.watch(), anchor: () => d.driver.el.querySelector('.pane-bar') };
  if (step === 3) {
    const a = demoAsker();
    if (!a) return { title: 'Answer', html: TOUR_TEXT.answered(), anchor: () => p.el.querySelector('.pane-bar') };
    let key = 'jump';
    let hold = false; // the pane says it asks before its question is drawn: wait a moment for it
    if (cur && cur.focused === a) {
      const q = demoQuestion(a);
      key = q === 'yn' ? 'askYn' : q.startsWith('trust') ? q : q || 'askOther';
      if (q) d.unread = null;
      else {
        if (!d.unread || d.unread.id !== a.id) d.unread = { id: a.id, at: Date.now() };
        hold = Date.now() - d.unread.at < 1000;
      }
    }
    return { title: 'Answer', hold, html: TOUR_TEXT[key](a.id), anchor: () => a.el.querySelector('.status-chip'), beside: a };
  }
  if (d.driver.tab.zoomed) d.zoomedOnce = true;
  const chip = () => { const c = p.el.querySelector('.status-chip'); return c.getClientRects().length ? c : p.el.querySelector('.pane-bar'); };
  if (d.zoomedOnce && !d.driver.tab.zoomed) return { title: 'Done', html: TOUR_TEXT.back(), noSkip: true, button: ['Finish', demoEndCard], anchor: chip };
  if (!d.zoomedOnce) return { title: 'Done', html: TOUR_TEXT.done(), noSkip: true, anchor: chip };
  return { title: 'Done', html: TOUR_TEXT.zoomed(), noSkip: true, button: ['Finish', demoEndCard], anchor: () => (d.driver.tab.zoomed && d.driver.tab.side) || chip(), beside: d.driver.tab.zoomed ? { el: d.driver.tab.side } : null };
}
function demoCoach(step) {
  if (!demoAlive()) return;
  if (typeof step === 'number') demo.shown = Math.max(demo.shown, step);
  demo.coachStep = step;
  if (demo.coach) demo.coach.remove();
  if (demo.ring) demo.ring.remove();
  const el = document.createElement('div');
  el.className = 'fr-coach';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-live', 'polite');
  // Esc ends the tour. Nothing else is swallowed: a shortcut the tour asks for (⌘J, ⌘↵, ⌘P) must work while it is showing.
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); demoSkip(); } });
  // The coach never keeps the keyboard: a click on it (or on a button in it) leaves focus where it was, or puts it back in the shell.
  el.addEventListener('mousedown', (e) => { if (!e.target.closest('button')) e.preventDefault(); });
  el.addEventListener('click', (e) => { if (e.target.closest('button') && demoAlive() && !frCard) setTimeout(() => { if (!frCard && document.activeElement && document.activeElement.closest && document.activeElement.closest('.fr-coach')) frFocusShell(); }, 0); });
  const ring = document.createElement('div');
  ring.className = 'fr-ring';
  document.body.append(ring, el);
  demo.coach = el;
  demo.ring = ring;
  demoCoachRefresh();
}
function demoCoachRender(c) {
  const el = demo.coach;
  const html = `<div class="fr-ct"><span>${frEsc(c.title)}</span><button class="fr-x" aria-label="End the tour">✕</button></div><div class="fr-cb">${c.html}</div>
    <div class="fr-cf"><span class="fr-sp"></span>${c.noSkip ? '' : '<button class="fr-link" data-act="skip">Skip tour</button>'}${c.button ? `<button class="fr-pbtn" data-act="go">${frEsc(c.button[0])}</button>` : ''}</div>`;
  if (el.dataset.html === html) return;
  el.dataset.html = html;
  el.innerHTML = html;
  el.querySelector('.fr-x').addEventListener('click', demoSkip);
  if (!c.noSkip) el.querySelector('[data-act="skip"]').addEventListener('click', demoSkip);
  if (c.button) el.querySelector('[data-act="go"]').addEventListener('click', c.button[1]);
}
// While the tour shows, the screen is quiet: the card and the one thing it points at (the pane's own badge). The toolbar,
// project strip, tab, status line and module entries that would say the same are hidden until the tour ends or the
// person looks elsewhere. Modules need to do nothing: style.css does it from this one class.
function demoQuiet() {
  const on = !!(demo && demo.coach && !demo.ended && demoAlive() && demo.tab === cur);
  if (document.documentElement.classList.contains('tour-running') === on) return;
  document.documentElement.classList.toggle('tour-running', on);
  setTimeout(() => allPanes().filter(stoppedEarly).forEach((p) => renderStatus(p)), 0); // hidden for the tour, back after it
  if (on) demoOverviewAway(); else demoOverviewBack();
  if (cur) requestAnimationFrame(() => cur.panes.forEach(safeFit)); // the strip came or went
}
// The Overview is closed for the tour and put back after it; the saved preference is not changed.
function demoOverviewAway() {
  if (!ovState.open) return;
  demo.ovWas = true;
  setOverview(false);
  localStorage.setItem('ov.open', '1');
}
function demoOverviewBack() {
  if (!demo || !demo.ovWas) return;
  demo.ovWas = false;
  if (!ovState.open) setOverview(true);
}
function demoCoachRefresh() {
  demoQuiet();
  if (!demo || !demo.coach) return;
  const c = demoCoachContent(demo.coachStep);
  if (!c.hold) demoCoachRender(c); // meanwhile the card stays as it was (a new one stays hidden)
  const a = c.anchor && c.anchor();
  const show = !!demo.coach.dataset.html && demoAlive() && demo.tab === cur && !frCard && a && a.isConnected && a.getClientRects().length;
  demo.coach.hidden = !show;
  demo.ring.hidden = !show;
  if (!show) return;
  const r = a.getBoundingClientRect();
  const big = r.height > 80; // a whole pane: point at its title bar
  const ar = big ? { left: r.left, top: r.top, width: r.width, height: Math.min(28, r.height), bottom: r.top + Math.min(28, r.height), right: r.right } : r;
  Object.assign(demo.ring.style, { left: `${ar.left - 3}px`, top: `${ar.top - 3}px`, width: `${ar.width + 6}px`, height: `${ar.height + 6}px` });
  const w = demo.coach.offsetWidth || 300;
  const h = demo.coach.offsetHeight || 120;
  // A card that asks for a key must not cover the pane that asks: beside it, else above or below, else its far corner.
  const side = c.beside && demoBeside(c.beside.el.getBoundingClientRect(), w, h, r);
  demo.coach.classList.toggle('side', !!side);
  if (side) {
    demo.coach.classList.remove('below', 'above');
    demo.coach.style.left = `${side.left}px`;
    demo.coach.style.top = `${side.top}px`;
    return;
  }
  let left = Math.min(Math.max(8, ar.right - w), window.innerWidth - w - 8);
  if (ar.left + w < window.innerWidth - 8 && ar.width < w) left = Math.max(8, ar.left);
  let top = ar.bottom + 12;
  let below = true;
  if (top + h > window.innerHeight - 30) { top = Math.max(8, ar.top - h - 12); below = false; }
  demo.coach.style.left = `${left}px`;
  demo.coach.style.top = `${top}px`;
  demo.coach.classList.toggle('below', below);
  demo.coach.classList.toggle('above', !below);
  demo.coach.style.setProperty('--fr-arrow', `${Math.min(Math.max(16, ar.left + Math.min(ar.width, 60) / 2 - left), w - 24)}px`);
}
// Where a card goes so that the whole of pane (rectangle pr) stays readable; level with the thing pointed at.
function demoBeside(pr, w, h, at) {
  const W = window.innerWidth, H = window.innerHeight - 30;
  const top = Math.max(8, Math.min(at.top, H - h));
  const left = Math.max(8, Math.min(at.left + at.width / 2 - w / 2, W - w - 8)); // above or below: under the thing pointed at
  if (pr.right + 10 + w <= W - 8) return { left: pr.right + 10, top };
  if (pr.left - 10 - w >= 8) return { left: pr.left - 10 - w, top };
  if (pr.top - 10 - h >= 8) return { left, top: pr.top - 10 - h };
  if (pr.bottom + 10 + h <= H) return { left, top: pr.bottom + 10 };
  return { left: Math.max(8, pr.right - w - 8), top: Math.max(8, pr.bottom - h - 8) };
}
function demoCoachClose() {
  if (!demo) return;
  if (demo.coach) demo.coach.remove();
  if (demo.ring) demo.ring.remove();
  demo.coach = demo.ring = null;
  demoQuiet();
}
function demoSkip() {
  if (!demo) return;
  demo.ended = true;
  localStorage.removeItem('tour.dir');
  demoCoachClose();
  demoOverviewBack();
  frFocusShell();
}
// Every 400 ms while the demo tab exists: keep the coach mark on its anchor; tidy up when the tab has gone.
function demoTick() {
  if (!demo) return;
  if (!tabs.includes(demo.tab)) { demoStop(); return; }
  const info = demo.driver.info;
  // (the agent's process name, e.g. claude or claude.exe; `runcom init` before it does not count)
  if (info && info.busy && String(info.cmd || '').trim().split(/\s+/)[0].replace(/^.*\//, '').toLowerCase().startsWith(demo.agent)) { if (!demo.agentRan) demo.agentSince = Date.now(); demo.agentRan = true; }
  demoCoachRefresh();
  demoProgress();
}
function demoStop() {
  if (!demo) return;
  clearInterval(demo.timer);
  localStorage.removeItem('tour.dir');
  demoCoachClose();
  demoOverviewBack();
  const seg = document.getElementById('st-demo');
  if (seg) seg.remove();
  demo = null;
}
// Progress in the status line while the demo tab exists: each step ticks only when its event happens.
function demoProgress() {
  let seg = document.getElementById('st-demo');
  if (!demoAlive()) { if (seg) seg.remove(); return; }
  if (!seg) {
    seg = document.createElement('span');
    seg.id = 'st-demo';
    seg.className = 'seg fr-prog';
    const st = document.getElementById('status');
    if (!st) return;
    const fill = st.querySelector('.fill');
    st.insertBefore(seg, fill || null);
  }
  if (demo.seen.has(3) && !demoAsker()) demo.answered = true;
  const done = (n) => demo.seen.has(n) && (n !== 3 || demo.answered);
  const next = [1, 2, 3, 4].find((n) => !done(n));
  const html = [1, 2, 3, 4].map((n) => `<span class="${done(n) ? 'fr-done' : n === next ? 'fr-now' : 'fr-todo'}">${done(n) ? '✓' : n === next ? '●' : '○'} ${DEMO_STEPS[n].label}</span>`).join('');
  if (seg.dataset.html !== html) {
    seg.innerHTML = `<span class="fr-lab">demo</span>${html}`;
    seg.dataset.html = html;
    seg.setAttribute('aria-label', `Demo progress, ${[1, 2, 3, 4].filter(done).length} of 4 steps`);
  }
  seg.hidden = demo.tab !== cur;
}

// The end card: what to remember, and what to do with the demo.
function demoEndCard() {
  if (!demoAlive()) return;
  const d = demo;
  d.ended = true;
  localStorage.removeItem('tour.dir');
  demoCoachClose();
  demoOverviewBack();
  const card = frOverlay('fr-end', `
    <h2 id="fr-end-h">You’re ready.</h2>
    <ol class="fr-learn">
      <li>Pick a folder, type <code>claude</code>, press <kbd>Return</kbd>.</li>
      <li>Want a second job done? Click <b>＋ Add a helper</b>.</li>
      <li>When a pane says <b>needs you</b>, press <kbd>⌘J</kbd>, read the question, then answer.</li>
    </ol>
    <div class="fr-ft"><button class="fr-sbtn" data-act="delete">Delete the practice folder</button><button class="fr-sbtn" data-act="keep">Keep the practice tab</button><span class="fr-sp"></span><button class="fr-pbtn" data-act="open">Pick my folder ⌘P</button></div>`,
  { label: 'fr-end-h', className: 'fr-end' });
  card.el.querySelector('[data-act="keep"]').addEventListener('click', () => card.close());
  card.el.querySelector('[data-act="open"]').addEventListener('click', () => { card.close(true); frOpenProject(); });
  card.el.querySelector('[data-act="delete"]').addEventListener('click', async () => { card.close(true); await demoDelete(d); });
  card.el.querySelector('[data-act="open"]').focus();
}
// Moves the scratch folder to the Trash (recoverable) and closes the demo tab. Only ever the folder demo:create made.
async function demoDelete(d) {
  if (tabs.includes(d.tab)) {
    if (tabs.length === 1) await addTab(1);
    closeTab(d.tab);
  }
  demoStop();
  const res = await window.term.fsTrash([d.dir]);
  if (res && res.done && res.done.length) notice(`Moved ${tilde(d.dir)} to the Trash`);
  else notice(`⚠ Could not move ${tilde(d.dir)} to the Trash: ${((res && res.errors) || []).join(', ') || 'unknown error'}`, true);
  frFocusShell();
}

// ----- Hooks into the rest of the app (wrapping, so the functions themselves stay as they are) -----
{
  const origRenderStatus = renderStatus;
  renderStatus = function (p) { origRenderStatus(p); try { demoStatusHook(p); } catch (err) { console.error('first run:', err); } };
  const origDriver = control.driver;
  control.driver = (a) => { const r = origDriver(a); try { demoDriverHook(a); } catch (err) { console.error('first run:', err); } return r; };
  const origProject = commands.project;
  // ⌘P while the welcome card is up picks "Open a project"; the first time, it asks where the code is.
  frOrigProject = origProject;
  commands.project = () => {
    frTipUsed();
    if (frCard && frCard.id === 'welcome') return frWelcomeAct('open');
    if (frCard && frCard.id === 'fr-end') { frCard.close(true); return frOpenProject(); } // the end card says "Open my own project ⌘P"
    if (frCard) return undefined; // another first-run card is open: finish that first
    return origProject();
  };
  const origNew = commands.new;
  commands.new = () => { frTipUsed(); return origNew(); };
  commands.welcome = () => { if (!frCard) showWelcome(); };
  commands.demo = () => startDemo();
  window.addEventListener('resize', () => demoCoachRefresh());
}

// ================= "Add a helper" for new profiles =================
// A profile that starts with the welcome card (firstRunDue) is "new": html.ux-new. For it the toolbar shows a labelled
// "＋ Add a helper" in every appearance (the Void look hides every button at rest), the tab ＋ is always visible, and after
// two uses the label shrinks to a plain ＋ (html.ux-compact), which stays. A profile that is not new gets none of this:
// its toolbar, its shortcuts and its hover-only tab ＋ are exactly as before. State is local (localStorage ux.*).
function uxNewProfileInit() {
  try { if (firstRunDue()) localStorage.setItem('ux.newProfile', '1'); } catch {}
  uxHelperButton();
}
function uxHelperButton() {
  const isNew = localStorage.getItem('ux.newProfile') === '1';
  const used = Number(localStorage.getItem('ux.helperUses')) || 0;
  const h = document.documentElement;
  h.classList.toggle('ux-new', isNew);
  h.classList.toggle('ux-compact', isNew && used >= 2);
  const b = document.getElementById('btn-new');
  if (!b || !isNew) return;
  const tip = 'Add a helper: a new tile beside this one, where you can start a second Claude (⌘D)';
  b.textContent = used >= 2 ? '＋' : '＋ Add a helper';
  b.title = tip;
  b.setAttribute('aria-label', 'Add a helper');
  const t = document.getElementById('btn-new-tab');
  if (t) { t.title = 'New tab (⌘T)'; t.setAttribute('aria-label', 'New tab'); }
}
function uxHelperUsed() {
  if (localStorage.getItem('ux.newProfile') !== '1') return;
  localStorage.setItem('ux.helperUses', String((Number(localStorage.getItem('ux.helperUses')) || 0) + 1));
  uxHelperButton();
}
{
  const uxOrigNew = commands.new;
  commands.new = () => { uxHelperUsed(); return uxOrigNew(); };
  document.getElementById('btn-new').onclick = () => { uxHelperUsed(); addPane(cur); };
}

// ================= Appearances: switching live (View › Appearance, the palette, GRIDTERM_APPEARANCE) =================
const APPEARANCE_IDS = ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']; // the same order as main.js: the default (Void) first
const DEFAULT_APPEARANCE_ID = 'void';
function applyUiAppearance(id) {
  if (!APPEARANCE_IDS.includes(id)) return;
  uiAppearance = id;
  setRootAppearance(id);
  const f = termFont();
  document.documentElement.style.setProperty('--term-bg', theme().background);
  for (const p of allPanes()) Object.assign(p.term.options, { theme: theme(), fontFamily: f.fontFamily, fontSize: f.fontSize, lineHeight: f.lineHeight }); // shells keep running
  requestAnimationFrame(() => allPanes().forEach((p) => { safeFit(p); p.term.refresh(0, p.term.rows - 1); }));
  updateStatus();
}
// The JSON files, read again on every switch, so a designer's edit to appearances/<id>.json shows on the next switch.
async function loadAppearances() {
  try {
    const r = await window.term.appearances();
    for (const s of r.list) appearanceSpecs[s.id] = s;
  } catch (err) { console.error('appearances:', err.message); }
}
for (const id of APPEARANCE_IDS) {
  commands[`appearance-${id}`] = async () => { await loadAppearances(); applyUiAppearance(id); window.term.setAppearance(id); };
  COMMAND_LABELS.push([`appearance-${id}`, `Appearance: ${id === 'hud' ? 'HUD' : id[0].toUpperCase() + id.slice(1)}${id === DEFAULT_APPEARANCE_ID ? ' (default)' : ''}`, 'View', '']);
}
loadAppearances().then(() => applyUiAppearance(uiAppearance));
// Review m4: one argument for a POSIX shell, whatever the text holds (single quotes; a ' becomes '\'').
function shellQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

// ================= The journal: where things were, and picking agents up again (journal.js, control.js) =================
// While Runcom runs, the main process keeps journal.json: for every pane its project, tab, folder and branch, the agent
// running in it and that agent's OWN conversation id (found from its session files, never from conversation content), the
// last instruction, its state, who drives it, the last reports and unread messages. After a quit, a crash or a reboot the
// panes come back with their old pane numbers (so "report to #3" is still right) and each pane that had an agent keeps a
// record of where that agent was: shown on the restore bar, on the pane, in the Overview and by `runcom journal`.
// What a terminal sends on its own when a program asks: cursor position, device attributes, colours, focus.
const TERM_REPLY = /^\x1b(\[[?>=]?[\d;:]*\$?[cRnyut]|\]\d+;[^\x07\x1b]*(\x07|\x1b\\)|P[^\x1b]*\x1b\\|\[[IO])$/;
// Resuming types the agent's own command (claude --resume <id>, codex resume <id>) at the prompt and never presses Enter.
function newJid() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return 'p' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 9);
}
const RESUME_TYPED = /^(claude --resume [0-9a-f-]{36}|codex resume [0-9a-f-]{36}|claude --continue|codex resume --last|claude|codex)$/;
function setResume(pane, rec) {
  if (pane.cover) rec = null; // a covered tile offers nothing else
  pane.resume = rec && rec.typed && RESUME_TYPED.test(rec.typed) ? rec : null;
  if (!pane.resume && rec === null) window.term.journalDismiss(pane.jid);
  renderWasChip(pane);
  showRestoreBar();
  if (typeof renderPanel === 'function' && ovState && ovState.open) renderPanel();
}
// How sure the journal is which conversation this is.
function resumeHow(r) {
  if (r.how === 'live') return 'Conversation: exact, from the record Claude Code keeps for the running agent.';
  if (r.how === 'cmdline') return 'Conversation: the id was on the command line the agent was started with.';
  if (r.how === 'matched') return 'Conversation: matched by the session file it created in this folder after it started.';
  if (r.how === 'unmatched') return 'Conversation: could not be matched to this pane (other agents of the same kind share its folder), so only the plain command is offered. It starts a new conversation; the old one is in the agent\'s own history.';
  if (r.how === 'guess') return 'Conversation: a GUESS (the latest in this folder); it resumes "the latest conversation here".';
  return 'Conversation: unknown.';
}
// The journal knows exactly which conversation this is: its id is in the command and nothing was guessed.
const resumeExact = (r) => /^(claude --resume|codex resume) [0-9a-f-]{36}$/.test(r.typed) && (r.how === 'live' || r.how === 'cmdline' || (r.how === 'matched' && r.shared === false));
// A command typed at a prompt and not run never goes without saying so, on that pane, until Enter (or ⌃C, ⌃U).
const TYPED_NOTE = 'Check this command, then press Return';
function noteTyped(p) {
  clearTyped(p);
  const n = document.createElement('div');
  n.className = 'type-note';
  n.setAttribute('role', 'status');
  n.textContent = TYPED_NOTE;
  p.el.append(n);
  requestAnimationFrame(() => safeFit(p));
}
function clearTyped(p) {
  const n = p.el.querySelector(':scope > .type-note');
  if (n) { n.remove(); requestAnimationFrame(() => safeFit(p)); }
}
// Types the resume command at the prompt and forgets the record. It is run (Enter) only when the person asked for it here
// (run: a Resume button) and the conversation is exact; `runcom resume` and guesses are typed only. Returns the command, or null.
function resumePane(p, { run = false } = {}) {
  const r = p && p.resume;
  if (!r || p.cover || !r.typed || !RESUME_TYPED.test(r.typed) || !p.id || !p.alive || (p.info && p.info.busy)) return null;
  const enter = run && resumeExact(r);
  window.term.write(p.id, `\x15${r.typed}${enter ? '\r' : ''}`); // \x15 clears anything already typed
  if (enter) clearTyped(p); else noteTyped(p);
  setResume(p, null);
  return r.typed;
}
const resumeAge = (r) => (r.state && r.state.since && r.seenAt ? ovAge(Math.max(0, r.seenAt - r.state.since)) : '');
const resumeReport = (r) => { const m = r.reportReceived && r.reportSent ? (r.reportReceived.at >= r.reportSent.at ? r.reportReceived : r.reportSent) : r.reportReceived || r.reportSent; return m ? `${m.dir === 'sent' ? 'told' : 'heard from'} #${m.peer}${m.peerName ? ` ${m.peerName}` : ''}${m.verified ? '' : m.task ? ' (task token)' : ' (unverified)'}: ${m.text}` : ''; };
// One line for the Overview: what it was doing.
function resumeLine(r) {
  const st = r.state && r.state.kind && r.state.kind !== 'unknown' ? `${r.state.kind}${r.state.text ? ` (${r.state.text})` : ''}${resumeAge(r) ? ` for ${resumeAge(r)}` : ''}` : '';
  return ['↺ was:', r.label + (r.title ? ` "${r.title}"` : ''), st && `· ${st}`, r.lastAsked && r.lastAsked.text ? `· asked: ${r.lastAsked.text}` : '', resumeReport(r) ? `· ${resumeReport(r)}` : ''].filter(Boolean).join(' ');
}
// A Resume button: the person's confirmation. What each pane runs now is read first; a busy pane is left alone and named.
async function resumeByPerson(list) {
  await refreshInfo();
  const busy = list.filter((p) => !resumePane(p, { run: true }) && p.resume && p.info && p.info.busy);
  if (busy.length) notice(`Not resumed: ${busy.map((p) => `pane #${p.id}`).join(', ')} ${busy.length === 1 ? 'has' : 'have'} something running.`, true);
}
// The list shown before anything is typed: where each agent was. "Resume all" is the one explicit confirmation.
function showResumeSheet() {
  document.getElementById('resume-sheet')?.remove();
  const list = allPanes().filter((p) => p.resume && p.resume.typed);
  if (!list.length) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const sheet = el('div', '', '');
  sheet.id = 'resume-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', 'Where things were');
  const head = el('div', 'rs-head');
  head.append(el('span', 'rs-title', 'Where things were'), el('span', 'rs-sub', `Runcom ${journalInfo.closed === 'quit' ? 'was quit' : 'closed unexpectedly'}${journalInfo.savedAt ? ` · last record ${new Date(journalInfo.savedAt).toLocaleString()}` : ''}`));
  const body = el('div', 'rs-body');
  for (const p of list) {
    const r = p.resume;
    const row = el('div', 'rs-row');
    row.dataset.jid = p.jid;
    const top = el('div', 'rs-top');
    top.append(el('span', 'rs-who', `#${p.id}${p.name ? ` ${p.name}` : ''} · ${r.label}`), el('span', 'rs-title2', r.title || '(no title)'));
    const one = el('button', 'rs-one', 'Resume');
    one.title = resumeExact(r) ? `Runs ${r.typed}` : `Types ${r.typed} (you press Return)`;
    one.onclick = async () => { row.classList.add('done'); one.disabled = true; await resumeByPerson([p]); if (!allPanes().some((q) => q.resume && q.resume.typed)) sheet.remove(); };
    top.append(one);
    row.append(top,
      el('div', 'rs-line', `${r.project || ''} › ${r.tab || ''}  ·  ${(r.cwd || '').replace(HOME, '~')}${r.branch ? ` ⎇ ${r.branch}` : ''}`),
      el('div', 'rs-line', `state: ${r.state && r.state.kind || 'unknown'}${r.state && r.state.text ? ` (${r.state.text})` : ''}${resumeAge(r) ? ` for ${resumeAge(r)}` : ''}`),
      el('div', 'rs-line', `asked: ${r.lastAsked && r.lastAsked.text ? r.lastAsked.text : '(nothing recorded)'}`),
      el('div', 'rs-line', `last report: ${resumeReport(r) || '(none)'}${r.unread ? `  ·  ${r.unread} unread message${r.unread === 1 ? '' : 's'} waiting (runcom inbox)` : ''}`),
      el('div', 'rs-line rs-cmd', resumeExact(r) ? `will run: ${r.typed}` : `will type, not run: ${r.typed}`),
      el('div', 'rs-line rs-how', resumeHow(r)));
    body.append(row);
  }
  const foot = el('div', 'rs-foot');
  foot.append(el('span', 'rs-note', 'Exact conversations start straight away. Anything Runcom is not sure of is typed but not run: check it, then press Return. Flags the agent was started with are not repeated.'));
  const all = el('button', 'rs-all', `Resume all ${list.length}`);
  all.id = 'rs-all';
  all.onclick = () => { sheet.remove(); resumeByPerson(list); };
  const close = el('button', 'rs-close', 'Close');
  close.onclick = () => sheet.remove();
  foot.append(close, all);
  sheet.append(head, body, foot);
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); sheet.remove(); } });
  document.body.append(sheet);
  all.focus();
}
