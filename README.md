# herdr-mods

Mods for the [herdr](https://herdr.dev) app, and a layout that uses them.

- **github**: a side panel of GitHub pull requests and issues, from your own `gh` login. Tabs for the ones that involve you (**Mine**) and the ones in repos you watch (**Watched**), with search (`repo`, `repo#123` or any text). Clicking a PR opens its details: description, checks, reviews, branch and changes. **➤ Send to agent** types a PR or issue, plus an optional prompt, into any herdr agent. The strip on its edge folds the panel away and back. Adapted from the GitHub tab of [dfunq/herdr-mods](https://github.com/dfunq/herdr-mods), without its Jira and peerlink parts.
- **cswap**: a card showing the Claude account the focused session is using, with its 5-hour and 7-day usage and when each resets. It works for agents on any herdr machine, not just this one: each machine is checked once a minute (its `cswap list`, Claude Code's session records, its processes and herdr's terminals) to see which account each session uses. That's the machine's default login, or the account `cswap run <n>` pinned it to, marked **pinned**. With no Claude session focused, it shows this computer's default account. **Switch** changes the default login on the shown session's machine (`cswap switch <n>`); pinned sessions keep theirs. Click the card for every machine's accounts in full: each limit (5-hour, 7-day and per-model), when it resets, a tick showing where steady use would be by now, whether it will last or when it runs out, how long each sign-in is good for, and the sessions on each account (click one to go to it). ↻ checks again now. On a folded sidebar the card shrinks to the account number and both percentages. Another machine needs `cswap` and `hc` on its PATH (`~/.local/bin`, Homebrew and `~/.cargo/bin` are searched too).
- **nest-side**: herdr's sidebar (a copy of its `sheet-side`) with three additions. **Nesting:** put a space under another space, or an agent under another agent, and fold them away. Right-click a space or an agent and pick **Nest under** (and **Unnest** to undo), or drag: drop a space onto the middle of another space's row to nest it there, or onto the top or bottom edge of a row to place it beside that one (it leaves its parent if that one has none); drop an agent onto another agent to nest it, or onto the **Agents** heading to unnest it. A space or agent with nested ones under it gets a ⌄ to fold them (the count shows while folded). Spaces nest only within one machine; agents can nest across machines. Herdr's own nesting (helpers under their agent, worktrees under their repo) still happens as before. **Tabs:** a space with more than one tab shows a tab count on its row; click it to list its tabs under it, each with its state (or set **Tabs in sidebar** to Always or Off). Click a tab to show it; right-click it to rename or settle it. A tab split into several panes lists each pane under it (its state, what runs there, its folder): click one to focus it, right-click it to zoom, rename or close it. **Representing tab:** right-click a tab and pick **Represent the space** (or use the space menu's **Represent with**) to draw the space's row from that tab instead of the first one: the folder, repo and branch on the row (and, for a space nobody named, its name) come from where that tab is. A pin marks the representing tab in the list.
- **ice**: put a space or an agent on ice and bring it back later. Right-click a space or an agent in the sidebar and pick **Put on ice**: a dialog shows what will be kept, then it records where everything is (space name, color and nesting, each tab, each pane's folder, branch and program), each Claude session's id (and the cswap profile it was pinned to), and each terminal's screen and last 3000 lines of history, then stops its terminals, which closes it. The record is kept **on the machine the space ran on**, in `~/.herdr-ice/<id>/` (record.json and the screens), so any herdr window that reaches that machine lists it. The **On ice** button in the Spaces heading (or "On ice" in the palette) looks on every machine; open a record to see its tabs and last screens, **Thaw** to bring it back on its machine (each tab in its folder; Claude sessions resumed with `claude --resume`, a pinned one with `CLAUDE_CONFIG_DIR` set to its cswap profile; shells reopen as shells), or **Delete**. Claude Code keeps the conversations. Programs other than Claude aren't restarted, a split tab's panes come back side by side, and on this computer a terminal the window hasn't shown since herdr started is kept without its screen.
- **layouts/main-plus.json** ("Herdr + GitHub"): herdr's `main` layout (0.1.20) with the cswap card under the agents list, the GitHub panel on the right, and the sidebar drawn by nest-side.

## Layout options

Settings → Look, under the Herdr + GitHub card, has these options beside herdr's own:

- **Tabs in sidebar:** On click (the tab count on a space's row opens its tab list), Always (every space with several tabs lists them), or Off.
- **Split panes:** list a split tab's panes under it in the tab list.
- **Claude account card:** show the focused session's account, always this computer's, or hide the card.
- **GitHub panel:** show or hide the panel on the right.

Actions on one space, tab, pane or agent (Nest under, Represent with, Zoom, Rename) stay in its right-click menu.

## Install

```sh
./install.sh          # macOS / Linux
.\install.ps1         # Windows
```

This copies `mods/*` into `~/.config/herdr-app/mods/`, replacing older copies, and adds the layout only if you don't have it yet. herdr-app saves your own changes to the layout, so an existing one is never replaced. Then pick **Herdr + GitHub** in Settings → Look, or press `ctrl-shift-l` until it shows.

You need `gh` signed in (`gh auth login`) for the GitHub panel, and `cswap` on your PATH for the card.

## Notes

- **Why a copy of main:** herdr's own layouts are read-only. It restores them on every start, so the panels live in a clone. The clone doesn't get herdr's later changes to `main`. To pick them up, clone `main` again (`herdr-app do layout.clone '{"name":"main","as":"main-plus"}'`) and add the two blocks back: `{"id":"cswap","type":"block","content":{"mod":"cswap"},"size":{"px":132}}` in the sidebar column, above `sidebar-footer`, and `{"id":"github-panel","type":"block","content":{"mod":"github"},"size":{"px":380},"min":48,"max":900,"background":"chrome"}` as the root's last child.
- The GitHub panel's block id must be `github-panel`: the strip folds it with `layout.resize`.
- **nest-side and the layout:** the four sidebar blocks (`sidebar-top`, `spaces`, `agents`, `sidebar-footer`) use `"mod": "nest-side"` instead of `sheet-side`. The installer never replaces a layout you already have, so if yours predates nest-side, change those four `content.mod` values yourself (keep their `part` props). Like the layout, nest-side is a copy and doesn't get herdr's later changes to `sheet-side`.
- Where nest-side keeps things: a nested agent carries a terminal label, `nest.parent=<parent>@<parent's start time>`, so every herdr window sees it and it goes away with the terminal; the start time keeps it from attaching to a new terminal that reuses the old address. Spaces use this app's shared state: `nest.spaces` (child → parent), `nest.represent` (space → tab), `nest.tabs` (tab lists shown) and `nest.folded`. Entries for closed spaces and tabs are dropped. Nesting a space moves it right after its parent in herdr's space order, so `space.next` and space numbers follow the sidebar.
- The representing tab only changes what this sidebar's row shows. It doesn't rename the space: herdr still names an unnamed space after its first terminal everywhere else (the tab bar, the palette, other windows).
- GitHub settings (the ⚙) set the folder your repos are cloned in (shared state `github.root`) and the watched repos (`github.watch`). Repos one folder down (`<root>/<owner>/<repo>`) are found too. With no folder set, the panel tries `~/.dev`, `~/source`, `~/src`, `~/code`, `~/repos` and `C:/source`.
- Check a mod after changing it: `herdr-app check mods/<name>`.
