// SPDX-License-Identifier: Apache-2.0
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Modules (features/): one request channel and one event channel to features/host.js.
contextBridge.exposeInMainWorld('featureHost', {
  invoke: (module, method, args) => ipcRenderer.invoke('features:invoke', module, method, args),
  on: (cb) => ipcRenderer.on('features:event', (_e, module, event, data) => cb(module, event, data)),
});

contextBridge.exposeInMainWorld('term', {
  create: (cols, rows, cwd, wantId) => ipcRenderer.invoke('pty:create', { cols, rows, cwd, wantId }),
  cwd: (id) => ipcRenderer.invoke('pty:cwd', id),
  setAppearance: (name) => ipcRenderer.send('ui:appearance', name), // View › Appearance (appearances/README.md)
  appearances: () => ipcRenderer.invoke('ui:appearances'), // { current, list: [{ id, name, terminal, fontFamily, fontSize, lineHeight }] }
  list: (dir, showHidden) => ipcRenderer.invoke('fs:list', dir, showHidden),
  icons: (reqs) => ipcRenderer.invoke('fs:icons', reqs),
  fsOpen: (p) => ipcRenderer.send('fs:open', p),
  fsMenu: (info) => ipcRenderer.send('fs:menu', info),
  fsTransfer: (paths, dest, mode) => ipcRenderer.invoke('fs:transfer', paths, dest, mode),
  fsTrash: (paths) => ipcRenderer.invoke('fs:trash', paths),
  fsRename: (p, name) => ipcRenderer.invoke('fs:rename', p, name),
  fsMkdir: (dir) => ipcRenderer.invoke('fs:mkdir', dir),
  clipWrite: (paths) => ipcRenderer.invoke('fs:clip-write', paths),
  clipRead: () => ipcRenderer.invoke('fs:clip-read'),
  onFsAction: (cb) => ipcRenderer.on('fs:action', (_e, action, p, isDir) => cb(action, p, isDir)),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  kill: (id) => ipcRenderer.send('pty:kill', id),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  openLegal: () => ipcRenderer.send('legal:open'), // Help > Legal > Legal notice
  onData: (cb) => ipcRenderer.on('pty:data', (_e, id, data) => cb(id, data)),
  onExit: (cb) => ipcRenderer.on('pty:exit', (_e, id, code) => cb(id, code)),
  onCommand: (cb) => ipcRenderer.on('cmd', (_e, cmd) => cb(cmd)),
  panesInfo: () => ipcRenderer.invoke('panes:info'),
  paneProto: (id, proto) => ipcRenderer.send('pane:proto', id, proto),
  sessionLoad: () => ipcRenderer.invoke('session:load'),
  sessionSave: (snap) => ipcRenderer.send('session:save', snap),
  journalPrevious: () => ipcRenderer.invoke('journal:previous'), // the record of the run before: where things were
  journalRestored: (map) => ipcRenderer.send('journal:restored', map), // jid -> pane id, once a window has restored its panes
  journalDismiss: (jid) => ipcRenderer.send('journal:dismiss', jid), // the person resumed or dismissed that pane's conversation
  confirm: (q) => ipcRenderer.invoke('confirm', q),
  menu: (items) => ipcRenderer.invoke('ui:menu', items), // a native context menu; resolves to the picked item's id or null
  savedTabs: () => ipcRenderer.invoke('tabs:saved-list'),
  savedTabGet: (name) => ipcRenderer.invoke('tabs:saved-get', name),
  savedTabPut: (name, setup, replace) => ipcRenderer.invoke('tabs:saved-put', name, setup, replace),
  savedTabDelete: (name) => ipcRenderer.invoke('tabs:saved-delete', name),
  savedProjects: () => ipcRenderer.invoke('projects:saved-list'),
  savedProjectGet: (name) => ipcRenderer.invoke('projects:saved-get', name),
  savedProjectPut: (name, setup, replace) => ipcRenderer.invoke('projects:saved-put', name, setup, replace),
  savedProjectDelete: (name) => ipcRenderer.invoke('projects:saved-delete', name),
  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  trustState: (project) => ipcRenderer.invoke('trust:state', project), // the person's "don't ask" switch: read, and off
  trustOff: () => ipcRenderer.send('trust:off'),
  onTrustChanged: (cb) => ipcRenderer.on('trust:changed', () => cb()),
  undoLabels: (l) => ipcRenderer.send('menu:undo-labels', l), // Edit › Undo Merge / Undo Reorder / Undo Move
  notify: (n) => ipcRenderer.send('notify', n),
  detectAgents: () => ipcRenderer.invoke('agents:detect'), // first run
  demoCreate: () => ipcRenderer.invoke('demo:create'), // first run
  // Requests from the control server (the `runcom` CLI); the callback's result is sent back.
  onControl: (cb) => ipcRenderer.on('ctl:req', async (_e, rid, op, args) => {
    let res;
    try { res = await cb(op, args); } catch (err) { res = { error: err.message || String(err) }; }
    ipcRenderer.send('ctl:res', rid, res === undefined ? {} : res);
  }),
});
