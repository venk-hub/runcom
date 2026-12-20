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
  create, without you having allowed it in the dialog.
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
  tabs and projects are typed at the prompt and never run by themselves; a way to make one run is a vulnerability.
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
- **Windows and tabs are not a security boundary.** Every window of one Runcom works the same way.
- **What every pane can see without asking.** `runcom list`, `tabs`, `projects` and `wait` show any program in
  a Runcom pane every pane's program name, folder, reported status and the last instruction it was given.
  Reading a pane's screen needs your approval; this summary does not.
- **A pane's status is what is printed in it.** The status badge, the answer of `runcom wait` and Runcom's
  notifications come from text printed in that pane, by its program or by anything it displays. Runcom does not
  verify them.
- **An agent's own commands.** An agent in a pane can run any command your account can, without going through
  Runcom.
- **Prompt injection through panes.** Text printed by one program that persuades an agent in another pane to do
  something harmful is a real risk with any tool of this kind. Reports and ideas are welcome, but many cases
  cannot be fixed in Runcom alone.

## Downloads

Releases are not yet signed or notarized by Apple. Download only from the
[Releases page](https://github.com/venk-hub/runcom/releases) of this repository.
