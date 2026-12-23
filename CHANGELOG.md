# Changelog

All notable changes to Runcom. Newest first. The version number lives in `package.json` only.

## [1.4.0] - 2026-12-23

Most of what is new here was tested in hidden test copies with scripted stand-in agents, not with real Claude Code or Codex and not by hand. See Known limits.

### Decide and review

- **Decide (⌘⇧J).** The questions waiting for you, one card at a time; answer from the card, and nothing is sent until you press a key or click.
- **Saved answers (⌥⌘R).** After you give the same answer three times to the same simple, read-only Codex command, Runcom offers to save it. A saved answer is shown to you as "your usual"; it never answers for you.
- **Next up (⌘Y).** A short list at the top of the Overview of what is waiting on you. Agents can add to it with `runcom foryou add`.
- **Review finished work (⌥⌘V).** Agents hand in files with `runcom submit`; you mark them and press Send to give your decisions to the lead.
- **Results from helpers (⌥⌘U).** Pages and notes that agents put in the project's `.runcom/shelf/` folder, readable inside Runcom.
- **Dawn brief.** **Brief: what happened while you were away** in the command palette: what is waiting on you, what failed or stopped early, what finished, which files changed and what Runcom cannot tell. After more than an hour away, one line offers it; it never opens by itself.
- **Before and after.** For images and HTML pages an agent changed: the earlier and the present version side by side, with what differs outlined. Runcom keeps copies of such files automatically while an agent works (200 MB at most, on your Mac); open the view from the command palette or the button on a tile.

### Teams

- **Say what you want done (⌘⇧↵).** A lead agent is asked to propose a team and each job without starting anything; you choose which jobs to keep and press Start. ⌘⇧L chooses the lead.
- **Saved teams (⌘⇧Y).** Save a team's roles and instructions and send them to a lead again.
- **Find or send (⌘⇧K).** Jump to a tile, send it a message with `@name`, or see what is waiting.
- **Team wall (⌘⇧O).** One large card per tile in the project, with its state in words and shape; Return goes to the tile.
- **Park finished agents.** **Park this tile** or **Park all finished** in the command palette (or `runcom park`) ends a finished Claude Code process to free its memory and keeps the tile; Return on it continues the same conversation. Claude Code only.
- **Clips (⌥⌘Y).** Keep reports and pieces of text while Runcom runs, and type one into a tile without pressing Return for you.

### Notes and setup

- **Shared notes.** `RUNCOM.md` in the project folder holds facts agents and you share: `runcom remember "<sentence>"`, or **⌥⌘M**. Notes that came with a folder are shown to you before agents are told to read them.
- **Set up for agents.** A card offers to add the Runcom section to `CLAUDE.md` and `AGENTS.md` and to create `RUNCOM.md`, **Show what will be added** gives you the exact text first. It can be undone until you quit.
- **Teach it once.** **Make this a lesson** in the command palette (⌘⇧P) writes a one-line lesson into `CLAUDE.md`, `AGENTS.md` and `RUNCOM.md`, only when you press **Add lesson**. Agents already running have not read it.
- **Don't ask again in this project.** A third button on the permission question, and **View › Agents May Use Any Tile in This Project Without Asking**; **View › Never Ask Before Agents Use Tiles (All Projects)** does it everywhere. Off unless you switch it on; a mark in the toolbar switches it off.
- **A clearer "Show me around".** Every card names one action, and the practice run without AI is preselected.

### Files

- **Read-only file viewer.** Click a file in the explorer, or **Open file…** in the command palette: code with syntax colours, rendered Markdown, images, and changes against the last git commit. Only files inside an open project are shown.

### Reliability

- **"Stopped early?"** An agent that was asked to report and came to rest without doing so is marked, with where that judgement came from and how long ago.
- **What happened to a message.** `runcom send` ends by saying whether the text was delivered, only typed, or cannot be told.
- **A tile that gets no terminal says why** instead of staying blank.

### Fixed

- **Terminal leak.** 1.3.1 held one terminal for every tile opened until you quit it. A Mac has a limited number of them, so after enough tiles no app could open another. Each tile now holds one while it is open and none after.
- **Closing a tile ends what was started in it.** Programs started there with `nohup` or `disown` used to keep running after the tile was closed or Runcom quit; they are now ended, without a warning. A program that has detached completely (a tmux server, a daemon) is left running.
- **Two smaller leaks.** A closed tile no longer leaves behind the file handle that watched its shell, or its late output in memory.
- **The packaged app is checked to carry the patched terminal library.**
- **Resume all does what it says.** It runs the resume command where the conversation is known exactly. A guessed one is typed but not run, and the pane says "Check this command, then press Return". `runcom resume` still only types.
- **Claude Code is recognised as an agent.** Its process is named `claude.exe`, so in 1.3.0 and 1.3.1 the safeguards of `runcom send` were not active with it. `send` now refuses a brief typed at a question Claude Code is showing, and a brief that starts with `!` or `/`. `runcom start --trust` answers Claude Code's trust question by the keys read off the screen.
- **Several agents in one folder.** When an agent's conversation cannot be told apart from another's, Runcom offers to start the agent plain and no longer offers "continue the latest one", which could open the other agent's conversation.
- A key that is still held down no longer reaches a terminal it was not pressed in.
- `runcom run` accepts `--timeout` before the pane, right after it, or at the end.
- `runcom list` marks with `+` only the panes you may drive now.
- A test copy of Runcom that runs on its own data folder no longer takes messages meant for your normal copy.

### Known limits

- **⌘W while Before and after is open can close the terminal tile behind it.** A tile with nothing running closes without asking. Workaround: close the view with Esc.
- **Shared notes are not kept out of git.** `RUNCOM.md` sits in the project folder and can be committed like any file. Workaround: add it to `.gitignore` if the notes are private.
- **Shared notes are approved once per folder.** Later changes to `RUNCOM.md`, for example from `git pull`, are not asked about again. Workaround: read it after pulling.
- **Not every agent is told about the notes.** One you start by hand in a folder that was not set up is not. Workaround: use Set up for agents.
- **Undo on the setup card lasts until you quit.** Workaround: `runcom init --remove` in that folder.
- **"Stopped early?" is a judgement and can be wrong.** A program that reports no state may show "only typed" although it took the message. Workaround: read the tile.
- **Before and after watches images and HTML pages only**, within size and count limits, so a large project is watched in part. Workaround: open the subfolder that holds the results as its own project.
- **Previews in Results from helpers and Review run no scripts**, so charts drawn by script are missing, and a box with its own scrollbar cannot be scrolled. Workaround: open the page in your browser.
- **Saved teams start with empty instruction boxes.** Workaround: type each role's instructions once, then save.
- **⌘⇧↵ does not hide the list of a started team.** Workaround: Clear plan.
- **A parked tile still holds one terminal.** Workaround: close tiles you will not wake.
- **Waking does not restore start options** such as the permission mode. Workaround: set the mode again after waking.
- **The Overview shows a parked tile as "at prompt".** Workaround: look at the card on the tile, or `runcom list`.
- **After a restart, a lead may be unable to park or wake a helper it opened.** Workaround: press Return on the card yourself.
- **A tile you move out of a project where Runcom does not ask again can undo that move, back in, without being asked.** Workaround: close the tile or click the toolbar mark.
- **A lesson removed in the Notes panel is removed from `RUNCOM.md` only.** Workaround: remove it under **Lessons in this project**.
- **"It came back" on a lesson is counted by hand.** Workaround: press it in the lessons list when the mistake returns.
- **On the Team wall, a tile that only rang the bell says "wants you" but is counted in "needs you".** Workaround: read the card.
- **Team wall opened from the command palette while in the Overview: Esc lands in the tile.** Workaround: open and close it with ⌘⇧O.
- **On the Team wall, a killed agent can show "working" for about 10 seconds.** Workaround: wait, or open the tile.
- **Next up and Decide name a tile that stopped early only when nothing else is waiting.** Workaround: open the Overview.
- **The "stopped early?" mark does not survive a restart.** Workaround: check helpers after restarting.
- **In a team plan, a job you left out is matched by its role and folder:** if the lead renames it, it comes back ticked. Workaround: check the list before pressing Start.
- **The brief's offer cannot be reached by keyboard from a tile.** Workaround: ⌘⇧P, type "brief".
- **The brief cannot jump to a tile in another window, or to a closed one.** Workaround: switch window yourself.
- **In the brief, a deleted file shows "time unknown"** and may have been deleted before you left. Workaround: check with git.
- **Saying "No" to Claude Code's folder-trust question is not listed as a failure in the brief.** Workaround: none needed; the tile is back at its shell.
- **The brief has not been checked with a real sleep or screen lock, or with Codex.** Workaround: if no line is offered, open it with ⌘⇧P, "brief".
- **Closing a tile also ends `nohup` and `disown` jobs, without asking.** The question before closing looks only at the program in front. Workaround: run work that must outlive the tile outside Runcom.
- **After you type `exit` in a tile, `nohup` jobs keep running.** Workaround: close the tile with ✕ or `runcom close` instead.

### Previous version

1.3.1 stays available: [Runcom-1.3.1-arm64.dmg](https://github.com/venk-hub/runcom/releases/download/v1.3.1/Runcom-1.3.1-arm64.dmg). It has the terminal leak described above.

## [1.3.1] - 2026-12-20

### Fixed

- **Resuming an agent picks up its own conversation.** After a restart, the resume bar and the chip on a tile now type `claude --resume <id>` with the exact conversation the agent was in. Runcom reads it from the record Claude Code keeps for each running agent, where before it worked it out from file times. An agent started with a bare `claude --resume` or `claude --continue`, or one of several agents in the same folder, was recorded as a guess and offered `claude --continue`, which resumes the latest conversation in the folder, whoever's it is. The resume list says "exact" for these. The first restart after upgrading still uses what 1.3.0 recorded; from then on it is exact. Codex is matched as before.
- NOTICE no longer points at the earlier repository, which is not public any more.

## [1.3.0] - 2026-12-20

<!-- rename-entry -->
### Renamed

- **GridTerm is now Runcom.** Runcom was first published as GridTerm (versions 1.0 to 1.2). It is not affiliated with gridterm.com or its owner. New app name, window title, menus, DMG name and command (`runcom`). Same code, no warranty, and agents you run can act as you: see LEGAL.md. GridTerm 1.0 to 1.2 stay available as published, under the MIT License, in their own repository the earlier repository, no longer public, which stays as it is; Runcom continues in a new repository, github.com/venk-hub/runcom.
- **Licence:** Runcom 1.3.0 is released under the Apache License 2.0. Versions 1.0 to 1.2, published as GridTerm, were released under the MIT licence and stay under it. The licence changed from MIT to Apache-2.0 with this version; versions up to 1.2 remain under MIT. The licence is the Apache License, Version 2.0 (file `LICENSE`, with a `NOTICE` file); the copyright holder is the same. The plain-language limits in LEGAL.md now point at sections 7 (no warranty) and 8 (limit of liability) of the licence, and contributions sent in are licensed under it too (section 5).
- **Upgrading from GridTerm:** quit GridTerm, install Runcom (a new app, so it does not replace GridTerm.app), open it once, then drag GridTerm from Applications to the Trash. Do not run both: they share one set of tabs and settings. A second copy on the same data folder no longer starts (the running one comes to the front and says why), and a GridTerm that is still running is detected, and you are asked to quit it first. macOS asks again before the first open (Open Anyway), and may ask again for notifications. See the README, "Upgrading from GridTerm".
- **Nothing to migrate.** Your tabs, saved projects, saved tabs, journal and settings carry over: the data folder keeps its old name on purpose. In a project you set up before, run `runcom init` once: it rewrites the note in AGENTS.md and CLAUDE.md to use `runcom`, and moves a `.gridterm/` folder to `.runcom/`, keeping what is in it.
- Internal names that did not change, because files and programs on your Mac already use them: the `GRIDTERM_*` environment variables, the message folder `/tmp/gridterm-mail-<uid>/`, the `<!-- gridterm:start -->` markers in AGENTS.md and CLAUDE.md, the data folder and the app's bundle id. Not a missed rename.
<!-- /rename-entry -->

The first Runcom release, and the biggest since 1.0: agents that run other agents, a clearer first run, and a legal and privacy page. The rename is the first block below.

### Changed

- **A pane works in its own project.** `runcom new --tab …` (and `open-tab`, and New Tab in a pane's menu) used the project you were looking at, which could be a different one from the agent's. They now use the project of the pane that asked. Naming another open project with `--project` (for `new`, `move` and `merge-tab`) needs your approval, asked once per pane and project.
- **A new tile opens in the project's folder,** not the home folder.
- **Overview: a click zooms.** Click a row (or press ↵) to go to the pane and zoom it to fill the window; click another row and the zoom moves. ⌥-click or ⇧↵ goes without zooming; ⌘↵ or the zoom button gives the grid back.
- **One rule for "waiting for you".** A pane counts as waiting when it needs you or has failed; "done" does not count. The same rule drives the toolbar pill, the project strip, the most urgent item, tab counts, project rows, the Overview and ⌘J, and a second number always says what it counts.
- **Permission questions in plain words.** The questions an agent's request raises now say who is asking (the tile's number and name, what it runs and where), what exactly it may do, and what it may not. Take-control questions say "take control"; the safe answer ("Not now") is the one Return and Esc pick. What is granted and for how long did not change.
- **`runcom init` writes a working agreement,** not just a pointer: where the driver and workers work, one job and one folder each, the report line, who reviews and where the state is kept. `--structure` adds a `.runcom/` folder (README, board, briefs, reports), `--gemini` writes `GEMINI.md`, and `--remove` takes out exactly what was added. `runcom brief` has a matching "How to organise a multi-agent job" section, and `runcom init <pane>` tells a running agent the same.
- **A new icon:** a large lead tile with three helper tiles.

### Added

- **A first-launch notice and Help › Legal.** Before an agent can drive your terminals you are shown a short notice (what agents can do as you, that Runcom reduces the risk but cannot remove it, that you are responsible) and click "I understand". Help › Legal opens the full text: licence, no warranty, no affiliation, privacy. Runcom collects nothing and makes no network calls. This version sends nothing. A future version may offer anonymous usage statistics as an opt-in, off by default; it will ask before it sends anything, and people already using Runcom will be asked too.
- **A welcome card and a guided demo** for a first run: one main button (open a project), two quiet choices (try it with agents, or just a terminal). The demo is a driver and two workers in `~/Runcom Demo` with a stand-in script, so it needs no account.
- **Add a helper:** a labelled button for new profiles in every appearance (a plain + after two uses). It opens a new tile in the project folder with a terminal.
- **A project strip** under the toolbar (shown with two or more projects): counts per project and the most urgent item; the Overview can show one project.
- **Overview: Drivers.** A filter listing every pane that is driving others, in any project or tab, with its workers nested under it and a count of how many are working, need you, are done or failed. `runcom list` gains DRIVER and DRIVES columns.
- **`runcom start <pane> <agent>`** starts codex or claude in a pane so it can work alone in its folder, waits until it is ready, sends the task with a report line and reply token, and says whether it started working. A "trust this folder?" question is answered only with `--trust`. `--exec` runs one task with no screen (`codex exec`, `claude -p`) and prints the answer. `--ask`, `--model`, `--timeout`. It refuses a task that starts with `!` or `/` before launching the agent.
- **`wait` says what a blocked pane asks** and which key answers each choice, for a pane the caller may read anyway.
- What Runcom knows about each agent (start-up prompts and the safe answer, first characters it reads as commands, its footer, how to run it without a screen) is in one file, `bin/agents.js`.

### Fixed

- **`runcom send` can now exit 5 where it used to exit 0, and is safer.** With Codex and with stand-in programs it refuses a brief typed at a question the agent is showing (an approval, the start-up trust question) and says what the agent asks (`--answer` overrides), and it refuses a brief that starts with `!` (run as a shell command; `--raw` overrides) or with `/` (a slash command). With Claude Code 2.1.353 (which runs as claude.exe) these safeguards are not active yet in this version: check the tile before sending, and send long briefs from a file. It waits up to 20 s for an agent that is still starting (its terminal is still in line mode), then refuses with nothing typed. A long text is no longer cut off: where a terminal in line mode keeps at most 1023 bytes of one line, `send` says NOT SENT instead of delivering less. A known agent that has not reported any state yet gives "unreported" and exit 5; before, the same send said "sent" and exited 0, so scripts that chain on success (`runcom send … && next`) will notice. Every exit code of `send`, `start` and `wait` is in `runcom help`, `runcom brief` and the README.
- `send` took an agent's start-up "idle" report as proof that the brief had been received. It does not any more, and presses the second Enter when the text is still in the input box (Codex's footer "? for shortcuts" no longer counts as a question).
- After "Just give me a terminal" a new profile no longer shows the tip bar (the Add a helper button replaces it); a declined first-launch notice is held for a minute instead of asking again at once.

### Known limits

- **The send safeguards are verified with Codex and stand-in programs only.** With Claude Code 2.1.353 (which runs as claude.exe) these safeguards are not active yet in this version: check the tile before sending, and send long briefs from a file.
- **Not tested end to end with real agents.** Starting, briefing and driving Codex and Claude Code was tested against stand-ins and against recorded behaviour of Codex 0.179, not in a full session with live accounts. Codex that runs outside a pane's environment can mislabel its reports; its behaviour at a usage limit is untested; resuming a Claude Code conversation after a restart is not proven on a real session.
- A suggested prompt shown in an agent's input box (ghost text) may be taken as the text instead of what `send` typed. Not tested.
- The question that asks whether to replace a saved tab or project still says "Allow / Don't Allow", and refuses on Return and Esc, unlike the new plain-words questions.
- Native menus and drag and drop were checked in hidden windows and by their code, not clicked on a screen.
- The name "Runcom" has not been cleared as a trademark, and no check was made for the EU or the UK.

## [1.2.0] - 2026-12-20

A safety release with a lot of new ways to organise your panes. Agents must now ask before driving panes they did not create, restoring a session never runs anything by itself, and the app bundle is cleaner and carries the licence notices.

### Added

- **Projects.** A level above tabs. The chip at the left of the toolbar (`● name ▾`) names the current project and opens a switcher; each project has its own tabs, folder and colour, and ⌘1–9 count within the current project. Open projects, saved projects and saved tabs all appear in ⌘P. A "● N elsewhere" pill and the "● N need you ⌘J" counter cover every project, and ⌘J goes to the most urgent pane first. Sessions saved by 1.1 are grouped into projects on first launch (by git root, else the folder under `~/Projects`, else Home), and you are told once.
- **Move panes and tabs between tabs and projects.** Drag a pane's title bar onto another tab, onto `+` for a new tab, or use right-click › **Move to Tab ▸** or `gridterm move`. The terminal, scrollback, name and agent links stay intact. Drag a tab onto the project chip to move it to another project.
- **Merge tabs.** Drop a tab on the middle of another tab to merge them ("Merge into …"), or right-click › **Merge into Tab ▸**; drop it between tabs to reorder instead.
- **Undo for moves and merges.** ⌘Z puts a moved pane, a merged tab or a project move back; every merge and move says what it did with an **Undo** button. Moves done by an agent with `gridterm move` count as one undo step.
- **Overview (⌘I).** One list of every pane in every tab and project, with its state (needs you, error, working, done, at a prompt), how long it has been in that state, who is driving whom, filters, and search. Right-click a row to go to a pane, zoom it, pull it into your tab, move it, mark it seen or close it.
- **Tab features.** Right-click a tab: **Rename Tab…**, **Save Tab As…**, **Close Tab**, **Close Other Tabs** (one "still running" question for all of them). Saved tabs keep each pane's folder, name, colour and the command it was running (typed back without Enter, secrets filtered) and open from ⌘P or Shell › Open Saved Tab…; ⌘⌫ deletes one after a confirmation. New commands: `gridterm tabs`, `save-tab`, `open-tab`, `move`, `close --tab`.
- **A simpler toolbar and pane bars.** In **Classic** (the 1.1 look) the toolbar shows the project chip, tabs, the "need you" counter, Open project, new pane, files and the command palette; theme, columns, auto layout and broadcast moved to the View menu and the palette. The five new appearances (below) go further: see there. Tabs show how many of their panes need you. Pane bars show `#id` and name; the colour dot and the zoom and close buttons appear on the focused or hovered pane. The status line summarises the visible tab (needs you, error, working, done). The explorer starts closed (it stays open if you had it open).
- **Command palette (⌘⇧P)** lists every command, plus pane names and folders. **Shortcut sheet (⌘/)** shows every shortcut, grouped and searchable.
- **First run.** A new install opens one pane and a welcome card: *Open a project*, *Try it with agents*, or *Just a terminal*. It shows once and comes back from Help › Welcome to GridTerm. Open project asks once where you keep your code. The guided demo copies a small sample project to `~/GridTerm Demo` and runs a driver and two workers in it with a built-in scripted stand-in (no AI, no network, no account), with coach marks that follow what really happens, including the real consent question. At the end you can delete the demo folder.
- **Readable by default.** Dimmer text, borders and small type were made higher-contrast (text no smaller than 11 px in the chrome), keyboard focus is visible, the Pro Coder grey is lighter, and animations stop if macOS "reduce motion" is on.
- **Six appearances, switched live.** **Void** (the default for everyone), **Phosphor**, **HUD**, **Aurora**, **Blueprint**, and **Classic**, the 1.1 look. Choose one from **View › Appearance** or the command palette (⌘⇧P, "Appearance: …"); the change applies at once, without restarting and without touching the shells running in your panes, and your choice is remembered. In the five new appearances the toolbar shows only the project chip, the tabs and the "need you" signal; everything else (open project, new pane, files, Overview, layout, broadcast, themes) is on its shortcut, in the menus and in the palette. The command-palette button shows in Void, Phosphor and Aurora (in Aurora as a search field). Classic keeps the full toolbar.
- **Agents resume after a restart.** A journal records, for every pane, the agent running there and its own conversation, what it was last asked, its last report and who drives it; no terminal output or conversation text. After a quit, crash or reboot, panes come back with the same numbers and **Resume all** types each agent's own resume command at its prompt, without pressing Enter: `claude --resume <id>` or `codex resume <id>` where the conversation could be matched, otherwise the agent's "continue the latest here" command, marked as a guess. Tested with stand-in agents, not yet end to end with real ones. `gridterm journal` and `gridterm resume` do the same from the command line.
- **For developers:** a development copy started with `GRIDTERM_HIDDEN=1` (with `GRIDTERM_USER_DATA` and `GRIDTERM_SHIM_DIR` set to temporary folders) never shows or takes focus, so tests can run without interrupting you. Packaged builds ignore it. `npm test` runs the control-server permission tests, `npm run selftest:ci` the selftest with a time limit, and `npm run check-bundle` checks a packaged app.

### Security

- **Panes can no longer pretend to be each other.** Every pane gets its own private credential, and the `gridterm` command uses it automatically. `--from` is now only a label. Messages in `gridterm inbox` are marked `(verified)`, or `(UNVERIFIED …)` when the sender could not prove which pane it is; treat unverified ones as claims. Only a pane can read its own inbox.
- **A pane's credential counts only from inside that pane.** The app checks that the `gridterm` command asking really runs inside the pane's own process tree (about 25 ms a call), so a credential copied out of one pane does not work from another process.
- **A caller that disconnects at once is delivered UNVERIFIED.** A program that sends a message and exits immediately cannot be identified, so its message arrives marked UNVERIFIED (it is not treated as an attack and not refused). The `gridterm` command itself waits for its answer and is never in that case.
- **If GridTerm cannot check who is calling, it says so.** When the system tools it uses for the check (`lsof`, `ps`) fail or time out, calls that present a credential fail at once for about 15 seconds with a message that the fault is in GridTerm's check, not in your credential; messages still arrive, marked UNVERIFIED.
- **Reports from sandboxed agents (such as Codex), which can only leave a file in `/tmp`, are always shown as UNVERIFIED unless they carry a task token.** `gridterm send` replaces `{token}` in a brief with a fresh random token made for that driver, that worker and that task. A worker that reports with `--token {token}` shows in the driver's inbox as `(unverified sender, task token matches)`, which the driver may accept for the task it gave; a file with no matching token shows as `(UNVERIFIED: left as a file …)` and is a claim only.
- **A task token is narrow.** It works only for a message to the driver that issued it, from the pane number it was issued for; it expires after 6 hours and after 50 messages; the driver's next `send` to that worker cancels it; and it grants no permission (it cannot read, send to or list anything). It never appears in `gridterm list`.
- **Consent before driving panes you did not create** (see Changed).
- **Links in terminal output can no longer take over the window.** Links that try to open a new window or navigate the app are blocked. Links open in your browser only when you ⌘-click them, and only `http` and `https` links are allowed.
- **Debug hooks and Developer Tools are removed from packaged builds.** The environment variables used for development (`GRIDTERM_JS`, `GRIDTERM_SHOT` and similar) are ignored in the installed app and are not passed to your panes.
- **Text sent to a pane can no longer break out of a paste.** Terminal paste markers inside `gridterm send` text are removed, so the rest of the text cannot turn into keystrokes.
- **Secrets are kept out of the saved session.** A command line that looks like it carries a password, token or key (`-pSECRET`, `user:pass@`, `Authorization`, and similar) is saved as the program name only, and the session file is readable only by you. This is a best-effort check, not a guarantee. Sessions saved by 1.1 are cleaned the same way when they load.
- The message drop folder in `/tmp` (used by sandboxed agents that cannot reach the socket) is now private to each running GridTerm, must be owned by you, and files are written with mode 0600. This also fixes a bug where a message meant for one GridTerm could be delivered to another.

### Changed

- **Agents must ask before driving panes they did not create.** A pane may drive itself and the panes it started with `gridterm new`. Anything else (a pane you opened, a pane in another tab or window) raises a question on the window. **Allow** is remembered for that pair of panes until you quit; **Don't Allow** is remembered for 60 seconds so a looping agent cannot flood you with questions. The question has a box to allow the driver for every other pane in its own tab. `gridterm init <pane>` asks one question ("make this pane the driver of this tab?") and, if you allow it, briefs the pane. `list`, `wait`, `new` and reading your own inbox need no question. `gridterm rerun` (which only types a pane's saved command back, never presses Enter) asks the same question for panes the caller did not create, and with no target applies only to panes the caller may drive. `gridterm brief` and `gridterm help` explain this to agents.
- **Reading a pane and controlling it are now separate permissions.** Allowing an agent to *read* a pane (`read`, `focus`) is its own question and hands over nothing else. Allowing *control* (type, run commands, close, rename) is a second question, and it says plainly that the agent can then act as that pane, with everything that pane is allowed to do. `gridterm init <pane>` says the same. A "Don't Allow" on `init` is now remembered for 60 seconds too, so a looping agent cannot re-ask.
- **A question on screen no longer blocks other panes.** Questions are queued per asking pane, so one unanswered question does not stop other agents from driving their own workers. If the `gridterm` command that asked has ended (for example a timeout), the question is withdrawn and nothing is typed when you answer later. After you answer, the target is checked again (still there, still the expected program, still at a prompt), and `gridterm close` re-checks whether something is running.
- **Messages from another GridTerm are left alone.** A fallback message file carrying another running GridTerm's credential is no longer taken and delivered unverified here.
- **Upgrading from 1.1:** once 1.2 has started, 1.1 no longer puts its credential-less `gridterm` launcher back in `~/.local/bin` (1.2 marks its own launcher). Panes of a running 1.1 keep using 1.1's command.
- **Restoring a session no longer runs your commands.** The restore bar now says **Type them again**: each command that was running is typed at the pane's prompt **without pressing Enter**, so you can check it and press ↵. A command read back from the system loses its quoting (`rm -rf "Old Build"` comes back as `rm -rf Old Build`), so it must never run by itself. `gridterm rerun` does the same: it types the command and does not run it (check it, then `gridterm key <pane> enter`).
- **Every window is saved and restored**, each with its own tabs, not only the first. A window you close on purpose while others stay open is forgotten; quitting keeps them all. A restored extra window opens at the default position.
- **Closing a window now ends the programs running in it**, after the "still running" question, as the dialog always said. Reloading a window ends its old shells too, and a crashed window comes back from its saved session instead of staying blank.
- The "still running?" check when closing a pane, tab or window now looks at what is running at that moment, not a reading up to 3 seconds old.
- **The session file format changed (version 2).** GridTerm 1.1 will start fresh if it reads a 1.2 file, so going back to 1.1 loses the saved layout once.
- **Quit GridTerm 1.1 for good before using 1.2.** Until 1.2 has started once, 1.1 puts its own `gridterm` launcher in `~/.local/bin` every time it runs. If that launcher comes first on your PATH, `gridterm` in a pane runs the 1.1 command, which sends no credential: it cannot list or drive panes, and every report from a worker arrives marked UNVERIFIED. Once 1.2 has started, 1.1 leaves 1.2's launcher alone; starting 1.2 after the last use of 1.1 is enough.
- Agents whose commands do not inherit the pane's environment (for example ones run through a background service) can no longer `list`, drive panes or read their inbox. They can still send `msg`, which arrives marked unverified.

### Fixed

- Quitting GridTerm no longer ends with "Electron quit unexpectedly": the terminal engine was being shut down while it still had work queued. Verified in test instances; please tell us if you still see it.
- ⌘P (Open project) listed no folders because of a coding error; it now lists your open projects, then folders.
- Renaming a file in the explorer no longer overwrites a different file that already has the new name. A case-only rename still works.
- A damaged or hand-edited session file no longer gives a blank window; unusable tabs and panes are dropped and a fresh tab opens if nothing usable is left.
- The built-in selftest (`npm run selftest`) can now fail: it checks that each shell really ran a command and exited cleanly, and gives up after 20 seconds instead of hanging.

### Packaging

- **The app now contains only what it needs to run.** Internal documents, agent instruction files, the README, scripts and development tools are no longer shipped; the 1.1.0 build process was not set up to guarantee this, so the check is now automatic and fails the build.
- **The guided demo's sample project ships inside the app** (`assets/demo`), and the build and its bundle check now require it. If the appearances folder (`appearances/`) is present in the source, it ships too (only its `.css` and `.json` files), and the check requires it.
- **Licence notices are included inside the app** (`Contents/Resources`): GridTerm's licence, Electron's licence, Chromium's third-party licences and a generated list of the other components.
- **Intel builds are paused: GridTerm 1.2.0 is released for Apple Silicon only.** The release build, the DMG script and the CI check build and test `arm64` only. The Intel code path is kept (`npm run package:x64` builds an Intel app on request, and adding `"x64"` to `releaseArchs` in `package.json` brings it back to the release build, the DMGs and the workflows), but no Intel DMG is published, and the 1.1.0 Intel download stays as it was. If you are on an Intel Mac, stay on 1.1.0 for now.
- **When it is built, the Intel build contains Intel native modules, the Apple Silicon build Apple Silicon ones.** 1.1.0 shipped Apple Silicon modules in the Intel app and only worked by falling back to a second copy. The build now fails if any file has the wrong architecture. The Intel build has run under Rosetta only, not on an Intel Mac.
- The version number now lives in `package.json` only.
- **Packaged builds ignore `NODE_OPTIONS` and refuse `--inspect`** (Electron fuses, set at build time), so a debugger cannot be attached to the installed app from its command line. The `gridterm` command runs on the app's own bundled Node (`ELECTRON_RUN_AS_NODE`), so that mode is still on: a program running as you can still use the app binary as a plain Node interpreter, which it could do with any Node it has anyway.
- Builds are ready for signing and notarization with an Apple Developer ID and a draft-release GitHub workflow with checksums exists, but **this release is not signed or notarized unless that is done before it ships.** Until then macOS 15 and later needs System Settings → Privacy & Security → Open Anyway (see the README).

### Known limits

- A task token proves only that the sender saw the brief, not which pane or program it is: whoever can read the worker's screen or command line can leave that driver a message with it until it expires or is cancelled.
- A program that sends a message and exits at once cannot be identified, by any means available to GridTerm, so it stays UNVERIFIED.
- The pane credential stops panes and scripts from posing as each other. It does not stop malware running as you: on macOS a process of the same user can read another process's environment.
- Allowing *control* of a pane (not read-only access) also lets the driver read that pane's credential and act as that pane afterwards, using whatever that pane was already allowed to do. Allow a pane only if you would trust it with the other panes it can drive.
- Secret detection in the saved session is a heuristic and misses, for example, a token passed as a bare argument.
- Killing GridTerm with `kill` (SIGTERM) skips the normal quit and can leave shells running; quit with ⌘Q.
- Not yet tested with a real consent dialog click-through or with live Codex turns. The Intel build has never been run on Intel hardware.

## [1.1.0] - 2026-12-19

Agents can drive panes, sessions restore, and panes say when they need you.

### Added

- **Agent control.** A `gridterm` command in every pane talks to the app over a Unix socket only the user can open: `list`, `run`, `send`, `key`, `read`, `wait`, `msg`, `inbox`, `name`, `new`, `rerun`, `close`, `focus`. An agent or script in one pane can run commands in the others, start other agents, hand them tasks and get the results back.
- `gridterm init` adds a pointer to `AGENTS.md` and `CLAUDE.md` in a project (or briefs a running agent with `gridterm init <pane>`); `gridterm brief` prints a how-to written for agents; `gridterm help` lists every command.
- The driving pane and the panes it drives are marked in the window.
- **Knowing when a pane needs you.** Programs that report state through the Program Status Protocol (OSC 7501), OSC 9 / 777 notifications or the terminal bell get a badge in the pane title bar (needs you, done, error, working), a dot on the tab and a macOS notification when you are not looking. ⌘J jumps to the next waiting pane. Zooming a pane (⌘↵) lists the tab's other panes with their state.
- **Sessions.** Tabs, layout, folders, colours and pane names are saved as you work and restored on launch. What was running is offered back with one click, not restarted behind your back.
- Open Project (⌘P), panes titled by folder and git branch, tabs named after their project, and a prompt before closing a pane, tab or window that still has something running.
- A copy run from source is marked DEV.
- File explorer sidebar (⌘B), which follows the focused pane's folder: open files, drag paths into panes, right-click to `cd`, edit, open a pane there, reveal or copy the path. A second, browse-only explorer; move (drag, ⌥ to copy), copy, cut and paste through the macOS pasteboard, trash, rename, new folder, duplicate, multi-select. Views: tree, Finder-style list with sortable Date/Size/Kind columns, icons with Quick Look previews, and columns with a file preview; clickable breadcrumbs that accept drops. (From the git history, 2026-12-18 after the 1.0.0 release; not in the GitHub release notes.)

### Known limits (from the 1.1.0 release notes)

- Codex's sandbox blocks the control socket, so Codex can work as a worker and report back but cannot act as the driver.
- A freshly started agent may show an update or sign-in prompt that has to be dismissed before it takes work.
- Only the first window's layout is saved.
- The Intel build had not been run on Intel hardware.

### Install note

Unsigned: the 1.1.0 DMGs are not signed with an Apple Developer ID.

## [1.0.0] - 2026-12-18

First release (tag `v1.0.0`, commit 5a2ffba).

### Added

- A terminal for macOS that runs many shells side by side in an auto-arranging grid (Electron, xterm.js, node-pty).
- Tabs of grids, broadcast typing to every pane in a tab, zoom, find, themes and a tmux-style status line.
- App icon; a DMG build script for Apple Silicon and Intel; a self-test that spawns four shells in parallel.

### Install note

Unsigned: the 1.0.0 DMGs are not signed with an Apple Developer ID.
