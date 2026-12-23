<p align="center">
  <img src="assets/icon.png" width="128" alt="Runcom icon" />
</p>

<h1 align="center">Runcom</h1>

<p align="center">
  A Mac terminal where one coding agent runs the others,<br/>
  and panes tell you when they need you.
</p>

<p align="center">
  <a href="https://github.com/venk-hub/runcom/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/venk-hub/runcom?label=release&color=ff8a1f"></a>
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue"></a>
  <img alt="macOS, Apple silicon" src="https://img.shields.io/badge/macOS-Apple%20silicon-lightgrey">
  <img alt="Signed and notarized" src="https://img.shields.io/badge/signed%20%26%20notarized-yes-success">
</p>

<p align="center">
  <a href="https://github.com/venk-hub/runcom/releases/latest/download/Runcom-1.4.0-arm64.dmg"><img alt="Download Runcom for macOS (Apple silicon, .dmg)" src="https://img.shields.io/badge/Download%20for%20macOS-Runcom%201.4.0%20.dmg-ff8a1f?style=for-the-badge&logo=apple&logoColor=white" height="44"></a>
</p>

<p align="center">
  <sub>Apple silicon · signed and notarized · <a href="https://github.com/venk-hub/runcom/releases/latest">all downloads and checksum</a></sub><br/>
  <sub>Previous version: 1.3.1 · <a href="https://github.com/venk-hub/runcom/releases/download/v1.3.1/Runcom-1.3.1-arm64.dmg">Runcom-1.3.1-arm64.dmg</a></sub>
</p>

<p align="center">
  <a href="https://runcom.sh">Website</a>
  ·
  <a href="#install">Install</a>
  ·
  <a href="#quick-start-with-agents">Quick start</a>
  ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

![Four panes in a grid in the Void look: a driver pane and three workers, one done, one asking a question, one with a failed test](docs/screenshot.jpg)

<sub>A staged demo: the panes run a scripted stand-in, not a real agent session.</sub>

Start an agent in one pane and ask it for something bigger than one task. It can open the other panes, start
more agents there, hand each one its part, wait for them and bring the results back to you. You stay the
reviewer: each pane's title bar says whether it is working, done, failed or **needs you**, and **⌘J** takes you
to the next one that does.

- **Not tied to one vendor.** The `runcom` command types into and reads from ordinary terminal panes, so a
  worker can be any agent or program that runs in a terminal. The driver must be able to reach Runcom's control
  socket: Claude Code can; Codex's sandbox blocks it by default, so Codex works as a worker, not as the driver.
- **Free and open source** (Apache-2.0). Runs locally on your Mac (macOS only). No account and no sign-in.
  The agents you run in panes talk to their own services; [PRIVACY.md](PRIVACY.md) says what Runcom itself does.

> **Good to know.** Runcom is new and maintained by one person. AI agents you run can act as you: read [LEGAL.md](LEGAL.md) and [PRIVACY.md](PRIVACY.md) before you let one drive your terminals. Runcom was first published as GridTerm (versions 1.0 to 1.2) and is not affiliated with gridterm.com or its owner; coming from GridTerm, see [Upgrading from GridTerm](#upgrading-from-gridterm).

## What is new in 1.4

- **Decide (⌘⇧J):** answer the questions waiting for you, one card at a time.
- **Team from a sentence (⌘⇧↵):** a lead is asked to propose the jobs first; you choose and press Start.
- **Shared notes (⌥⌘M):** `RUNCOM.md` holds what you and your agents want remembered.
- **Set up for agents:** one card; **Show what will be added** lets you read it first.
- **Teach it once:** turn a correction into a lesson in the files your agents read.
- **Fewer questions, if you choose:** switch permission questions off for a project (off by default).
- **File viewer:** read code, Markdown, images and git changes without leaving the window.
- **Before and after:** see what changed in images and HTML pages.
- **Park finished agents:** free their memory, keep the tile, continue later.
- **Review and results:** agents hand in work for you to mark and send back.
- **Dawn brief:** what happened while you were away, from the command palette.
- **Team wall (⌘⇧O):** every tile in the project as a large card with its state.
- **Status you can check:** "stopped early?", where each state came from, and whether a message was delivered.
- **Fixed:** 1.3.1 held one terminal for every tile opened until you quit it.

The full list, with known limits, is in the [changelog](CHANGELOG.md).

## Install

**Requires a Mac with Apple silicon (M1 or newer).** The download is signed with a Developer ID and notarized by Apple.

1. Download the Apple silicon DMG, `Runcom-1.4.0-arm64.dmg`, and the file `SHA256SUMS` from
   [Releases](https://github.com/venk-hub/runcom/releases/latest), into the same folder.
2. Check the download. In Terminal, in that folder (for example `cd ~/Downloads`):

   ```sh
   shasum -a 256 -c SHA256SUMS
   ```

   It must print `Runcom-1.4.0-arm64.dmg: OK`. If it says FAILED, or can't find the file (a browser may have
   renamed it, for example to `… (1).dmg`), don't open it.
3. Open the DMG and drag **Runcom** into **Applications**.

4. Open Runcom from Applications. The first time, macOS asks whether to open an app downloaded from the internet: click **Open**.

Runcom is signed with a Developer ID and notarized by Apple. Notarization is an automated check by Apple for known malware; it is not a review of what the app does. You can check the download against `SHA256SUMS` (step 2), read the source in this repository, or [build it yourself](#build-from-source).

### Upgrading from GridTerm

Runcom is GridTerm renamed (1.3.0 is the first version under the new name). It is a new app file, so it does **not** replace `GridTerm.app`:

1. Quit GridTerm (⌘Q).
2. Install Runcom as described above (download, check, drag **Runcom** into **Applications**) and **open it once**. macOS asks once before the first open (**Open**), and may ask again for notifications.
3. Drag **GridTerm** from Applications to the Trash.

Do not run both. They share one set of tabs and settings, so a second copy on the same data folder does not start (the running one comes to the front and says why), and a GridTerm that is still running is detected and you are asked to quit it first.

**Where the old project is.** GridTerm's repository is no longer public. Versions 1.0 to 1.2 were released under the MIT License, and copies already distributed stay under it. Runcom continues the project here, at [github.com/venk-hub/runcom](https://github.com/venk-hub/runcom): download Runcom from its Releases page.

**What carries over.** Your tabs, saved tabs, saved projects, history, appearance and settings, because the data folder (`~/Library/Application Support/GridTerm`) keeps its name on purpose: nothing is copied or moved. The first-launch notice you accepted stays accepted.

**Projects and agents you already have.** The old command name `gridterm` still works, silently: it just runs `runcom`, so projects, scripts and running agents that call it keep working. Run `runcom init` once in a project you set up before: it rewrites the note in AGENTS.md and CLAUDE.md to use `runcom` (it replaces the old section, it does not add a second one), and moves a `.gridterm/` folder there to `.runcom/`, keeping what is in it. `runcom init --remove` still takes it all out again.

## Quick start with agents

1. Open Runcom and press **⌘P** to open your project folder (or pick **Pick a folder to work in** on the welcome card
   the first time).
2. Run `runcom init` there, once per project. It adds a short working agreement to the project's `AGENTS.md`
   and `CLAUDE.md` (it never touches the rest of those files), so agents started there know they can use the
   other panes and how to work together: the driver stays in its own pane and opens workers in its own project,
   each worker has one job and one folder it may write to (or its own git worktree and branch), every brief ends
   with the report line, results come back by message, a worker that did not write the code reviews it, and the
   running state is written down (`runcom journal` plus a board file) so a restarted driver can pick up.
   `runcom init --structure` also creates a small `.runcom/` folder: `README.md` (the agreement), `board.md`
   (tasks: owner pane, folder, status), `briefs/` and `reports/`. Files that already exist are never overwritten, and
   `.runcom/` is added to `.gitignore` only if you say so (`--gitignore`, or "y" when it asks in a terminal).
   `--gemini` also writes `GEMINI.md`, the file Gemini CLI reads. It also creates `RUNCOM.md`, the shared notes, if there is
   none. `runcom init --remove` takes out what init added, and keeps `RUNCOM.md` or a scaffold file if anything has been
   written in it.
3. Start your agent in that pane, as you normally would.
4. Ask it for something that benefits from several panes, in plain words: *"Use the other panes: run the tests
   in one, and have a second agent write the docs while you fix the bug."*

The agent opens and briefs the workers, waits for them and brings back their results. You watch the badges,
answer any pane that says it needs you, and carry on. If an agent is already running, `runcom init <pane>`
briefs it in place and makes it the driver of its tab, after Runcom asks you once.

**You stay in charge of your panes.** An agent can freely drive the panes it opens itself (`runcom new`).
Before it reads or controls any other pane, such as one you opened, Runcom asks you in a dialog (reading and
controlling are asked separately). Your answer holds until Runcom quits. You can switch these questions off yourself (below). See [Security](#security-who-can-drive-your-panes).

### First run and the guided demo

The first time Runcom opens (no saved session), it shows one pane and a welcome card with three choices:

- **Pick a folder to work in (↵).** The first time, it asks where you keep your code (it lists whichever of `~/Projects`,
  `~/code`, `~/dev`, `~/src`, `~/Developer` and `~/GitHub` exist, or lets you choose a folder), then opens a terminal in the folder you pick.
- **Show me around (3 minutes) (T).** A guided demo, with a practice run that needs no AI or account preselected. Runcom first tells you what opens, where it
  writes and what it costs. It then copies a tiny sample project to `~/Runcom Demo` and opens it as its own
  project with three panes: a driver and two workers, `tests` and `docs`. The driver fixes a failing test through
  one worker and writes a docs page through the other, which asks your permission first. Coach marks follow what
  actually happens. You can run it with a **scripted stand-in** that needs no AI, no account and no network, or
  with an agent you have installed (it uses your own account). The card offers Claude Code, Codex and OpenCode
  when it finds them, but only Claude Code is known to work as the driver: Codex's sandbox blocks the control
  socket by default, and the others are untested. When the driver first uses the
  workers, you see the real permission question (see [Security](#security-who-can-drive-your-panes)). At the end
  you can delete `~/Runcom Demo` (it goes to the Trash), keep the demo tab, or open your own project.
- **Just give me a terminal (esc).** The card closes and a one-line tip shows ⌘D, ⌘P and ⌘⇧P.

The card shows once. **Help › Welcome to Runcom** brings it back, and the demo is also in the command palette
(⌘⇧P, type "demo").

**What has been tested.** Status badges and driving have been tested with Claude Code. Codex can't be the driver
(its sandbox blocks the control socket by default). A Codex worker runs in a sandbox that cannot prove which pane
it is in, so its report arrives marked *unverified*. Runcom gives the driver a way to trust it anyway: when the
driver sends a brief, Runcom replaces `{token}` in it with a code made for that one task. A report that carries
the code shows up as *unverified sender, task token matches*, and the driver accepts it for the task it gave. The
code expires, is replaced whenever the driver briefs that worker again, and lets a worker do nothing except leave a
message. In Codex's read-only sandbox profile even leaving a message file is blocked. A Claude-style driver
(a script issuing the same `runcom` commands) has driven real Codex 0.179 sessions through hidden test instances
of Runcom: start-up questions, long briefs, approval questions, reports through the sandbox, and the
`codex exec` route. It has not been run for long
tasks, with an exhausted usage limit, or with Claude Code as the worker. The guided demo has been
run end to end with the scripted stand-in and, in a hidden test copy, with Claude Code; not with Codex. Resuming
agents after a restart has been tested with stand-in agents, and resuming Codex is untested. Most of what is new in
1.4 was tested in hidden test copies with scripted stand-in agents and synthetic key presses, not with real Claude
Code or Codex and not by hand. The
permission dialogs, dragging with the mouse and the native menus have had little testing by hand.
The protocol and the `runcom` command are not specific to any vendor, but other agents have not been
tested with Runcom yet.
If you use one, [an issue](https://github.com/venk-hub/runcom/issues) saying what worked and what didn't helps.

## Features

### One agent drives the others

- **A `runcom` command in every pane.** An agent or script in one pane can open panes, run commands in them,
  start other agents, hand them tasks, wait for them and collect their results. See
  [Driving panes from an agent](#driving-panes-from-an-agent).
- **Built for a program to use, not just a person.** `send` reports whether the program actually started
  working or showed no reaction. `wait` blocks until workers have finished, and exits with a different code if
  one is blocked on a question or failed. `run` returns the command's own output and exit code. Workers report
  back with `runcom msg`, and the driver collects the messages with `runcom inbox`.
- **One command to set up.** `runcom init` in a project folder, and every agent started there knows about it.
- **You can see who is driving.** The driving pane gets a purple border and a badge listing the panes it
  controls and which ones it is waiting on. A pane being driven gets a cyan border and a `⌁ driven by #1` badge,
  which stays while it is working or needs you.

### Every pane tells you when it needs you

- **A badge in the title bar:** `● needs you · <the question>`, `✓ done`, `✗ error` or `… working 60%`. This works
  for any program that reports its state with the
  [Program Status Protocol](https://control-codes.page/proposals/osc-7501/) (OSC 7501). Anything that rings
  the terminal bell or sends a notification escape (OSC 9 / OSC 777) gets a `● wants you` badge. No setup.
- **Counts you can't miss.** If you aren't looking at that pane you get a macOS notification. Each tab shows
  how many of its panes need you, the toolbar shows `● N waiting ⌘J` for the whole window, and `● N waiting elsewhere`
  next to the project name counts panes in other projects. **⌘J** takes you to the next pane waiting on you, in
  any tab or project.
- **A status line for the tab you're in:** how many panes need you, failed, are working or are done, most urgent
  first.
- **Zoom one pane, keep an eye on the rest.** Zoom a pane (**⌘↵**) and the other panes, in every tab and
  project, are listed down the side with their state and what they are working on. Click one to switch to it.
- **Panes say where they are.** Each title bar shows the pane's `#id`, its name, the folder and the git branch.

![The Overview: every tile in every project listed with its state, what it was last asked and who is driving it](docs/overview.jpg)

<sub>Staged demo, as above.</sub>

### Overview: every pane in one place (⌘I)

Press **⌘I** (or click **Overview** in the toolbar, shown in the Classic appearance) to dock a list of every pane in every tab and project on the
right. Each row shows what the pane is running, its state (needs you, error, working, done) and for how long,
what it was last asked, and which agent is driving it. Filter to **Needs you**, **Working**, **Done** or **Drivers**, search
by name, folder or program, or click a row: Runcom goes to that pane (switching tab and project if it has to) **and zooms it to fill the window**,
with the Overview still open beside it. Click another row and the zoom moves there; press ⌘↵ or the pane's zoom button to
get the grid back. **⌥-click** (or **⇧↵**) goes to a pane without zooming it. **⇲ pull here** moves a pane into the tab you're in.
The list beside a zoomed pane works the same way.

**Drivers** lists every pane that is driving others, in any project or tab. Each driver is a row, its workers sit under
it (state, name, program, where, what each was last asked, how long), and a line on the driver counts its workers: how many are
working, need you, are done or failed. A pane with no driver and no workers is not listed there. `runcom list` shows the same
relation in its DRIVER and DRIVES columns.

In the list: ↑↓ move, ↵ go and zoom, ⇧↵ go without zooming, ⌘↵ zoom on/off, ⌥↵ pull here, esc back to the pane.

### Projects

Runcom keeps each piece of work in a project: a folder with its own tabs. The name at the top left shows which
project you're in; click it to switch, or press **⌥⌘1…9** or **⌥⌘]** / **⌥⌘[**. **⌘P** on a folder takes you to
its project, or opens a new one (**⇧↵** opens it in a new tab, **⌘↵** as a new pane in the tab you're in).
What an agent creates (`runcom new`, `open-tab`, and so on) lands in the agent's own project, whichever project you happen to be looking at; to put panes in another project it must name it with `--project`, and Runcom asks you first. Programs in the projects you're not looking at keep running, and `● 2 elsewhere` tells you when something there
needs you. The **Project** menu has New Project, Open Project, Open Saved Project, Rename Project, Colour, Save Project As,
Next and Previous Project, Close Project and Close Other Projects.

Save a whole project's layout with **Project › Save Project As…** and reopen it from **Project › Open Saved
Project…** or ⌘P. As with session restore, its commands are typed at the prompts for you to check, never run.

### Tabs: move, merge, save

- **Move panes between tabs.** Drag a pane by its title bar onto another tab, or onto **+** to give it a tab of
  its own, or right-click the title bar › **Move to Tab**. To move a pane or a tab to another project, drag it
  onto the project name and drop it on a project in the list that opens. Nothing in the pane is interrupted:
  whatever runs there keeps running, with its scrollback, status badge, name and colour, and an agent that was
  driving it still is. Tabs re-flow their layout, and a tab you empty closes.
- **Merge tabs.** Drag a tab onto the middle of another to merge all its panes into it, with nothing they run
  interrupted. Drop it on the edge of a tab to reorder instead. Or right-click a tab › **Merge into Tab**.
- **Close tabs.** Right-click a tab for **Close Tab** and **Close Other Tabs**. Runcom asks first if something
  is still running.
- **Saved tabs.** Set up a tab the way you like it, with folders, pane names and colours, and the commands you run
  there, then right-click it › **Save Tab As…** (also in the Shell menu). Open it again from **Shell › Open Saved
  Tab…** or **⌘P**, where saved tabs are listed first. The commands are typed at each prompt for you to check,
  never run on their own, and command lines that look like they hold a password or token keep only the program's
  name. To delete a saved tab, select it in the list and press **⌘⌫**.
- **Undo.** Moved or merged something by mistake? Choose **Edit › Undo** with the mouse (it names the action:
  Undo Move, Undo Merge, Undo Reorder), or press **⌘Z** right after the move; **⇧⌘Z** redoes it. Once you type in a
  pane, ⌘Z no longer undoes the move, so it never does anything surprising in a terminal.

Moving or merging a pane you didn't create asks you first when an agent does it, as driving it does. Panes move
between tabs of the same window.

### Every command in one place: ⌘⇧P and ⌘/

- **Command palette (⌘⇧P).** Type to find any command, project, tab or pane, with its shortcut. ↵ runs a command
  or goes to a pane; ⌘↵ also zooms the pane. It also has "Move pane to tab…" and "Merge this tab into…".
- **Keyboard shortcuts (⌘/).** A searchable sheet of every shortcut, grouped.

### Pick up where you left off

- **Sessions restore, every window.** Each window's tabs, their names and layout, and every pane's folder,
  colour and name are saved as you work and come back when you reopen Runcom, even after a crash.
- **Nothing runs behind your back.** Each restored pane shows what was running. **Type them again** (or
  `runcom rerun`) types those commands back at their prompts *without* pressing Enter, so you check each one
  and press ↵ yourself. A command line that looks like it holds a password or token is saved as the program
  name only.
- **Agents pick up where they were.** Runcom keeps a journal of every pane and agent: the project and tab, the
  folder and branch, which agent runs there and its own conversation, what it was last asked, what it last
  reported, who drives it and who it drives, and the messages waiting for it. If Runcom closes, crashes or the
  Mac restarts, the panes come back with the numbers they had and a bar offers **Resume all**: it shows where
  each agent was. **Resume all** then runs each agent's own resume command where Runcom knows exactly which
  conversation it was; anything it had to guess is typed but not run, and the pane says **Check this command, then press Return**. Where Runcom could
  match the agent's conversation, that is `claude --resume <id>` or `codex resume <id>`; where it could not, it
  types the agent's "continue the latest conversation in this folder" command and marks it as a guess. If several agents of one kind share the folder, it types the plain command instead (a new conversation) and says the conversation could not be matched. A driver agent that was restarted runs `runcom journal` to see where everything
  was and `runcom resume 3 4` to bring the workers back. The journal holds no terminal output and none of the
  agent's conversation files; it does keep short pieces of what was said through Runcom. It lives in your user-data folder, readable only by you.
- **Open Project (⌘P).** Type a few letters of a project or workstream folder, or of a saved tab or project,
  and go there.
- **Shared notes (⌥⌘M).** Short facts about a project, added with `runcom remember "<sentence>"` or in the drawer.
  They live in `<project>/RUNCOM.md`, an ordinary file that git will pick up unless you ignore it. Agents that Runcom
  starts with a task are told to read it first; a `RUNCOM.md` that came with a folder is shown to you before that.
- **Asks before closing work.** Closing a pane, a tab or the window asks first if something is still running in front.
  Background jobs started with `nohup` or `disown` are ended with the tile, without a question.

### Decide, teams and review

- **Decide (⌘⇧J).** The questions waiting for you, one card at a time. Nothing is sent until you press a key or click.
- **Saved answers (⌥⌘R).** After the same answer three times to the same simple, read-only Codex command, Runcom
  offers to save it and then shows it to you as "your usual". It never answers for you.
- **Next up (⌘Y).** What is waiting on you, at the top of the Overview.
- **Say what you want done (⌘⇧↵).** A lead agent proposes a team; you pick the jobs and press Start. **⌘⇧L** chooses
  the lead.
- **Saved teams (⌘⇧Y).** A team's roles and instructions, ready to send to a lead again.
- **Brief (⌘⇧P, "brief").** What is waiting, what failed or stopped early, what finished and which files changed since
  you were last away for more than an hour (if you have not been, at most the last 24 hours). Offered in one line after more than an hour away.
- **Team wall (⌘⇧O).** One large card per tile with its state in words and shape; Return goes to the tile.
- **Find or send (⌘⇧K).** Jump to a tile, or message it with `@name`.
- **Park (⌘⇧P, "park").** Ends a finished Claude Code process to free its memory and keeps the tile; Return
  continues the same conversation. Also on the tile's right-click menu, and `runcom park` / `runcom wake`.
- **Clips (⌥⌘Y).** Reports and text kept until you quit, typed into a tile without pressing Return for you.
- **Review finished work (⌥⌘V).** Mark what agents handed in with `runcom submit`, then send your decisions to the lead.
- **Results from helpers (⌥⌘U).** Pages and notes from the project's `.runcom/shelf/` folder.
- **"Stopped early?"** marks an agent that was asked to report and stopped without doing so. It is a judgement: read
  the tile.

### Files and changes

- **File viewer.** Click a file in the explorer, or **Open file…** in the command palette. Read-only: code, Markdown,
  images, and changes against the last git commit.
- **Before and after.** The earlier and present version of images and HTML pages, side by side. Open it from the
  command palette or the button on a tile.
- **Set up for agents.** Offered when you open a folder as a project or an agent is first seen in it. It adds a short
  section to `CLAUDE.md` and `AGENTS.md` and creates `RUNCOM.md`; **Show what will be added** gives you the exact text
  first.
- **Make this a lesson** (command palette, ⌘⇧P). Writes a one-line lesson into `CLAUDE.md`, `AGENTS.md` and `RUNCOM.md`, only when you
  press **Add lesson**. Agents already running have not read it.

### A real terminal

- **Real shells in a grid.** Every pane is your own login shell (zsh, bash, …) in a real PTY, so your config,
  `PATH`, vim, ssh and git behave as they do in Terminal.app. The grid lays itself out (2×2, 3×2, …).
  Each tab has its own grid.
- **Broadcast (⌘⇧B, or View menu).** Every keystroke goes to all panes in the tab, with a striped banner while
  it's on. Turning it on asks first if programs are running in the tab.
- **File explorer (⌘B, closed until you open it).** A sidebar that follows the focused pane's folder, with a second explorer
  (**⌘⇧E**) for moving files between folders, Finder-style views, and drag-and-drop of files into a pane to
  type their paths.
- Per-pane colour tags, find in scrollback, ⌘-click links and adjustable text size. The grid's columns are in
  the View menu (⌘] / ⌘[ / ⌘0).

### Appearances

Runcom has six appearances: **Void** (the default), **Phosphor**, **HUD**, **Aurora**, **Blueprint** and
**Classic**. Each sets the look of the window and the terminal colours together. Choose one in
**View › Appearance**, or type "appearance" in the command palette (⌘⇧P). The switch is live: every pane, new
and existing, changes at once, and shells keep running. Your choice is remembered. People who upgrade from 1.1
get Void too; switch to Classic in **View › Appearance** if you want the 1.1 look back.

**Classic** looks the way Runcom did before appearances existed, and it is the only one with colour themes
(Pro Coder, GitHub Dark, Dracula, Solarized Dark, Nord, and Terminal.app's Basic, Pro and Homebrew; **⌘⇧T** cycles
them). The other five set their own terminal colours.

**The five new appearances, including the default, use a minimal toolbar.** At rest it shows the project name,
the tabs, **+**, the `● N waiting ⌘J` counter, a **Notes** button for the project, and a button for a feature that has
something for you (such as Decide or Clips). So in Void there is no Overview button: the Overview is **⌘I**, and the
command palette is **⌘⇧P**. Nothing is gone, it is just not on the toolbar:

| Hidden from the toolbar | Still there |
|---|---|
| Overview | ⌘I, View › Show Overview, palette |
| Open project | ⌘P, Project menu, palette |
| + pane | ⌘D, Shell menu, palette |
| files | ⌘B, View menu, palette |
| command palette button (see below) | ⌘⇧P, View › Command Palette |
| a pane's zoom and close buttons | shown on the focused or hovered pane; ⌘↵, ⌘W |

The palette button is the exception: it is visible in Void, Phosphor and Aurora, and hidden in HUD and Blueprint.
The shortcut works in all five.

The status line keeps the tab's states (`● N need you ✗ N error … N working ✓ N done`) and shows broadcast while it
is on; the mode, tab name, focused pane and shortcut hint are hidden.

## Driving panes from an agent

Inside any pane, `runcom` talks to the window it is running in. An agent (or a script) in one pane can use
the others as workers: run commands in them, start other agents, hand them tasks and get results back.

**Who may drive what.** A pane may drive the panes it created with `runcom new` freely (they show `+` in
`runcom list`). For any other pane, Runcom first asks you in the window: reading its screen and
controlling it (`send`, `key`, `run`, `close`) are asked separately, and your answer holds until Runcom quits.
If you decline, the command fails with "did not allow" and nothing is sent. If the agent stops waiting, the
question is withdrawn. The simplest setup is for the driver to open its own workers: `runcom new --name worker1`.

```sh
runcom init                                  # once per project: the working agreement for agents started there (--structure, --gemini, --remove)
runcom brief                                 # a short how-to written for an agent: start here
runcom list                                  # panes: id, name, what is running, state, what each was last asked
runcom new --name tests                      # open a pane (--cwd <dir>, --tab, --count <n>)
runcom run 2 npm test                        # run in pane 2; prints its output, exits with its exit code
runcom send 3 codex                          # start a program in pane 3 …
runcom wait 3                                # … and block until it has settled
runcom read 3 --lines 15                     # look at it before the first brief
runcom send 3 --expect codex < task.txt      # hand it a long brief from a file
runcom wait 2,3,4                            # all finished, or at once if any is blocked on a question or failed
runcom inbox --wait --count 3                # collect the results the workers sent back
runcom name 3 tests                          # a name you can use in place of the id
runcom journal                               # after a restart: where every pane and agent was
runcom resume 3 4                            # type those agents' resume commands (you check them and press Enter)
runcom help                                  # everything else: key, msg, rerun, close, focus, …
```

**Codex (or Claude Code) as a worker, in one step.** `runcom start` does what used to take five commands: it
starts the agent in a pane so it can work on its own in its folder, waits until it is ready, sends the task with the
report line and a reply token, and says whether the agent started working.

```sh
runcom new --cwd ~/work/api --name cx       # a pane in the worker's own folder
runcom start cx codex --task task.txt --trust
runcom wait cx                              # if it is BLOCKED, wait prints the question and the key for each answer
runcom inbox --wait --timeout 15            # the report (Codex's arrives as "unverified sender, task token matches")
runcom start cx codex --exec --task task.txt   # or no screen at all: codex exec / claude -p; the answer is printed
```

- A "trust this folder?" question is answered only with `--trust`: whether to trust a folder is your decision, not
  Runcom's. Without it `start` stops, says what Codex asks and which key answers it.
- Started this way, Codex does not stop to ask before it goes beyond its folder: what needs more fails and Codex says
  so. `--ask` lets it ask, and `wait` then shows you the question.
- `send` refuses to type a brief into an agent that is asking a question (it would be taken as the answer, and its
  Enter would pick the default), and refuses a brief that starts with `!` (Codex and Claude Code run that line as a
  shell command). `--answer` and `--raw` say you mean it.
- Codex runs its commands in a sandbox that cannot use Runcom's socket: it can be a worker, not a driver.

Tabs and projects from a script (moving or merging a pane you didn't create needs the same approval as driving
it):

```sh
runcom tabs                                  # tabs of every window, with their project
runcom projects                              # projects: number, name, folder, tabs, panes
runcom move 3,4 --new-tab workers            # move panes into a new tab, programs undisturbed
runcom move tests 1                          # into tab 1 (by number or name); --project <name> for another project
runcom merge-tab 2 1                         # merge tab 2 into tab 1
runcom move --undo                           # undo the last move or merge (--redo to redo it)
runcom close --tab 2                         # close a tab and its panes (--force if a program is running)
runcom save-tab devsetup                     # save your tab's setup; runcom open-tab devsetup reopens it
runcom save-project myshop                   # save your project's layout; runcom open-project myshop
runcom new --project shop                    # a pane in another project (by name or folder)
```

Commands from a saved tab or project are typed at the prompts without Enter: check them before pressing Enter.
Replacing a saved tab or project that this pane did not save itself (`--replace`) asks you first.

`wait` exits with 0 when every pane has finished, 3 if one is blocked on a question, 4 if one failed or
closed, and 2 on timeout.

`send` exits with 0 when the text was sent, 5 when it is not certain that it arrived, and 1 when it was refused (nothing
typed). Exit 5 has these reasons: `unconfirmed` (the program showed no reaction, so the text may be sitting unsent),
`closed` (the pane closed), `unreported` (a known agent that has not reported any state yet, so it may still be
starting) and `NOT SENT` (the program's terminal is still in line mode, as an agent's is for its first moments, and the
text has a line of over 1000 bytes, which such a terminal would cut off: send waits up to 20 seconds for the program to
start, then refuses with nothing typed). A script that does `runcom send … && next` therefore stops on 5: read the pane, then decide.
`runcom start` exits with 0 when the agent has started working (with `--exec`, the agent's own exit code, or 124 if
it was still running after the timeout), 1 when refused or misused, 2 when the agent was not ready within `--timeout`,
3 when it asks something `start` will not answer (a trust question needs `--trust`), 4 when it did not start, closed or
failed, and 5 when the task was typed but the agent showed no reaction.

How results come back. A worker's screen is a poor place to read a result from (it is wrapped to the pane's
width and mixed with the program's interface), so workers send messages instead. Put this line in the brief;
`send` fills in `{driver}`, `{pane}` and `{token}` for each worker:

```
When you finish, run: runcom msg {driver} --from {pane} --token {token} "<your result>"
```

`runcom inbox` marks each message **(verified)** when it was sent from inside that pane, or **(UNVERIFIED)**
when the sender could only claim a pane number or left it as a file. A message from a worker that could only leave
a file shows as *unverified*. If it carries the task's code it shows as *unverified sender, task token matches*:
accept that for the task you gave. An unverified message without a matching code is a claim from an unknown
program.

Notes:

- `send` waits for the program to finish echoing the text before pressing Enter, then checks that a program
  which reports its state actually started working, and says so (`sent, and it has started working`, or
  `typed, but the program showed no reaction`). If it says the second, read the pane: the brief may be sitting
  at the prompt waiting for Enter.
- `wait` relies on programs reporting their own state (see the Program Status Protocol above). For a program
  that reports nothing it can only say `gone quiet`: read the pane before sending more.
- Always `runcom read` a freshly started agent before its first brief. If it is showing an update, login or
  trust prompt, the brief would be typed into that prompt and its Enter would choose an answer.
- `run` is for panes sitting at a shell prompt. It sources a small helper to mark where the output starts and
  ends, so the line you see typed in that pane is `. "$GT_RUN" <id> '<command>'`.
- Some agents run their commands through a background service that doesn't inherit the pane's environment,
  or in a sandbox that may not open Runcom's socket. For those, the installed app puts a `runcom` launcher
  in `~/.local/bin` (if that folder exists), and `runcom msg` falls back to leaving the message as a file
  in `/tmp/gridterm-mail-<uid>/`, which Runcom collects. Sending a message to a pane id therefore works from
  anywhere, but such a message arrives **(UNVERIFIED)**. Every other command works only from a program running
  inside a Runcom pane (its shell, or something started from it); calls from anywhere else are refused.
- To keep workers out of each other's way, give each its own folder, or its own `git worktree` when several
  must change the same codebase. `runcom brief` explains how.

## Security: who can drive your panes

Runcom lets a program in one pane (usually an AI agent) drive the others: type into them, read their screen
and run commands. Since 1.2 that power is fenced:

- **Your own panes stay yours.** An agent may freely drive the panes it created with `runcom new`. To touch
  any other pane, such as one you opened yourself or one in another tab or window, Runcom first asks you in a
  dialog. The dialog names both panes and what is running in them. Reading a pane's screen and controlling it
  (typing, keys, running commands, closing) are separate questions. Where it applies, a checkbox extends the
  answer to the other panes in the agent's own tab. Your answer holds until you quit Runcom. If you say no,
  nothing is sent, and the same request can't ask again for a minute. If the agent stops waiting, the question
  disappears and nothing is done.
- **Allowing control means allowing the agent to act as that pane.** Anything that runs in a pane can use that
  pane's identity. So an agent you allow to control a pane also gets what that pane has: its messages, the panes
  it created and everything it is allowed to control. Allow control only over panes whose sessions you would hand
  to that agent anyway. Allowing an agent only to *read* a pane gives it none of that.
- **`runcom init <pane>` asks once** whether that pane may become the driver of its tab. If you allow it, the
  agent can use the panes already in that tab without further questions, and the point above applies to each
  of them.
- **Each pane has its own credential.** Every pane's shell gets a random credential (`$GRIDTERM_CALLER_ID`), and
  Runcom uses it, not any claimed pane number, to tell who is calling. Runcom also checks that the program
  calling is really running inside that pane (its shell, or something started from it), so a credential copied
  out of one pane is refused anywhere else. Programs outside every pane can only leave messages.
- **Messages show where they came from.** `runcom inbox` marks each message **(verified)** if it was sent from
  inside that pane, or **(UNVERIFIED)** if the sender could only claim a pane number (for example, an agent
  sandbox that strips environment variables, or one that could only leave the message as a file, which Runcom
  cannot trace to a pane). A message from a worker that could only leave a file shows as *unverified*. If it
  carries the task's code it shows as *unverified sender, task token matches*: accept that for the task you gave.
  An unverified message without a matching code is a claim from an unknown program. No
  pane can read or empty another pane's inbox, except one you allowed to control that pane (see above).
- **Local files are private to you.** The control socket (in `~/Library/Application Support/GridTerm/`) and the
  saved session file can be opened only by your user account.
- **Links open in your browser.** ⌘-click opens a link in your default browser, never inside Runcom.

**What you see.** The question is a sheet on the window of the pane that is asking, with buttons that say
what they do, for example **Let it** and **Not now**. **Not now** is the default, so pressing ↵ or esc refuses. When the tiles concerned are all in one project, a third button, **Don't ask again in this project**, switches the questions off there. If that
window isn't in front, the Dock icon bounces. The sheet names tiles as the window does: `#3 “tests”` for a pane with a name, `Tile #3` without one,
and "Claude #3" only for a pane whose program really is `claude`; it also says what each one is running and in which
folder (`#3 “tests” (zsh in ~/proj)`), so you can tell which tile is the one running `ssh`. There are three kinds of question:

- *"Let Claude #3 look at what #4 “tests” shows?"* (**Let it look**) Allowing it lets that pane read what “tests” shows,
  scrollback included, what it was last asked and the messages waiting for it, see which folder and program it is in,
  and save how the tab is laid out, until Runcom quits. It cannot type or run anything there: that would be a
  separate question.
- *"Let Claude #3 take control of #4 “tests” and #5 “docs”?"* (**Let it take control**) Allowing it lets Claude #3 type into
  them, read their screens, run commands there and rename, move or close them until Runcom quits. The sheet also
  says that Claude #3 then gets what they have: their messages, the panes they opened and anything they are allowed to
  control (see above).
- *"Let Claude #1 lead this tab?"* (**Let it lead**), raised by `runcom init <pane>`. Claude #1 gets control of the
  other panes of its tab and is sent a note about it at once; the pane that ran `runcom init` gets control of Claude #1
  and of everything Claude #1 can control.

The same questions cover moving, merging, closing and renaming panes an agent didn't create, and saving another
pane's tab. An agent that wants to replace a saved tab or project it didn't save itself is asked about too
(*"Let pane #A (…) replace the saved tab "X"?"*), because the old setup can't be got back.

**Switching the questions off.** If you do not want to be asked, you can say so: **View > Agents May Use Any Tile in
This Project Without Asking**, the third button on the question ("Don't ask again in this project"), or **View > Never
Ask Before Agents Use Tiles** for every project. Then any program in a tile of that project (or any tile) can read and
type into the other tiles there, including an agent that text on screen has tricked. Tiles of other projects are still
asked about when you switch off the questions for one project only. A mark in the toolbar shows that it is on, and one
click switches it off. The per-project switch belongs to that open
project: it stays through a rename and a restart of Runcom, and ends when you close the project (opening the folder
again asks again, and so does another project with the same name). It is off unless you switch it
on; no `runcom` command can switch it on, and `runcom consent status` shows it.

**What every pane can see without asking.** `runcom list`, `tabs`, `projects` and `wait` show any program in a
Runcom pane every pane's program name, folder, reported status and the last instruction it was given. Reading a
pane's *screen* needs your approval (unless you switched the questions off); this summary does not. And a pane's status (its badge, the answer of
`runcom wait`, the notifications) comes from text printed in that pane, by its program or by anything it
displays: Runcom does not verify it.

**What this does not protect against:** programs already running under your macOS account. They can act on your
files, your other apps and your accounts without Runcom. Runcom refuses a credential copied out of a pane, but
it is not a defence against malware running as you, which may reach a pane in other ways (your shell's start-up
files, for example). Every program running inside a pane counts as that pane, so anything an
agent starts there has its permissions. Programs that leave a pane (a tmux server, a background service, a
detached job) and messages a sandboxed agent leaves as a file can only leave messages, which arrive UNVERIFIED (a message that
carries the task's code shows as *unverified sender, task token matches*).
An agent in a pane can also run any command your account can, without going through Runcom. Windows and tabs are not a security
boundary: every window of a Runcom works the same way. To keep an untrusted agent away from production
sessions, run it under a separate macOS user account, or don't keep those sessions open in the same Runcom.

Please report security problems privately, not in a public issue: see [SECURITY.md](SECURITY.md) for how, and
for what counts as a vulnerability.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| New tab | ⌘T |
| New pane in this tab | ⌘D |
| New window | ⌘N |
| Open a project, folder, saved tab or saved project | ⌘P |
| Next / previous project, project 1–9 | ⌥⌘] / ⌥⌘[ , ⌥⌘1 … ⌥⌘9 |
| Jump to the next pane that needs you | ⌘J |
| Overview of every pane | ⌘I |
| Command palette | ⌘⇧P |
| Keyboard shortcuts sheet | ⌘/ |
| Undo / redo the last pane or tab move (right after it) | ⌘Z / ⇧⌘Z |
| Close pane / close tab | ⌘W / ⌘⇧W |
| Go to tab 1–8 / last tab | ⌘1 … ⌘8 / ⌘9 |
| Next / previous tab | Ctrl+Tab / Ctrl+⇧Tab (or ⌘⇧] / ⌘⇧[) |
| Rename tab | double-click it, or ⌘⇧R |
| Broadcast typing to all panes in the tab | ⌘⇧B |
| Show / hide file explorer | ⌘B |
| Second file explorer | ⌘⇧E |
| Zoom focused pane | ⌘↵ |
| Move focus between panes | ⌘⌥ + arrows |
| More / fewer columns, auto layout | ⌘] / ⌘[ / ⌘0 |
| Find in pane | ⌘F |
| Clear pane | ⌘K |
| Next colour theme (Classic only) | ⌘⇧T |
| Bigger / smaller text | ⌘= / ⌘- |
| Answer waiting questions (Decide) | ⌘⇧J |
| Find or send | ⌘⇧K |
| Team wall | ⌘⇧O |
| Next up | ⌘Y |
| Say what you want done / choose the lead | ⌘⇧↵ / ⌘⇧L |
| Saved teams | ⌘⇧Y |
| Saved answers | ⌥⌘R |
| Shared notes | ⌥⌘M |
| Review finished work | ⌥⌘V |
| Results from helpers | ⌥⌘U |
| Clips | ⌥⌘Y |

In the file explorer: **⌘C / ⌘X / ⌘V** copy, cut and paste files (also with Finder), **⌘⌫** moves to the
Trash, **F2** renames, **⇧⌘N** makes a folder, and holding **⌥** while dropping copies instead of moving.

## Build from source

Requires an Apple silicon Mac, Node.js 22.12 or newer (Electron, `@electron/rebuild` and `@electron/packager` all require it) and Xcode
command line tools (`xcode-select --install`).

```sh
git clone https://github.com/venk-hub/runcom.git
cd runcom
npm ci                  # exact versions from package-lock.json; also rebuilds node-pty for Electron
npm test                # core tests, then the feature module tests; many open hidden windows, so it takes several minutes
npm run test:contract   # contract tests for the runcom command
npm start               # run in development
npm run selftest        # opens 4 shells and checks each one runs a command; exits 1 if any fails
npm run selftest:ci     # the same with a time limit and a throwaway data folder (what CI runs)
npm run package         # builds dist/Runcom-darwin-arm64/Runcom.app and checks the bundle
npm run package:x64     # optional and unsupported: an Intel build, dist/Runcom-darwin-x64/Runcom.app
npm run package:all     # arm64 and the optional Intel build
npm run dmg             # DMGs in dist/ plus dist/SHA256SUMS; the Intel DMG is not published
npm run icon            # re-renders assets/icon.svg into icon.png and icon.icns
```

The version number lives only in `package.json`; the build and the DMG script read it from
there. Packaging (`scripts/build.js`) ships only the files the app needs and then checks the bundle: contents,
architecture and version (`npm run check-bundle -- <path to Runcom.app> <arm64|x64>` runs that check on its
own). Builds are unsigned unless Apple signing credentials are set in the environment (`APPLE_SIGNING_IDENTITY`
to sign; `ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` as well to notarize). Without them the build says
that it skipped signing.

To run a development copy next to the installed app without touching its saved session, give it its own data
folder: `GRIDTERM_USER_DATA="$(mktemp -d)" npm start`.

## How it works

Runcom is an [Electron](https://www.electronjs.org/) app. The main process (`main.js`) spawns one
[node-pty](https://github.com/microsoft/node-pty) pseudo-terminal per pane and relays bytes over IPC.
The renderer (`renderer.js`) draws each pane with [xterm.js](https://xtermjs.org/) and arranges them with
CSS grid. `preload.js` is the narrow bridge between the two. `control.js` is the socket server behind the
`runcom` command in `bin/`, which runs on the app's own bundled Node.

## Licence

Runcom 1.3.0 and later are licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [LEGAL.md](LEGAL.md). The software is provided "as is", without warranty (sections 7 and 8 of the licence). Contributions you send in to be included are licensed under the same licence, with no additional terms, unless you say otherwise in writing (section 5 of the licence). Versions 1.0 to 1.2, published as GridTerm, were released under the MIT licence; copies already distributed stay under it, and their repository is no longer public. Runcom is not affiliated with gridterm.com.
