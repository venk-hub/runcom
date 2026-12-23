// The words of Runcom's three permission questions (control.js consent()), in one place and free of any state, so the
// exact text can be tested. Written for someone who has never used a terminal; every sentence below is checked against
// what control.js really grants, and says which line does it:
//   control    a "drive" grant: type, press keys, run commands, rename, retype a command, move, close, and everything "read" allows;
//              plus what the target pane has (its messages, the panes it created, its own grants): control.js grants/owns/allowed.
//   read       a "read" grant: the screen with its scrollback; the pane's journal entry (folder, branch, program, what it was last
//              asked, its last reports, the messages waiting for it); saving how the tab is laid out (save-tab, save-project); focus.
//   lead       `runcom init <pane>`: the target pane gets "drive" on every other pane of its tab, the asking pane gets "drive" on the
//              target (and so, by the rule above, on everything the target can drive), and the target is sent a note at once.
// Both buttons are named for what they do; the second ("Not now") is the one Return and Esc press (main.js askConsent).
// Tiles are named as the window names them: "#21 “docs”" for a tile with a name, "Tile #3" without one, "Claude #1" only for a
// tile whose program really is claude; each sheet also says what every tile is running and where (the `full` labels).
'use strict';

const NOT_NOW = 'Not now';

// "#2 “tests”" and "#3 “docs”" / "Tile #2" and 2 more tiles: how a sheet lists the tiles it asks about.
function nameList(names) {
  if (names.length <= 3) return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more tiles`;
}

// opts: { level: 'drive' | 'read', asDriver, asker, targets, full (what each target is running and where, in the same order),
//         where, mates (lead sheet: the other tiles of the target's tab), checkbox, askedBy, askedByFull }
function build(opts) {
  const { asker, targets, asDriver, level, where = [], mates = [], checkbox = false, askedBy, askedByFull, full = [], askerFull } = opts;
  const T = nameList(targets);
  const one = targets.length === 1;
  const it = one ? 'it' : 'them';
  const lines = [];
  if (!asDriver && full.length) lines.push(`Asked about: ${full.join('; ')}.`);
  if (!asDriver && askerFull) lines.push(`Asking: ${askerFull}.`);
  for (const w of where) lines.push(`${w}.`);
  const tail = lines.length ? `\n\n${lines.join('\n')}` : '';

  if (asDriver) {
    const target = targets[0];
    const others = mates.length ? `the other tiles of this tab (${nameList(mates)})` : 'the other tiles of this tab (there are none yet)';
    const ids = [`Lead: ${full[0] || target}`, `Asked by: ${askedByFull || askedBy}`];
    return {
      message: `Let ${target} lead this tab?`,
      detail: `${target} will be able to type into, look at, and run commands in ${others} and in tiles it opens, and to rename, move or close them, until you quit Runcom. `
        + 'It also gets what those tiles have: their messages, the tiles they opened, and anything they are allowed to control. Runcom sends it a short note about this now.'
        + `\n\nAsked by ${askedBy}, which then also controls ${target} and everything ${target} can control. Only say yes if you asked ${target} to run helpers.`
        + `\n\n${ids.join('\n')}`,
      buttons: ['Let it lead', NOT_NOW],
    };
  }
  if (level === 'read') {
    return {
      message: `Let ${asker} look at what ${T} ${one ? 'shows' : 'show'}?`,
      detail: `It can read what ${one ? 'it shows' : 'they show'}, including what scrolled by, what ${one ? 'it was' : 'they were'} last asked and the messages waiting for ${it}, see which ${one ? 'folder and program it is' : 'folders and programs they are'} in, and save how the tab is laid out. It cannot type or run anything. This lasts until you quit Runcom.${tail}`,
      checkbox: checkbox ? 'Also let it look at the other tiles in this tab' : '',
      buttons: ['Let it look', NOT_NOW],
    };
  }
  return {
    message: `Let ${asker} take control of ${T}?`,
    detail: `${asker} wants to type into ${T}, read what ${one ? 'it shows' : 'they show'}, run commands there, and rename, move or close ${it}, as if you were doing it yourself. `
      + `This lasts until you quit Runcom. ${asker} also gets what ${one ? 'it has' : 'they have'}: ${one ? 'its' : 'their'} messages, the tiles ${one ? 'it' : 'they'} opened, and anything ${one ? 'it is' : 'they are'} allowed to control.`
      + `\n\nOnly say yes if you asked ${asker} to use other tiles as helpers.${tail}`,
    checkbox: checkbox ? 'Also let it take control of the other tiles in this tab' : '',
    buttons: ['Let it take control', NOT_NOW],
  };
}

// The other-project question: a pane asks to put tiles in a project that is not its own.
// opts: { asker: 'Claude 1', home: 'api', project: 'docs', verb: 'open tiles' | 'move tiles' | 'merge tabs' }
function buildProject({ asker, askerFull, home, project, verb, open = false }) {
  return {
    message: `Let ${asker} work in “${project}” too?`,
    detail: `${asker} works in “${home}”. If you let it, until you quit Runcom it can ${verb} in “${project}”, which may hold other work of yours. `
      + `Without this, what it creates stays in “${home}”. Only say yes if you asked ${asker} to work there.`
      + (open ? `\n\n\u201c${project}\u201d does not ask before agents use its tiles, so this also lets ${asker} reach every tile there.` : '')
      + (askerFull ? `\n\nAsking: ${askerFull}.` : ''),
    buttons: ['Let it', NOT_NOW],
  };
}

// The third button of a permission sheet: allow, and stop asking in this project (trust.js).
function withDontAsk(q, project) {
  return { always: 'Don\u2019t ask again in this project',
    detail: `${q.detail}\n\n\u201cDon\u2019t ask again in this project\u201d means any program in any tile of \u201c${project}\u201d can read and type into the other tiles there, with no question, until you switch it off or close the project.` };
}

// A text that is too long, shortened in the middle with an ellipsis, so that it never reads as a whole (a folder cut at
// 40 characters looked like a real folder). A path keeps its last part whole: /private/tmp/…/the-folder-that-matters.
function shorten(text, max = 40) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  const slash = s.lastIndexOf('/');
  if (slash > 0) {
    const last = s.slice(slash); // "/the-folder"
    if (last.length <= max - 2) return `${s.slice(0, max - 1 - last.length)}…${last}`;
    return `…${last.slice(-(max - 1))}`;
  }
  const head = Math.ceil((max - 1) / 2);
  return `${s.slice(0, head)}…${s.slice(s.length - (max - 1 - head))}`;
}
module.exports = { build, buildProject, withDontAsk, nameList, NOT_NOW, shorten };
