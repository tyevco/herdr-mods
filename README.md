# herdr-mods

Mods for the [herdr](https://herdr.dev) app, and a layout that uses them.

- **github**: a side panel of GitHub pull requests and issues, from your own `gh` login. Tabs for the ones that involve you (**Mine**) and the ones in repos you watch (**Watched**), with search (`repo`, `repo#123` or any text). Clicking a PR opens its details: description, checks, reviews, branch and changes. **➤ Send to agent** types a PR or issue, plus an optional prompt, into any herdr agent. The strip on its edge folds the panel away and back. Adapted from the GitHub tab of [dfunq/herdr-mods](https://github.com/dfunq/herdr-mods), without its Jira and peerlink parts.
- **cswap**: a card showing the Claude account [cswap](https://github.com/tyevco/cluster-swap-rs) has active, with its 5-hour and 7-day usage and when each resets. **Switch** lists every account with its usage and switches to the one you click (`cswap switch <n>`). Click the card for every account in full: each limit (5-hour, 7-day and per-model), when it resets, a tick showing where steady use would be by now, whether it will last or when it runs out, and how long each sign-in is good for, with a Switch button on each. It refreshes every minute while the window shows, or with its ↻. On a folded sidebar it shrinks to the account number and both percentages.
- **layouts/main-plus.json** ("Herdr + GitHub"): herdr's `main` layout (0.1.20) with the cswap card under the agents list and the GitHub panel on the right.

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
- GitHub settings (the ⚙) set the folder your repos are cloned in (shared state `github.root`) and the watched repos (`github.watch`). Repos one folder down (`<root>/<owner>/<repo>`) are found too. With no folder set, the panel tries `~/.dev`, `~/source`, `~/src`, `~/code`, `~/repos` and `C:/source`.
- Check a mod after changing it: `herdr-app check mods/<name>`.
