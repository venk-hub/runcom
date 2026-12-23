# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub: on the
[repository's Security tab](https://github.com/venk-hub/runcom/security) choose **Report a vulnerability**.
Only the maintainer can see the report.

You will get a first reply within 7 days. You will be told when the problem is fixed, and credited in the
release notes if you want that.

## Supported versions

Only the latest release receives fixes.

## What counts as a vulnerability

Runcom runs your own shells with your own permissions, and lets a program in one pane drive other panes. The
README section [Security: who can drive your panes](README.md#security-who-can-drive-your-panes) describes how
that is fenced. Anything that gets around those fences is a vulnerability. For example:

- **Driving a pane without consent.** A program types into, reads, runs commands in or closes a pane it did not
  create, without you having allowed it in the dialog or switched the questions off (below).
- **Acting as another pane.** A program is treated as a pane it is not running in, even if it presents that
  pane's credential, or its message is shown as **(verified)** when it should be **(UNVERIFIED)**. Runcom accepts
  a pane's credential only from that pane's shell or a program started under it, and checks this for every call.
- **A task token that does more than it should.** A task token (see below) lets one worker leave messages for
  the one driver that briefed it, until it expires or that driver briefs the worker again. A token that works for
  another driver or worker, after it expired or was cancelled, or that gives any control over a pane, is a
  vulnerability.
- **Reading or emptying another pane's inbox** without having been allowed to control that pane.
- **Access from outside your account.** Another macOS user, a web page, a link, or a file you only opened can
  reach the control socket, the message folder in `/tmp/gridterm-mail-<uid>/`, or the saved session.
- **Content escaping a pane.** Text printed in a pane (escape sequences, links) makes Runcom run something,
  open a page inside the app, or type into another pane.
- **A restored or saved command running by itself.** Commands from session restore, `runcom rerun`, and saved
  tabs and projects are typed at the prompt and do not run by themselves. The exceptions are **Resume** (all
  of them, one row, or a tile's resume chip), which runs the resume command where Runcom knows the conversation
  exactly, and waking a parked tile (by you, or by the tile that opened it, with `runcom wake`), which runs that
  conversation's resume command. A way to make
  anything else run is a vulnerability.
- **Secrets on disk.** Command lines that look like they hold a secret are saved by program name only; a case
  where a secret ends up in the saved session or a saved tab is worth reporting.

## Known limits, not vulnerabilities

- **Other programs running as you.** Any program under your macOS account can read a pane's credential (for
  example with `ps`). Runcom refuses it unless the program runs inside that pane, and logs the refusal. But such
  a program can still act as you everywhere outside Runcom: on your files, your other apps, your accounts.
- **Inside a pane, every program counts as that pane.** Whatever runs under a pane's shell, including programs an
  agent starts there, can use that pane's permissions.
- **Programs that leave a pane can only leave messages.** Programs no longer running under the pane's shell, such
  as background services, or programs detached from it (a tmux server, or a `nohup` or `setsid` job whose shell
  has exited), cannot act for the pane; their messages arrive **(UNVERIFIED)**. So do messages a sandboxed agent
  leaves as a file in `/tmp/gridterm-mail-<uid>/`, because a file can't show which program wrote it.
- **Reports from sandboxed workers, and task tokens.** A driver can still accept such a report: `runcom send`
  puts a reply token, made for that one task, into the worker's brief, and a report that carries it shows in the
  inbox as *unverified sender, task token matches*. The token proves only that the sender saw the brief, not which
  pane it is: whoever can read the worker's screen or its command line (`ps`) can use it, to leave that driver a
  message, until it expires (6 hours) or the driver briefs that worker again. It cannot read, type into or
  control any pane.
- **Callers that disconnect at once.** Runcom identifies who is calling by looking at the other end of the
  connection, and the `runcom` command stays connected until it is answered. A program that sends a request and
  exits straight away has gone before it can be looked at: a message from it arrives **(UNVERIFIED)**, and any
  other request from it is not carried out.
- **If the check itself fails.** If the system tools used to identify callers (`lsof`, `ps`) are missing or hang,
  calls that present a pane credential are refused for a few seconds at a time, with a message that says so, and
  messages arrive **(UNVERIFIED)**; Runcom records it in its log.
- **What you allowed.** An agent you allowed to control a pane can act as that pane, with its messages, the
  panes it created and everything it is allowed to control.
- **The questions can be switched off, by you only.** "Agents may use any tile in this project without asking"
  (View menu, or the third button of the question) lets any program in a tile of that project read and type into
  the other tiles there; "Never ask" does the same for every tile. Both are off unless you switch them on. In the
  signed app the saved setting is sealed with a Keychain key, so a program cannot switch it on by writing the file.
  The seal has limits: a program that kept a copy of the file from when the switch was on can put it back, and it
  reads as on at the next launch (the mark in the toolbar shows it); a program that can change the app, or get at
  its key by running as the app, is outside what this protects against.
  The switch belongs to one open project: closing it ends the switch, and a new project with the same name and folder
  asks. The saved session is a plain file, so after a restart the switch holds only if the saved entry of its window (every
  project and tab in it, in order) is unchanged from what Runcom last saved, checked against the sealed setting; after
  any edit Runcom asks again. A project that is given extra tabs on restore (a window saves more projects than are
  brought back) also asks again. A tile you move out of a switched-on project can undo that move, back in, without
  being asked (`runcom move --undo` or `--redo`); close the tile or switch the setting off to prevent it. Not covered: a program that puts back older copies of both files, or that changes
  which conversation a "resume" button reopens (that list is a plain file too; you press the button).
- **Windows and tabs are not a security boundary.** Every window of one Runcom works the same way.
- **What every pane can see without asking.** `runcom list`, `tabs`, `projects` and `wait` show any program in
  a Runcom pane every pane's program name, folder, reported status and the last instruction it was given.
  Reading a pane's screen needs your approval (unless you switched the questions off); this summary does not.
- **A pane's status is what is printed in it.** The status badge, the answer of `runcom wait` and Runcom's
  notifications come from text printed in that pane, by its program or by anything it displays. Runcom does not
  verify them.
- **An agent's own commands.** An agent in a pane can run any command your account can, without going through
  Runcom.
- **Project files that steer agents.** `RUNCOM.md`, `CLAUDE.md` and `AGENTS.md` are read by agents and can be
  changed by anything that can write in the folder. Runcom asks before telling agents to read a `RUNCOM.md` that
  came with a folder, but does not ask again about later changes, such as those from `git pull`.
- **Previews of project files.** The file viewer and the previews show files from your projects inside Runcom with
  scripts off. **Open in your browser** and **Open in default app** hand the file to another program, where its
  scripts can run.
- **Secrets in kept reports are masked by pattern only.** The brief's record (`features/brief.json`, readable only by
  your account) keeps short reports from agents. A secret with no keyword or known prefix is not recognised and is
  kept there as written.
- **Prompt injection through panes.** Text printed by one program that persuades an agent in another pane to do
  something harmful is a real risk with any tool of this kind. Reports and ideas are welcome, but many cases
  cannot be fixed in Runcom alone.

## Downloads

Releases are signed with a Developer ID and notarized by Apple, which is an automated check for known malware and
not a review of what the app does. Download only from the
[Releases page](https://github.com/venk-hub/runcom/releases) of this repository, and check the file against
`SHA256SUMS`.
