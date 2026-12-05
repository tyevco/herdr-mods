// Putting a space or an agent on ice, and bringing it back.
//
// On ice: a record of where everything was (machine, space name, color and nesting; each tab's name; each pane's
// folder, branch and program), the Claude session id in each Claude pane (with the cswap account it was pinned to,
// if any), and each terminal's screen and history as text. Then its panes are closed, which stops the agents.
// Claude Code keeps the conversation itself, so the session id is what brings it back: `claude --resume <id>`.
//
// Records live in <app home>/ice/<id>/: record.json and screen-<n>.txt. Shared "ice.index" lists them for the
// sidebar's On ice button and the list.
import { spaces, panes, agents, hc, shared, setShared, run, exec, appHome } from "herdr";
import * as fs from "fs/promises";
import { claudeSessions } from "./sessions.js";

const HISTORY = 3000;  // lines of scrollback kept per terminal
export const iceDir = () => `${appHome()}/ice`;
export const index = () => { const v = shared("ice.index"); return Array.isArray(v) ? v : []; };
const setIndex = list => setShared("ice.index", list);

const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

// What would go on ice, before anything is closed: the dialog shows it, then freeze() saves and closes it.
export async function capture(target) {
  const sp = spaces();
  const space = target.space ? sp.find(s => s.id === target.space)
    : sp.find(s => s.id === agents().find(a => a.address === target.agent)?.space);
  if (!space) throw new Error("That space is gone.");
  const machine = space.machine ?? null;
  const sessions = await claudeSessions(machine).catch(() => new Map());
  const all = panes(), list = agents();
  const tabIds = target.agent ? [list.find(a => a.address === target.agent)?.tab] : (space.tabs ?? []).map(t => t.id);
  const tabs = [];
  for (const tab of (space.tabs ?? []).filter(t => tabIds.includes(t.id))) {
    const mine = all.filter(p => p.tab === tab.id && (!target.agent || p.terminal === target.agent));
    const ps = [];
    for (const p of mine) {
      const s = p.terminal ? sessions.get(p.terminal) : null;
      ps.push({
        pane: p.pane, terminal: p.terminal, mod: p.mod || null, name: p.name || null, title: p.title || "",
        cwd: p.cwd || s?.cwd || null, branch: p.branch || null, program: p.program?.name || null, programKey: p.program?.key || null,
        agent: Boolean(p.program?.agent || list.some(a => a.address === p.terminal)), app: p.app || null, status: p.status || null,
        claude: s?.sessionId ? { sessionId: s.sessionId, name: s.name, pinned: s.pinned, account: s.pinned ? s.account : null } : null,
      });
    }
    tabs.push({ id: tab.id, name: tab.named ? tab.name : null, index: tab.index, panes: ps });
  }
  const parents = shared("nest.spaces") || {};
  return {
    kind: target.agent ? "agent" : "space", machine,
    space: { id: space.id, name: space.name, named: Boolean(space.named), folder: space.folder || null,
      color: (shared("space.colors") || {})[space.id] || null, parent: parents[space.id] || null },
    tabs,
  };
}

// Saves the record and each terminal's screen, then closes what it covers.
export async function freeze(rec) {
  const id = `${stamp()}-${Math.random().toString(36).slice(2, 6)}`, dir = `${iceDir()}/${id}`;
  await fs.mkdir(dir, { recursive: true });
  let n = 0;
  for (const tab of rec.tabs) for (const p of tab.panes) {
    if (!p.terminal) continue;
    const r = await hc(["read", p.terminal, "--lines", String(HISTORY)]).catch(() => null);
    if (r?.code === 0 && r.stdout) { p.screen = `screen-${++n}.txt`; await fs.writeFile(`${dir}/${p.screen}`, r.stdout); }
  }
  const at = new Date().toISOString();
  await fs.writeFile(`${dir}/record.json`, JSON.stringify({ id, at, ...rec }, null, 2));
  const paneCount = rec.tabs.reduce((n, t) => n + t.panes.length, 0);
  const sessionNames = rec.tabs.flatMap(t => t.panes.filter(p => p.claude).map(p => p.claude.name || "Claude"));
  setIndex([{ id, at, kind: rec.kind, name: rec.kind === "agent" ? (sessionNames[0] || rec.space.name) : rec.space.name,
    space: rec.space.name, machine: rec.machine, tabs: rec.tabs.length, panes: paneCount, sessions: sessionNames }, ...index()]);
  // Close it: the whole space, or the agent's pane. Closing ends their terminals, which stops the agents.
  if (rec.kind === "space") run("space.close", { id: rec.space.id, confirmed: true });
  else for (const t of rec.tabs) for (const p of t.panes) run("pane.close", { pane: p.pane });
  return id;
}

export async function load(id) {
  return JSON.parse(await fs.readFile(`${iceDir()}/${id}/record.json`, "utf8"));
}
export async function screen(id, file) {
  try { return await fs.readFile(`${iceDir()}/${id}/${file}`, "utf8"); } catch { return ""; }
}

export async function remove(id) {
  const dir = `${iceDir()}/${id}`;
  try { for (const f of await fs.readdir(dir)) await fs.unlink(`${dir}/${f}`); await fs.rmdir(dir); } catch {}
  setIndex(index().filter(e => e.id !== id));
}

// What to run in a pane coming back: its Claude session resumed (through cswap run when it was pinned),
// else nothing (a shell in its folder). Other programs aren't restarted: the record names them.
export const argvFor = p => !p.claude?.sessionId ? null
  : p.claude.pinned && p.claude.account != null ? ["cswap", "run", String(p.claude.account), "--", "--resume", p.claude.sessionId]
  : ["claude", "--resume", p.claude.sessionId];

// herdr-app's own command line answers with what a command made ({space, tab, pane, terminal}); run() doesn't.
async function app(command, args) {
  const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== undefined));
  const r = await exec("herdr-app", ["do", command, JSON.stringify(clean)], { timeout: 30000 });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error || (r.stderr || r.stdout || `${command} failed`).trim());
  return out;
}

// Brings a record back: the space (or, for one agent, a tab in its old space when that's still there), each tab,
// each pane in its folder, Claude sessions resumed. Then the record is deleted.
export async function thaw(id) {
  const rec = await load(id);
  const tabs = rec.tabs.filter(t => t.panes.some(p => p.terminal));
  if (!tabs.length) throw new Error("Nothing in this record to bring back.");
  const machine = rec.machine ?? "";
  const existing = rec.kind === "agent" ? spaces().find(s => s.id === rec.space.id) : null;
  let spaceId = existing?.id ?? null;
  for (const [i, tab] of tabs.entries()) {
    const [first, ...rest] = tab.panes.filter(p => p.terminal);
    const common = { folder: first.cwd || undefined, argv: argvFor(first) || undefined, focus: true };
    if (!spaceId) {
      const made = await app("space.new", { ...common, name: rec.space.named ? rec.space.name : undefined, machine, tab: tab.name || undefined });
      spaceId = made.space;
    } else {
      await app("tab.new", { ...common, space: spaceId, name: tab.name || undefined });
    }
    // The tab's other panes, split beside the first (the split directions weren't kept).
    for (const p of rest) await app("terminal.open", { folder: p.cwd || undefined, argv: argvFor(p) || undefined, place: "right" });
    if (i === 0 && rec.kind === "space") {
      if (rec.space.color) setShared("space.colors", { ...(shared("space.colors") || {}), [spaceId]: rec.space.color });
      const parent = rec.space.parent;
      if (parent && spaces().some(s => s.id === parent)) setShared("nest.spaces", { ...(shared("nest.spaces") || {}), [spaceId]: parent });
    }
  }
  await remove(id);
  return spaceId;
}
