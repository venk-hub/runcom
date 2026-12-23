// SPDX-License-Identifier: Apache-2.0
// Team wall: what one tile's card says. Pure, no DOM. Owner: the "state" engineer.
// A state Runcom cannot tell is CAN'T TELL, never a guess: nothing here reads the screen or infers progress.
(function (root) {
  'use strict';

  const STATES = {
    needs: ['NEEDS YOU', '●'], bell: ['WANTS YOU', '!'], failed: ['FAILED', '✗'], working: ['WORKING', '▶'], done: ['DONE', '✓'],
    prompt: ['AT PROMPT', '○'], running: ['RUNNING', '▷'], idle: ['IDLE', '◌'], unknown: ["CAN'T TELL", '?'],
  };
  const FROM_PANE = { needs: 'needs', error: 'failed', working: 'working', done: 'done' };
  const KINDS = { permission: 'waiting for permission', question: 'has a question', auth: 'needs you to sign in' };
  const MAX_TEXT = 120;
  const MAX_CMD = 60;

  // One line of plain text: no escape sequences, control characters or invisible direction marks.
  const clean = (s) => String(s || '')
    .replace(/\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\))/g, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\s]+/g, ' ')
    .trim();
  const cut = (s, max) => { const a = Array.from(s); return a.length > max ? `${a.slice(0, max - 1).join('').trimEnd()}…` : s; };

  // Spinner frames and status marks a program puts in front of its title.
  const SPINNER = /^(?:(?:[\u2800-\u28ff]|[✢✳✴✵✶✷✸✹✺✻✼✽✾∗✱●○◉◐◓◑◒◴◷◶◵⏺⏳⌛✓✔✗✘⚡]\ufe0f?)\s*|[·•∙*|/\\-](?:\s+|$))+/u;
  const SHELLS = /^-?(zsh|bash|sh|fish|dash|ksh|tcsh|csh|login)$/i;
  const AGENT_NAMES = /^(claude|claude code|codex|openai codex)$/i;

  // The title without its spinner, or '' when it says nothing the card does not: a shell, the folder, the program name.
  function usefulTitle(title, pane) {
    const t = clean(title).replace(SPINNER, '').trim();
    if (!t || SHELLS.test(t) || AGENT_NAMES.test(t)) return '';
    const cwd = String(pane.cwd || '').replace(/\/+$/, '');
    const base = cwd.slice(cwd.lastIndexOf('/') + 1);
    if (t === base || t === cwd || t === clean(pane.cmd).split(' ')[0]) return '';
    if (/^(~|\/|…\/)\S*$/.test(t)) return ''; // a path
    if (/^[\w.-]+@[\w.-]+\s*:.*$/.test(t)) return ''; // the shell's user@host:folder
    return t;
  }

  function readableCommand(cmd) {
    const c = clean(cmd)
      .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '') // leading VAR=value
      .replace(/(--?(?:token|password|passwd|secret|api-?key)[= ])(?:"[^"]*"|'[^']*'|\S+)/gi, '$1…')
      .replace(/(^| )\/(?:[^\s/]+\/)+(?=[^\s/])/g, '$1'); // /long/path/to/name -> name
    return SHELLS.test(c) ? '' : cut(c, MAX_CMD);
  }

  // describe(pane, run) -> { key, word, shape, needs, who, line, source, since }
  //   pane: one item of api.getPanes()   run: api.running(pane.id) result, or null when not asked
  function describe(pane, run) {
    // An answer about another program than the one the tile has now (a cached one) says nothing about this one.
    if (run && run.run && pane.run && run.run !== pane.run) run = null;
    const atShell = !!(run && run.shell);
    const busy = run ? !run.shell : !!pane.busy;
    const agent = atShell ? '' : (run && run.agent) || pane.agent || '';
    let state = pane.state;

    // A report that cannot be about what is there now: "working" after the program left, or anything said before the
    // present program started (run.reported false). "needs" stays: it may be a bell, and missing one is worse.
    const stale = !!run && ((atShell && state === 'working') || (!atShell && !run.reported && ['working', 'done', 'error'].includes(state)));
    if (stale) state = null;

    // A bell is not a question: its own words, though it still counts as wanting you.
    const bell = state === 'needs' && !!pane.bell;
    let key;
    // A state this table does not know (a later status module's "stopped early") is not turned into a calm one.
    if (pane.stopped) key = 'unknown';
    else if (bell) key = 'bell';
    else if (state !== null && state !== undefined) key = Object.hasOwn(FROM_PANE, state) ? FROM_PANE[state] : 'unknown';
    else if (state === undefined && pane.text) key = 'unknown';
    else if (!agent) key = busy ? 'running' : 'prompt';
    else key = run && run.reported ? 'idle' : 'unknown';

    let line = '';
    let source = '';
    let text = stale || pane.stopped ? '' : clean(pane.text);
    if (text && text === pane.kind && Object.hasOwn(KINDS, text)) text = KINDS[text];
    if (text) { line = cut(text, MAX_TEXT); source = 'report'; }
    // These two have their own words: a title or command would hide what happened.
    if (pane.stopped) line = 'stopped early?';
    else if (bell && !line) line = 'rang the bell';
    // At the prompt a title is what some earlier program left behind.
    if (!line && key !== 'prompt') {
      const title = usefulTitle(pane.title, pane);
      if (title) { line = cut(title, MAX_TEXT); source = 'title'; }
    }
    if (!line && busy) {
      const cmd = readableCommand((run && run.cmd) || pane.cmd);
      if (cmd) { line = cmd; source = 'command'; }
    }
    if (!line && key === 'unknown') line = 'has not reported a state';

    const name = clean(pane.name);
    let who = cut(name || `#${pane.id}`, 40);
    if (agent && name.toLowerCase() !== agent) who += ` · ${agent}`;

    // pane.since is when the last report changed. Prompt, running and can't-tell begin without one: no age for them.
    const since = stale || ['prompt', 'running', 'unknown'].includes(key) ? 0 : pane.since || 0;
    const [word, shape] = STATES[key];
    return { key, word, shape, needs: key === 'needs' || key === 'bell', who, line, source, since };
  }

  const api = { describe };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.wallState = api;
})(this);
