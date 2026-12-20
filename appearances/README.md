# Appearances

Runcom has six appearances: `classic`, `phosphor` (the default), `void`, `hud`, `aurora` and `blueprint`. You choose one in **View › Appearance**. The choice is saved in `appearance.json` in the user-data folder.

`GRIDTERM_APPEARANCE=<id>` in the environment forces an appearance for one run without saving it. Use it for testing and screenshots.

## Your two files

Each new appearance owns exactly two files in this folder. Nobody else edits them.

| File | What goes in it |
|---|---|
| `appearances/<id>.css` | **Every rule is scoped under `html.ui-<id>`**, e.g. `html.ui-void #toolbar { … }`. It is linked after `style.css`, so at the same specificity your rule wins. Define your tokens on `html.ui-<id>` itself. |
| `appearances/<id>.json` | `{"name": "Void", "terminal": {…}, "fontFamily": …, "fontSize": …, "lineHeight": …}`. `terminal` holds xterm.js theme keys: `background`, `foreground`, `cursor`, `cursorAccent`, `selectionBackground`, `black` `red` `green` `yellow` `blue` `magenta` `cyan` `white`, and `brightBlack` … `brightWhite`. `fontFamily` (CSS font list), `fontSize` (px) and `lineHeight` (multiplier) are optional; leave them out to keep the app's values (JetBrains Mono / SF Mono / Menlo, 13, 1.15). The terminal theme is applied to every pane, new and existing, live when the appearance is switched; shells keep running. |

`name` is the label in the menu. The JSON must stay valid JSON: a broken file falls back to a default dark terminal theme, and the error is logged.

## Root classes

- `html.ui-<id>` is on `<html>` while your appearance is active.
- `html.ui-min` is **also** on `<html>` for the five new appearances (never for Classic). It switches on the shared minimal-chrome layer below.
- Classic has `html.ui-classic` and no `ui-min`, and looks exactly as Runcom did before appearances existed.

The app's base tokens are on `:root` in `style.css` (`--bg0 --bg1 --bg2 --line --line2 --fg --dim --edge --strong --neon --cyan --amber --red --purple --mono`, and `--term-bg`, which is set from the terminal background). Most rules in `style.css` use them, so redefining them on `html.ui-<id>` restyles a lot at once. Some places still hard-code `#000`/`#fff`: override those selectors directly.

## Minimal chrome (`html.ui-min`, in `style.css` under `/* minimal chrome */`)

At rest, the toolbar shows only the project chip, the tabs, `+` and the need-you counter. Everything below is hidden by `html.ui-min`, and every one of these stays reachable from the command palette (⌘⇧P), the menus and its shortcut.

| Hidden thing | Selector | Still reachable by |
|---|---|---|
| Overview button | `#btn-overview` | ⌘I, View › Show Overview |
| Open project button | `#btn-open` | ⌘P |
| + pane button | `#btn-new` | ⌘D |
| files button | `#btn-files` | ⌘B |
| palette button | `#btn-palette` | ⌘⇧P |
| pane title-bar buttons (zoom, close) | `.pane-bar button` (`.zoom`, `.close`) | shown on the focused or hovered pane only; ⌘↵, ⌘W |
| status line: mode block "RUNCOM" | `#st-mode` | — |
| status line: tab / project name | `#st-tab` | — |
| status line: focused pane `#id` | `#st-focus` | — |
| status line: shortcut hint | `#st-hint` | — |

The status line keeps `#st-sum` (the tab's states: `● N need you ✗ N error … N working ✓ N done`). `#st-bcast` still appears while broadcasting.

**To show one again**, in your file, repeat the container id and add your class:
- `html.ui-<id>.ui-min #toolbar #btn-files { display: inline-flex; }`
- `html.ui-<id>.ui-min #status #st-tab { display: flex; }`

These beat the hide rules (`html.ui-min #toolbar :is(#btn-…)` and `html.ui-min #status :is(#st-…)`) on specificity. The pane-bar buttons are hidden with `visibility: hidden` on `.pane:not(.focused):not(:hover) .pane-bar button`. Classic does the same, so it is not a `ui-min` rule.

## Selectors you will need

| Surface | Selectors |
|---|---|
| Window background | `html`, `body`, `.grid` (the gaps between panes) |
| Toolbar | `#toolbar` (38 px, `-webkit-app-region: drag`; macOS traffic lights sit in its first 84 px of left padding); `#toolbar button` (all its buttons); `#toolbar kbd` |
| Project chip | `.brand` (holds it); `#pj-chip`, `#pj-chip .pj-dot` (the project colour, `--accent`), `.pj-name`, `.pj-caret`; `#pj-elsewhere` (● N elsewhere); `#toolbar.multi` (2+ projects: an accent line) |
| Project switcher list | `#pj-pop`, `.pj-head`, `.pj-row` (`.sel`, `.current`), `.pj-rname`, `.pj-root`, `.pj-need`, `.pj-err`, `.pj-hint` |
| Tabs | `#tabs`; `.tab`, `.tab.active`; `.tab-num` (⌘1); `.tab-name`; `.tab-count` (number of panes); `.tab.attention` (something to look at); `.tab.attention .tab-name[data-need]::after` (the "● N" need-you pill: the count is in `data-need` on `.tab-name`); `.tab.activity::after` (new output in a background tab); `.tab-x`; `#btn-new-tab` (+); drag: `.tab.merge-target`, `#tab-insert`, `#tab-merge-label` |
| Project strip (2+ projects) | `#pj-strip` (24 px row under the toolbar; set `--strip-bg` to your toolbar colour and `--strip-ink` to the dark text used on the amber fill); `.pj-sc` (a project chip, `.current`), `.sc-name`, `.sc-n` with `.c-need` `.c-fail` `.c-work` `.c-done`; `.sc-urgent` (`.u-need`, `.u-fail`). Stays visible under `ui-min`. |
| Need-you counter | `#pj-attn` (the button "● N need you ⌘J"; `[hidden]` at zero) |
| Broadcast | `#bcast-banner` (shown by `body.broadcasting`); `.pane.broadcast`; `.bcast-badge` |
| Pane | `.pane`; `.pane.focused`; `.pane.zoomed`; `.pane.tinted` (with `--accent`); `.pane.drop` |
| Pane states | `.pane.needs-you` (blocked on you); `.pane:has(.status-chip.failed)` (error); `.pane.driver` (giving orders); `.pane.driven` (just typed into by another pane) |
| Pane bar | `.pane-bar`; `.dot` (colour dot); `.pane-id` (the `#3` id chip; `.pane.focused .pane-id`, `.pane.driver .pane-id`); `.pane-name` (empty when unnamed: `:empty`); `.pane-where` (folder ⎇ branch); `.pane-title` (the program's title); `.pane-bar button.zoom`, `.pane-bar button.close` |
| State badges | `.status-chip` with `.working`, `.needs_input`, `.done`, `.failed` (text: "… working 60% · why", "● needs you · why", "✓ done · why", "✗ error · why") |
| Driver / driven | `.driver-badge` ("◆ driver → #2 #3 · waiting on #2"), `.ctl-badge` ("⌁ driven by #1"), `.mail-badge`, `.was-chip` |
| Terminal area | `.pane-body` (holds xterm; the screen colours come from your JSON, not CSS); `.pane-body .xterm-viewport` |
| Find bar | `.pane.searching .search` (the input in the pane bar) |
| Status line | `#status`; `#st-mode`; `#st-tab`; `#st-sum` with `.s-need`, `.s-err`, `.s-work`, `.s-done`; `#st-focus`; `#st-bcast`; `#st-hint`; `.fr-prog` (guided-demo progress) |
| Overview panel (⌘I) | `#overview` (`body.ov-open` when shown, `body.ov-overlay` when it floats over a narrow window); `.ov-header`, `.ov-title`, `.ov-sum`, `.ov-close`; `.ov-filters button` (`.on`); `.ov-search`; `.ov-body`; `.ov-foot`; groups `.ov-project` (`.ov-pname`, `.ov-need`, `.ov-err`), `.ov-tab` (`.current`); rows `.ov-row` (`.sel`, `.current`), `.ov-top`, `.ov-chip` (`.k-needs`, `.k-error`, `.k-working`, `.k-done`), `.ov-who`, `.ov-age`, `.ov-where`, `.ov-doing`, `.ov-task`, `.ov-drive`, `.ov-pull`; `#btn-overview.on` |
| Zoom side list | `.zoom-side` (the same `.ov-row` rows), `.ov-head-compact`, `.ov-open-link` |
| Command palette (⌘⇧P) | `#palette` (scrim), `#palette .box`, `#palette input`, `#palette .list`, `.ps` (section header), `#palette .row` (`.sel`, `.empty`), `.pl` (label), `.pd` (detail), `.pc` (state chip: `.needs_input`, `.failed`, `.working`, `.done`), `.kcs` / `.kc` (keycaps), `#palette .hint`, `.pcount` |
| Shortcut sheet (⌘/) | `#shortcuts`, `#shortcuts .box`, `.sh-head`, `.sh-title`, `.sh-head input`, `.sh-body`, `.sh-group`, `.ps`, `.sh-row`, `.kc`, `#shortcuts .hint` |
| Open Project launcher (⌘P) | `#launcher`, `#launcher .box`, `#launcher input`, `#launcher .list`, `#launcher .row` (`.sel`, `.sub`, `.empty`), `#launcher .hint` |
| Welcome card and first run | `.fr-overlay`, `.fr-card`, `.fr-card h2`, `.fr-hello`, `.fr-opt` (`.fr-cur`, `:focus-visible`), `.fr-ic`, `.fr-tx b`, `.fr-meta`, `.fr-pill`, `.fr-det`, `.fr-ok` / `.fr-no` / `.fr-warn`, `.fr-foot`, `.fr-pbtn` (primary), `.fr-sbtn` (secondary), `.fr-link`; code folder `.fr-code`, `.fr-it` (`.sel`), `.fr-rad`; demo `.fr-steps`, `.fr-ch` (`.on`), `.fr-warn-box`; end `.fr-learn` |
| Coach marks (demo) | `.fr-coach` (`.below`, `.above`; the arrow is `::before`), `.fr-ct`, `.fr-x`, `.fr-cf`; `.fr-ring` (the ring around the target); `#fr-tip` (tip bar after "Just a terminal") |
| Explorer (⌘B) | `#explorer` (`body.ex-open`), `.ex-panel`, `.ex-head`, `.ex-title`, `.ex-bar`, `.ex-path`, `.ex-crumb`, `.ex-views button` (`.on`), `.ex-tree`, `.ex-row` (`.sel`, `.dir`, `.lead`, `.drop-target`), `.ex-name`, `.ex-ico`, list view `.ex-lhead`, `.c-date` `.c-size` `.c-kind`, icon view `.v-icons .tile`, column view `.ex-col`, `.ex-preview`, `#ex-hint` (`.ok`, `.err`), `#ex-resize` |
| Notices | `#notice` (`.err`), `#notice button` |
| Restore bar | `#restore-bar`, `#restore-bar button` (first = primary) |
| Dev build marking | `body.dev #toolbar`, `body.dev #st-mode`, `.dev-tag` (keep it visible: it stops the dev copy being mistaken for the installed app) |

Native macOS sheets (confirm, consent) and the menu bar can't be styled.

## Rules

- Scope everything under `html.ui-<id>`. Never style `:root`, `html` or a bare selector, because it leaks into the other appearances.
- Don't edit `style.css`, `renderer.js` or another appearance's files. If you need a hook that doesn't exist, ask the foundation (pane 41).
- Text 4.5:1, state boundaries 3:1, and state is never colour alone: the chips already carry a glyph and a word.
- Respect `@media (prefers-reduced-motion: reduce)` for anything you animate.
