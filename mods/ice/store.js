// Putting a space or an agent on ice, and bringing it back.
//
// On ice: a record of where everything was (space name, color and nesting; each tab's name; each pane's folder,
// branch and program), the Claude session id in each Claude pane (with the cswap profile it was pinned to, if any),
// and each terminal's screen and history as text. Then its panes are closed, which stops the agents. Claude Code
// keeps the conversation itself, so the session id is what brings it back: `claude --resume <id>`.
//
// A record lives on the machine the space ran on, in ~/.herdr-ice/<id>/ (record.json and screen-<n>.txt), so any
// herdr window that can reach that machine lists it. The screens are captured there by that machine's own hc.
// Shared "ice.index" caches the last look at every machine, for the sidebar's On ice button and the list.
import { spaces, panes, agents, terminals, terminalRows, hc, shared, setShared, run, exec, appHome, window, machines } from "herdr";
import * as fs from "fs/promises";
import { claudeSessions } from "./sessions.js";

const HISTORY = 3000;  // lines of scrollback kept per terminal
const SH_PATH = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:$PATH"';
const PS_UTF8 = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference = 'SilentlyContinue';";
export const index = () => { const v = shared("ice.index"); return Array.isArray(v) ? v : []; };
const setIndex = list => setShared("ice.index", list);
export const scanErrors = {};  // machine key -> why its records couldn't be read at the last look

const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const safeId = id => { if (!/^[\w-]+$/.test(String(id))) throw new Error(`Bad record id: ${id}`); return id; };
// Machines are keyed "" for this computer, else by herdr's name for them. Ids are kept without the "<machine>/"
// prefix this window adds, and given it back when used here.
const bare = id => (id ? String(id).split("/").pop() : null);
const here = (key, id) => (id ? (key ? `${key}/${id}` : id) : null);
export const machineKeys = () => ["", ...machines().filter(m => m.name && m.layout !== "unavailable").map(m => m.name)];

// A machine's shell: sh on macOS and Linux, PowerShell on Windows (this computer's platform, else asked once).
const platforms = {};
export async function platformOf(key) {
  if (!key) return window()?.platform === "windows" ? "windows" : "unix";
  if (!platforms[key]) {
    const r = await exec("sh", ["-c", "echo unix"], { on: key, timeout: 20000 }).catch(() => null);
    platforms[key] = /unix/.test(r?.stdout || "") ? "unix" : "windows";
  }
  return platforms[key];
}
export async function shellOn(key, sh, ps, timeout = 60000) {
  const r = (await platformOf(key)) === "windows"
    ? await exec("powershell", ["-NoProfile", "-Command", `${PS_UTF8} ${ps}`], { on: key || null, timeout })
    : await exec("sh", ["-c", `${SH_PATH}; ${sh}`], { on: key || null, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop());
  return r.stdout || "";
}
export const q = s => `'${String(s).replace(/'/g, "'\\''")}'`;
export const qps = s => `'${String(s).replace(/'/g, "''")}'`;

// Writes record.json and each terminal's screen into ~/.herdr-ice/<id>/ on that machine.
// Another machine: its own shell writes them, with its own hc reading the screens there (they never cross the network).
// This computer: the screens are read from this window's own terminal views (terminalRows), written into this app's
// folder, then moved over in one step. Not `hc read`: started from inside this app it waits on a terminal this window
// hasn't shown, and a read left waiting holds up later hc calls about that terminal. A terminal with no view here
// (one this window never showed) is kept without its screen.
function viewText(address) {
  const first = terminalRows(address, 0, 1);
  if (!first) return null;
  const lines = [];
  let line = "";
  for (let from = Math.max(0, first.total - HISTORY); from < first.total; from += 128) {
    const part = terminalRows(address, from, Math.min(128, first.total - from));
    if (!part) return null;
    for (const row of part.rows) {
      line += row.cells.map(c => c.text || " ").join("").replace(/\s+$/, "");
      if (!row.wrapped) { lines.push(line); line = ""; }
    }
  }
  if (line) lines.push(line);
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.join("\n");
}
async function writeOn(key, id, json, screens) {
  safeId(id);
  if (!key) {
    const stage = `${appHome()}/ice-staging/${id}`;
    await fs.mkdir(stage, { recursive: true });
    for (const s of screens) {
      const text = viewText(s.terminal);
      if (text) await fs.writeFile(`${stage}/${s.file}`, text);
      else s.missing = true;
    }
    // The record says which screens couldn't be read.
    const rec = JSON.parse(json);
    for (const t of rec.tabs || []) for (const p of t.panes) if (screens.some(s => s.missing && s.file === p.screen)) { p.screenMissing = "not shown in this window, so its screen couldn't be read"; delete p.screen; }
    json = JSON.stringify(rec, null, 2);
    await fs.writeFile(`${stage}/record.json`, json);
    await shellOn("", `mkdir -p "$HOME/.herdr-ice" && mv ${q(stage)} "$HOME/.herdr-ice/${id}"`,
      `New-Item -ItemType Directory -Force (Join-Path $HOME '.herdr-ice') | Out-Null; Move-Item -Force ${qps(stage.replace(/\//g, "\\"))} (Join-Path $HOME '.herdr-ice/${id}'); if (-not (Test-Path (Join-Path $HOME '.herdr-ice/${id}/record.json'))) { exit 1 }`);
    return;
  }
  const sh = [`D="$HOME/.herdr-ice/${id}"`, `mkdir -p "$D"`,
    ...screens.map(s => `hc read ${q(s.terminal)} --lines ${HISTORY} > "$D/${s.file}" 2>/dev/null`),
    `printf '%s' ${q(json)} > "$D/record.json"`].join(" && ");
  const ps = [`$D = Join-Path $HOME '.herdr-ice/${id}'; New-Item -ItemType Directory -Force $D | Out-Null;`,
    ...screens.map(s => `[IO.File]::WriteAllText((Join-Path $D '${s.file}'), ((hc read ${qps(s.terminal)} --lines ${HISTORY}) -join "\`n"));`),
    `[IO.File]::WriteAllText((Join-Path $D 'record.json'), ${qps(json)});`, `if (-not (Test-Path (Join-Path $D 'record.json'))) { exit 1 }`].join(" ");
  await shellOn(key, sh, ps);
}
async function listOn(key) {
  const out = await shellOn(key,
    `for d in "$HOME"/.herdr-ice/*/; do [ -f "$d/record.json" ] && { echo "@@REC"; cat "$d/record.json"; echo; }; done; true`,
    `Get-ChildItem (Join-Path $HOME '.herdr-ice') -Directory | ForEach-Object { $f = Join-Path $_.FullName 'record.json'; if (Test-Path $f) { '@@REC'; Get-Content -Raw -Encoding UTF8 $f } }`);
  return out.split(/^@@REC\s*$/m).map(x => x.trim()).filter(Boolean).flatMap(x => { try { return [JSON.parse(x)]; } catch { return []; } });
}
async function removeOn(key, id) {
  safeId(id);
  await shellOn(key, `rm -rf "$HOME/.herdr-ice/${id}"`, `Remove-Item -Recurse -Force (Join-Path $HOME '.herdr-ice/${id}')`);
}

// Records ice kept in this app's folder before they moved to ~/.herdr-ice: moved over, files and all.
async function migrateLocal() {
  const old = `${appHome()}/ice`;
  let ids = [];
  try { ids = (await fs.readdir(old)).filter(n => /^[\w-]+$/.test(n)); } catch { return; }
  for (const id of ids) {
    let rec = null;
    try { rec = JSON.parse(await fs.readFile(`${old}/${id}/record.json`, "utf8")); } catch {}
    // A record of another machine's space stays put until that machine is reachable; this one's moves now.
    if (!rec || rec.machine) continue;
    await shellOn("", `mkdir -p "$HOME/.herdr-ice" && mv ${q(`${old}/${id}`)} "$HOME/.herdr-ice/${id}"`,
      `New-Item -ItemType Directory -Force (Join-Path $HOME '.herdr-ice') | Out-Null; Move-Item -Force ${qps(`${old}/${id}`.replace(/\//g, "\\"))} (Join-Path $HOME '.herdr-ice/${id}')`).catch(() => {});
  }
}

// A record's spaces, tabs and panes, also for a record from before nesting was kept (one space, its tabs).
export function normalize(r) {
  if (!r) return r;
  if (!Array.isArray(r.spaces)) r.spaces = r.space ? [{ space: { ...r.space, key: r.space.id, parentKey: null }, tabs: r.tabs || [] }] : [];
  for (const s of r.spaces) for (const t of s.tabs) for (const p of t.panes) if (!p.key) p.key = p.terminal || p.pane;
  r.helpers = r.helpers || [];
  return r;
}
const allPanes = r => r.spaces.flatMap(s => s.tabs.flatMap(t => t.panes));
const summary = (key, raw) => {
  const r = normalize(raw), panes = allPanes(r), root = r.spaces[0]?.space;
  const sessions = [...panes, ...r.helpers].filter(p => p.claude).map(p => p.claude.name || "Claude");
  return { id: r.id, at: r.at, machine: key, kind: r.kind, name: r.kind === "agent" ? (panes[0]?.claude?.name || root?.name) : root?.name,
    space: root?.name, spaces: r.spaces.length, tabs: r.spaces.reduce((n, s) => n + s.tabs.length, 0), panes: panes.length,
    helpers: r.helpers.length, sessions };
};
// Looks at every machine's ~/.herdr-ice. A machine that can't be reached keeps its last known records.
export async function scan() {
  await migrateLocal();
  const keys = machineKeys(), found = [];
  await Promise.all(keys.map(async key => {
    try { found.push(...(await listOn(key)).map(r => summary(key, r))); delete scanErrors[key]; }
    catch (e) { scanErrors[key] = String(e?.message || e); found.push(...index().filter(e2 => e2.machine === key)); }
  }));
  found.sort((x, y) => String(y.at).localeCompare(String(x.at)));
  setIndex(found);
  return found;
}

// What would go on ice, before anything is closed: the dialog shows it, then freeze() saves and closes it.
//
// A space takes the spaces nested under it (nesting stays within a machine). An agent takes the agents nested
// under it on its machine, wherever their tabs are. Either way, the helpers (sub-agents with no pane of their own)
// of everything taken come along. Each pane and helper keeps a key (its terminal's id there) and the key it's
// nested under, so thaw can nest the new ones the same way.
const NEST_LABEL = "nest.parent";
const machineOfAddr = a => (String(a).includes("/") ? String(a).slice(0, String(a).lastIndexOf("/")) : "");
// Child address -> parent address, from the sidebar's nest.parent labels (same machine: a bare id; "=" an address).
function agentNesting(all) {
  const live = new Set(all.filter(k => k.state === "live").map(k => k.address)), out = new Map();
  for (const k of all) {
    const v = k.labels?.[NEST_LABEL];
    if (typeof v !== "string" || !v || !live.has(k.address)) continue;
    const at = v.lastIndexOf("@"), who = at > 0 ? v.slice(0, at) : v;
    const m = machineOfAddr(k.address);
    const parent = who.startsWith("=") ? who.slice(1) : (m ? `${m}/${who}` : who);
    if (live.has(parent) && parent !== k.address) out.set(k.address, parent);
  }
  return out;
}
const below = (root, parentOf) => {
  const out = new Set([root]);
  for (let grew = true; grew;) { grew = false; for (const [c, p] of parentOf) if (out.has(p) && !out.has(c)) { out.add(c); grew = true; } }
  return out;
};

export async function capture(target) {
  const sp = spaces(), all = terminals(), list = agents(), ps = panes();
  const rootAgent = target.agent || null;
  const rootSpace = target.space ? sp.find(s => s.id === target.space) : sp.find(s => s.id === list.find(a => a.address === rootAgent)?.space);
  if (!rootSpace) throw new Error("That space is gone.");
  const machine = rootSpace.machine ?? null, key = machine || "";
  const sessions = await claudeSessions(machine).catch(() => new Map());
  const nestedAgents = agentNesting(all);

  // Which terminals go: a space's whole tree of spaces, or an agent and the agents nested under it (same machine).
  let spaceIds, takeTerminal;
  if (!rootAgent) {
    const parents = new Map(Object.entries(shared("nest.spaces") || {}).filter(([c, p]) => {
      const cs = sp.find(s => s.id === c), pp = sp.find(s => s.id === p);
      return cs && pp && (cs.machine ?? null) === (pp.machine ?? null);
    }));
    // The root, then outward: parents always before their children, so thaw can nest each one as it comes back.
    spaceIds = [rootSpace.id];
    for (let i = 0; i < spaceIds.length; i++) for (const [c, p] of parents) if (p === spaceIds[i] && !spaceIds.includes(c)) spaceIds.push(c);
    takeTerminal = () => true;
  } else {
    const sameMachine = new Map([...nestedAgents].filter(([c]) => machineOfAddr(c) === machineOfAddr(rootAgent)));
    const taken = below(rootAgent, sameMachine);
    spaceIds = [...new Set(list.filter(a => taken.has(a.address)).map(a => a.space))];
    spaceIds.sort((x, y) => (x === rootSpace.id ? -1 : y === rootSpace.id ? 1 : 0));
    takeTerminal = addr => taken.has(addr);
  }
  const spaceParents = shared("nest.spaces") || {};
  const out = [], takenAddrs = new Set();
  for (const sid of spaceIds) {
    const space = sp.find(s => s.id === sid);
    if (!space) continue;
    const tabs = [];
    for (const tab of space.tabs ?? []) {
      const mine = ps.filter(p => p.tab === tab.id && (rootAgent ? p.terminal && takeTerminal(p.terminal) : true));
      if (!mine.length) continue;
      tabs.push({ id: tab.id, name: tab.named ? tab.name : null, index: tab.index, panes: mine.map(p => {
        const s = p.terminal ? sessions.get(p.terminal) : null;
        if (p.terminal) takenAddrs.add(p.terminal);
        return {
          key: bare(p.terminal) || p.pane, pane: p.pane, address: p.terminal, terminal: bare(p.terminal), mod: p.mod || null, name: p.name || null,
          title: p.title || "", cwd: p.cwd || s?.cwd || null, branch: p.branch || null, program: p.program?.name || null,
          programKey: p.program?.key || null, agent: Boolean(p.program?.agent || list.some(a => a.address === p.terminal)),
          app: p.app || null, status: p.status || null, nestUnderAddr: p.terminal ? nestedAgents.get(p.terminal) || null : null,
          claude: claudeOf(s),
        };
      }) });
    }
    if (!tabs.length) continue;
    const parent = spaceParents[sid];
    out.push({ space: { key: bare(sid), id: bare(sid), name: space.name, named: Boolean(space.named), folder: space.folder || null,
      color: (shared("space.colors") || {})[sid] || null, parentKey: bare(parent) }, tabs });
  }
  // Helpers: terminals started by a taken one (core's parent), with no pane, and theirs in turn.
  const paneTerms = new Set(ps.map(p => p.terminal).filter(Boolean)), helpers = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const k of all) {
      if (k.state !== "live" || !k.parent || takenAddrs.has(k.address) || paneTerms.has(k.address) || !takenAddrs.has(k.parent)) continue;
      const s = sessions.get(k.address);
      helpers.push({ key: bare(k.address), address: k.address, terminal: bare(k.address), helperOf: bare(k.parent), cwd: k.cwd || s?.cwd || null,
        program: k.program?.name || null, title: k.title || "", agent: true, claude: claudeOf(s) });
      takenAddrs.add(k.address); grew = true;
    }
  }
  // Agent nesting inside the record, by key; nesting under something that isn't going is left out.
  for (const s of out) {
    for (const t of s.tabs) for (const p of t.panes) { p.nestUnder = p.nestUnderAddr && takenAddrs.has(p.nestUnderAddr) ? bare(p.nestUnderAddr) : null; delete p.nestUnderAddr; }
  }
  return { kind: rootAgent ? "agent" : "space", machine, root: bare(rootAgent || rootSpace.id),
    platform: sessions.platform || (!machine && window()?.platform === "windows" ? "windows" : "unix"), spaces: out, helpers };
}
const claudeOf = s => (s?.sessionId ? { sessionId: s.sessionId, name: s.name, pinned: s.pinned, account: s.pinned ? s.account : null, configDir: s.configDir || null } : null);

// Saves the record and each terminal's screen on the space's machine, then stops what it covers.
export async function freeze(rec) {
  const key = rec.machine || "", id = `${stamp()}-${Math.random().toString(36).slice(2, 6)}`;
  let n = 0;
  const screens = [];
  for (const p of [...allPanes(rec), ...rec.helpers]) if (p.terminal) { p.screen = `screen-${++n}.txt`; screens.push({ file: p.screen, terminal: p.terminal }); }
  const full = { id, at: new Date().toISOString(), ...rec };
  delete full.machine;  // where it is is where it's kept
  await writeOn(key, id, JSON.stringify(full, null, 2), screens);
  setIndex([summary(key, full), ...index().filter(e => !(e.machine === key && e.id === id))]);
  // Stop it: end each terminal first (that stops its agent, and herdr closes a pane whose program ended, then a tab
  // and a space left empty), so closing what's left has no running agent to ask about. Closing a space straight
  // away asks for confirmation when it has agents on another machine, even with confirmed.
  for (const p of [...rec.helpers, ...allPanes(rec)]) {
    if (p.address) run("terminal.kill", { terminal: p.address });
    else if (p.pane) run("pane.close", { pane: p.pane });  // a mod pane: nothing to stop
  }
  if (rec.kind === "space") for (const s of [...rec.spaces].reverse()) run("space.close", { id: here(key, s.space.id), confirmed: true });
  return id;
}

export async function load(key, id) {
  safeId(id);
  const out = await shellOn(key, `cat "$HOME/.herdr-ice/${id}/record.json"`, `Get-Content -Raw -Encoding UTF8 (Join-Path $HOME '.herdr-ice/${id}/record.json')`);
  return normalize(JSON.parse(out));
}
export async function screen(key, id, file) {
  safeId(id);
  if (!/^screen-\d+\.txt$/.test(file)) return "";
  return shellOn(key, `cat "$HOME/.herdr-ice/${id}/${file}"`, `Get-Content -Raw -Encoding UTF8 (Join-Path $HOME '.herdr-ice/${id}/${file}')`).catch(() => "");
}
export async function remove(key, id) {
  await removeOn(key, id);
  setIndex(index().filter(e => !(e.machine === key && e.id === id)));
}

// What to run in a pane coming back: its Claude session resumed, else nothing (a shell in its folder). Other
// programs aren't restarted: the record names them.
// A session pinned with `cswap run <n>` resumes in the same cswap profile: claude with CLAUDE_CONFIG_DIR set to it,
// which is what cswap run does underneath (older cswaps can't pass --resume through `cswap run`). A record without
// the profile's folder finds it by its account number. The id and number are checked before they reach a shell.
// `flags`: more fixed flags (like --fork-session); `task`: a first message, handed to claude as its prompt.
export function argvFor(p, platform = "unix", flags = [], task = null) {
  const id = p.claude?.sessionId;
  if (!id || !/^[\w-]+$/.test(id) || flags.some(f => !/^--[\w-]+$/.test(f))) return null;
  if (!p.claude.pinned) return ["claude", "--resume", id, ...flags, ...(task ? [task] : [])];
  const n = Number(p.claude.account), dir = p.claude.configDir, more = flags.map(f => ` ${f}`).join("");
  if (platform === "windows") {
    const find = dir ? qps(dir.replace(/\//g, "\\")) : `(Get-ChildItem (Join-Path $HOME '.claude-swap-backup/sessions') -Directory -Filter '${n}-*')[0].FullName`;
    return ["powershell", "-NoProfile", "-Command", `$env:CLAUDE_CONFIG_DIR = ${find}; claude --resume ${id}${more}${task ? ` ${qps(task)}` : ""}`];
  }
  const find = dir ? q(dir) : `"$(ls -d "$HOME"/.claude-swap-backup/sessions/${n}-* | head -n 1)"`;
  return ["sh", "-c", `CLAUDE_CONFIG_DIR=${find} exec claude --resume ${id}${more}${task ? ` ${q(task)}` : ""}`];
}

// herdr-app's own command line answers with what a command made ({space, tab, pane, terminal}); run() doesn't.
export async function app(command, args) {
  const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== undefined));
  const r = await exec("herdr-app", ["do", command, JSON.stringify(clean)], { timeout: 30000 });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error || (r.stderr || r.stdout || `${command} failed`).trim());
  return out;
}

// Brings a record back on its machine: each space (for an agent's record, its old space when that's still there),
// parents first; each tab and pane in its folder, Claude sessions resumed; each helper as a resumed session in its
// own tab beside its parent; then the nesting: spaces under their parents, agents and helpers under theirs (the
// sidebar's nest.parent label on the new terminal). Then the record is deleted.
export async function thaw(key, id) {
  const rec = await load(key, id);
  if (!allPanes(rec).some(p => p.terminal) && !rec.helpers.length) throw new Error("Nothing in this record to bring back.");
  const platform = rec.platform || await platformOf(key);
  const made = new Map(), spaceOf = new Map(), newSpace = new Map();  // key -> new address; key -> its new space; space key -> new id
  const nestedHere = [];  // [child, parent] space nesting made here, also kept in the machine's ~/.herdr-nest.json
  for (const s of rec.spaces) {
    let sid = rec.kind === "agent" ? spaces().find(x => x.id === here(key, s.space.id))?.id ?? null : null;
    for (const tab of s.tabs) {
      const [first, ...rest] = tab.panes.filter(p => p.terminal);
      if (!first) continue;
      const common = { folder: first.cwd || undefined, argv: argvFor(first, platform) || undefined, focus: true };
      const r = !sid
        ? await app("space.new", { ...common, name: s.space.named || rec.kind === "agent" ? s.space.name : undefined, machine: key, tab: tab.name || undefined })
        : await app("tab.new", { ...common, space: sid, name: tab.name || undefined });
      sid = sid || r.space;
      made.set(first.key, r.terminal); spaceOf.set(first.key, sid);
      // The tab's other panes, split beside the first (the split directions weren't kept).
      for (const p of rest) {
        const o = await app("terminal.open", { folder: p.cwd || undefined, argv: argvFor(p, platform) || undefined, place: "right" });
        if (o?.terminal) { made.set(p.key, o.terminal); spaceOf.set(p.key, sid); }
      }
    }
    if (!sid) continue;
    newSpace.set(s.space.key, sid);
    if (s.space.color) setShared("space.colors", { ...(shared("space.colors") || {}), [sid]: s.space.color });
    // Under its parent: the one thawed with it, else the old one if it's still here.
    const parent = newSpace.get(s.space.parentKey) || (s.space.parentKey && spaces().some(x => x.id === here(key, s.space.parentKey)) ? here(key, s.space.parentKey) : null);
    if (parent && parent !== sid) { setShared("nest.spaces", { ...(shared("nest.spaces") || {}), [sid]: parent }); nestedHere.push([sid, parent]); }
  }
  // Helpers come back as resumed sessions, each in a tab of its parent's space.
  for (const h of rec.helpers) {
    const sid = spaceOf.get(h.helperOf) || [...newSpace.values()][0] || spaces().find(x => x.id === here(key, rec.spaces[0]?.space.id))?.id;
    if (!sid || !h.claude) continue;
    const r = await app("tab.new", { space: sid, folder: h.cwd || undefined, argv: argvFor(h, platform) || undefined, name: "helper", focus: false });
    made.set(h.key, r.terminal); spaceOf.set(h.key, sid);
  }
  // Agents and helpers under their parents, as the sidebar nests them: the label on the child names the parent.
  const nestings = [...allPanes(rec).filter(p => p.nestUnder).map(p => [p.key, p.nestUnder]), ...rec.helpers.map(h => [h.key, h.helperOf])];
  for (const [child, parent] of nestings) {
    const c = made.get(child), p = made.get(parent);
    if (c && p) await hc(["label", c, `${NEST_LABEL}=${machineOfAddr(c) === machineOfAddr(p) ? bare(p) : `=${p}`}`]).catch(() => {});
  }
  if (nestedHere.length) await addNestOn(key, nestedHere).catch(() => {});
  await remove(key, id);
  return newSpace.values().next().value || null;
}

// Adds space nesting to the machine's own copy (~/.herdr-nest.json, its own ids), which the nest-side sidebar keeps
// for every herdr window; this window's shared state alone would be replaced the next time the sidebar reads it in.
async function addNestOn(key, pairs) {
  let file = { spaces: {}, represent: {} };
  try {
    const t = (await shellOn(key, `cat "$HOME/.herdr-nest.json" 2>/dev/null; true`,
      `$f = Join-Path $HOME '.herdr-nest.json'; if (Test-Path $f) { Get-Content -Raw -Encoding UTF8 $f }`)).trim();
    if (t) file = { spaces: {}, represent: {}, ...JSON.parse(t) };
  } catch {}
  for (const [c, p] of pairs) file.spaces[bare(c)] = bare(p);
  const json = JSON.stringify(file);
  await shellOn(key, `printf '%s' ${q(json)} > "$HOME/.herdr-nest.json"`, `[IO.File]::WriteAllText((Join-Path $HOME '.herdr-nest.json'), ${qps(json)})`);
}
