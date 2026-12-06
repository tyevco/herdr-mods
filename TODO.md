# To do

## Test

- **Fork… on a Mac agent:** worktree made on the Mac, the fork resumes there, nested under the original.
- **Fork… of a pinned session** (started with `cswap run <n>`): the fork runs on the same account (`CLAUDE_CONFIG_DIR` set to its cswap profile, with `--fork-session` and the first message inside the `sh -c` / PowerShell command).
- **Fork… → Same folder:** a new tab beside the agent, nested under it.
- **ice: a Claude helper coming back:** a helper (sub-agent) with a Claude session resumes in its own tab, nested under its agent.
- **ice: an agent with agents nested under it:** freezing the agent takes the nested ones (same machine, any tab or space), and thaw re-nests them.
- **ice: a nested tree on the Mac**, frozen and thawed with the per-machine records (`~/.herdr-ice` on the Mac).

- **Flyout submenus** (nest-side menus): hover a ▸ row, the submenu opens beside it; pick closes both; Esc/← closes just the flyout; positions at other zoom levels.
- **Jira through twg inside herdr on the Mac** (login shell from the app): Mine / Sprint / All, search, send to agent.

## Ideas

- Space nesting and the representing tab are kept in this window's shared state; keep them on the space's machine so every window sees them. Same for agents nested across machines (their label names the parent as this window names that machine).
