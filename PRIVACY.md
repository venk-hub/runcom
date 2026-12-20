# Runcom privacy

*Last checked against the code: 20 December 2026. Not reviewed by a lawyer.*

**Short version.** Runcom does not collect, send or sell anything about you. It has no account, no analytics, no crash reports and no update check. Its own code opens no network connections. What the AI agents you run send to their vendors is between you and those vendors.

## What Runcom does not do

- It does not send your commands, folders, terminal text, files or settings to anyone.
- It does not check for updates and does not load anything from the internet into its window. The window's content policy allows only the app's own files and inline images.
- It does not record or save what appears in your terminals.
- It has no sign-in.

*How this was checked.* A search of the app's code found no network calls (no fetch, web socket, HTTP client, update or crash-report code). The only network-related module the code loads is for a local file socket on your Mac. In addition, a 20-second hidden run on 20 December 2026 showed no network connections made by the app. That shows its behaviour on one run. **It does not prove that the Chromium engine inside the app never contacts anything in any situation, and that has not been verified.** This page says "Runcom's own code" for that reason.

## What Runcom saves on your Mac

All of it stays on your Mac. The session, saved-tab, saved-project and journal files, and the socket, are readable only by your user account (file mode 0600). The appearance and preference files use your Mac's normal file permissions, and your Mac's own user separation applies.

| What | Where | What it holds |
|---|---|---|
| **Session** | `~/Library/Application Support/GridTerm/session.json` | Your windows, tabs and layout; for each pane its folder, name, colour and the command that was running. A command that looks like it holds a secret (a password, token, key, header, or `user:pass@`) is saved as only the program's name. |
| **Saved tabs and projects** | `saved-tabs.json`, `saved-projects.json` in the same folder | Setups you saved: folders, pane names, commands (same secret filter). |
| **Journal** | `journal.json` in the same folder | A running record that lets you resume after a quit or crash. For each pane: folder, git branch, program, the command (filtered), the agent's name and its conversation ID and title, the last instruction it was given (first 200 characters), the last report (first 500 characters), the text of up to 20 unread messages, and who is driving whom. Task codes are stored only as a hash. Text in it is passed through a filter that hides things that look like passwords, tokens and keys. **The filter is best effort and can miss a secret.** It never holds terminal output. It does hold short pieces of what you and agents typed to each other through Runcom. |
| **Appearance** | `appearance.json` in the same folder | Which appearance you chose. |
| **Preferences** | the app's own browser storage, in the same folder | Text size, theme, panel layout, projects folder, and which first-run cards you saw. |
| **Local message channel** | a socket file `control-<number>.sock` in the same folder, while the app runs | How the `runcom` command and the app talk. Only your account can use it. |
| **Message drop (fallback)** | `/tmp/gridterm-mail-<your user id>/` | If an agent runs in a sandbox that cannot use the socket, `runcom msg` leaves a small file here: the message, the sender and a pane credential. The folder is private to your account. The file is removed when delivered, or about a minute after it is found undelivered. |

Delete any of these files to forget what it holds. Quitting Runcom does not delete them.

## What Runcom reads from other programs

To let you resume an agent's conversation, Runcom looks at the **names and dates** of the agent's own session files: `~/.claude/projects/<folder>/` for Claude Code, and `~/.codex/sessions/<year>/<month>/<day>/` for Codex. For Codex files it also reads the first line (at most 16 KB) to find the folder, and keeps nothing else from the file. It does **not** read or keep the conversation. It does not send any of this anywhere.

## Things Runcom writes outside its own folder

- `~/.local/bin/runcom`: a small launcher script, only if that folder already exists, and only over a file Runcom itself wrote. It also writes a launcher named `gridterm` there, which only runs `runcom`: older projects and running agents still call that name.
- `AGENTS.md` and `CLAUDE.md` in a project folder: only when you run `runcom init` there. `runcom init --remove` takes the section out.
- `~/Runcom Demo` (or a numbered variant): only if you choose the guided demo.

## Other things you may notice

- **Links.** Runcom opens a web address in your browser only when you click a link or a menu item that opens one.
- **Notifications.** A macOS notification can show a pane's status text. It stays on your Mac.
- **Agent version check.** The welcome card runs `<agent> --version` for agents installed on your Mac, locally. If those programs contact their vendors, that is their behaviour.
- **Your shell's environment.** Every pane starts with your normal environment plus `GRIDTERM_*` variables, including a random credential for that pane. Programs in that pane can read it. It is a local secret, not personal data.
- **Signing.** The app is signed with an Apple Developer ID in the name of the maintainer. That name is visible in the app's signature. It is not collected from you.

## What the programs you run do

A terminal runs your shell, and your shell runs whatever you tell it to. **Programs in your panes can use the network and read or change your files. That is their behaviour, not Runcom's.** Claude Code, Codex and other agents send what you give them to their own services, under their own terms and privacy policies. Runcom does not see or control that, and it does not change your agreement with those providers.

Any program that runs as you can use Runcom's local socket to type into your panes and read their screens. That is how one agent drives another. See SECURITY.md and the security section of the README before you let an agent drive panes where you are logged in to important systems.

## Your rights

Runcom holds no personal data about you on any server. The files above are yours, on your Mac. You can read, copy and delete them.

## Changes

If a later version collects anything, this page will say so first, and it will be off unless you turn it on.

## Contact

Privacy questions: the repository's issue tracker. Security problems: the private report in SECURITY.md.
