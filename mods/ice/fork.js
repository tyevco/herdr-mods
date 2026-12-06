// Fork an agent: a new Claude session that starts with everything the agent's conversation has so far
// (`claude --resume <id> --fork-session`), so it can go off and work on something without touching the original
// thread. In a new git worktree (its own branch and folder, as its own space) or beside the original in its folder.
// The fork is nested under the original in the sidebar, as the nest-side sidebar does it (a nest.parent label).
import { agents, panes, spaces, hc, settings } from "herdr";
import { claudeSessions } from "./sessions.js";
import { app, argvFor, platformOf, shellOn, q, qps } from "./store.js";

const bare = a => String(a).split("/").pop();
const machineOf = a => (String(a).includes("/") ? String(a).slice(0, String(a).lastIndexOf("/")) : "");
const leaf = p => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();

// What the dialog needs before forking: the agent's Claude session, its folder, and its git checkout (if any).
export async function forkInfo(address) {
  const a = agents().find(x => x.address === address);
  if (!a) throw new Error("That agent is gone.");
  const space = spaces().find(s => s.id === a.space), key = space?.machine || "";
  const pane = panes().find(p => p.terminal === address);
  const sessions = await claudeSessions(key || null);
  const s = sessions.get(address);
  if (!s?.sessionId) throw new Error("No Claude Code session found in that agent, so there's no conversation to fork.");
  const cwd = pane?.cwd || s.cwd;
  const platform = sessions.platform || await platformOf(key);
  let top = null;
  try {
    top = (await shellOn(key, `git -C ${q(cwd)} rev-parse --show-toplevel`, `git -C ${qps(cwd)} rev-parse --show-toplevel`)).trim().split(/\r?\n/).pop() || null;
  } catch {}
  return { address, key, space: a.space, spaceName: a.space_name, name: s.name || a.title, session: s, cwd, platform, top,
    branch: pane?.branch || null };
}

// A branch name for the fork: fork/<session name>-<month><day>-<hour><minute>.
export function defaultBranch(info) {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  const base = String(info.name || "session").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "session";
  return `fork/${base}-${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

// Makes the worktree on the agent's machine: <worktrees.directory>/<repo>/<branch with / as ->, from HEAD.
async function makeWorktree(info, branch) {
  if (!/^[\w][\w./-]*$/.test(branch) || branch.includes("..")) throw new Error(`Not a usable branch name: ${branch}`);
  const dirSetting = String(settings()?.worktrees?.directory || "~/.herdr/worktrees");
  const rel = `${leaf(info.top)}/${branch.replace(/\//g, "-")}`;
  const sh = `D=${q(dirSetting)}; case "$D" in "~"*) D="$HOME\${D#\\~}";; esac; D="$D/${rel}"; `
    + `mkdir -p "$(dirname "$D")" && git -C ${q(info.top)} worktree add -b ${q(branch)} "$D" >/dev/null 2>&1 && echo "$D"`;
  const ps = `$D = ${qps(dirSetting)}; if ($D.StartsWith('~')) { $D = $HOME + $D.Substring(1) }; $D = Join-Path $D ${qps(rel)}; `
    + `New-Item -ItemType Directory -Force (Split-Path $D) | Out-Null; git -C ${qps(info.top)} worktree add -b ${qps(branch)} $D 2>&1 | Out-Null; `
    + `if (Test-Path $D) { $D } else { exit 1 }`;
  const out = await shellOn(info.key, sh, ps).catch(e => { throw new Error(`Couldn't make the worktree: ${e.message}`); });
  const dir = out.trim().split(/\r?\n/).pop();
  if (!dir) throw new Error("Couldn't make the worktree.");
  return dir;
}

// Starts the fork. where: "worktree" or "tab". task: its first message (optional). nest: under the original.
export async function fork(info, { where, branch, task, nest }) {
  const argv = argvFor({ claude: info.session }, info.platform, ["--fork-session"], task || null);
  if (!argv) throw new Error("That session can't be resumed.");
  let made, folder = info.cwd;
  if (where === "worktree") {
    if (!info.top) throw new Error("The agent's folder isn't in a git repo, so there's no worktree to make.");
    folder = await makeWorktree(info, branch);
    // herdr nests a worktree's space under its repo's space by itself.
    made = await app("space.new", { folder, argv, machine: info.key, focus: true });
  } else {
    made = await app("tab.new", { space: info.space, folder, argv, name: "fork", focus: true });
  }
  if (nest && made?.terminal) {
    const same = machineOf(made.terminal) === machineOf(info.address);
    await hc(["label", made.terminal, `nest.parent=${same ? bare(info.address) : `=${info.address}`}`]).catch(() => {});
  }
  return { ...made, folder };
}
