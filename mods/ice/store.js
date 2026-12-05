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
import { spaces, panes, agents, terminalRows, shared, setShared, run, exec, appHome, window, machines } from "herdr";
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
async function platformOf(key) {
  if (!key) return window()?.platform === "windows" ? "windows" : "unix";
  if (!platforms[key]) {
    const r = await exec("sh", ["-c", "echo unix"], { on: key, timeout: 20000 }).catch(() => null);
    platforms[key] = /unix/.test(r?.stdout || "") ? "unix" : "windows";
  }
  return platforms[key];
}
async function shellOn(key, sh, ps, timeout = 60000) {
  const r = (await platformOf(key)) === "windows"
    ? await exec("powershell", ["-NoProfile", "-Command", `${PS_UTF8} ${ps}`], { on: key || null, timeout })
    : await exec("sh", ["-c", `${SH_PATH}; ${sh}`], { on: key || null, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop());
  return r.stdout || "";
}
const q = s => `'${String(s).replace(/'/g, "'\\''")}'`;
const qps = s => `'${String(s).replace(/'/g, "''")}'`;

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

const summary = (key, r) => {
  const sessions = (r.tabs || []).flatMap(t => t.panes.filter(p => p.claude).map(p => p.claude.name || "Claude"));
  return { id: r.id, at: r.at, machine: key, kind: r.kind, name: r.kind === "agent" ? (sessions[0] || r.space?.name) : r.space?.name,
    space: r.space?.name, tabs: (r.tabs || []).length, panes: (r.tabs || []).reduce((n, t) => n + t.panes.length, 0), sessions };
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
        pane: p.pane, address: p.terminal, terminal: bare(p.terminal), mod: p.mod || null, name: p.name || null, title: p.title || "",
        cwd: p.cwd || s?.cwd || null, branch: p.branch || null, program: p.program?.name || null, programKey: p.program?.key || null,
        agent: Boolean(p.program?.agent || list.some(a => a.address === p.terminal)), app: p.app || null, status: p.status || null,
        claude: s?.sessionId ? { sessionId: s.sessionId, name: s.name, pinned: s.pinned, account: s.pinned ? s.account : null, configDir: s.configDir || null } : null,
      });
    }
    tabs.push({ id: tab.id, name: tab.named ? tab.name : null, index: tab.index, panes: ps });
  }
  const parents = shared("nest.spaces") || {};
  return {
    kind: target.agent ? "agent" : "space", machine,
    platform: sessions.platform || (!machine && window()?.platform === "windows" ? "windows" : "unix"),
    space: { id: bare(space.id), name: space.name, named: Boolean(space.named), folder: space.folder || null,
      color: (shared("space.colors") || {})[space.id] || null, parent: bare(parents[space.id]) },
    tabs,
  };
}

// Saves the record and each terminal's screen on the space's machine, then closes what it covers.
export async function freeze(rec, cx) {
  const key = rec.machine || "", id = `${stamp()}-${Math.random().toString(36).slice(2, 6)}`;
  let n = 0;
  const screens = [];
  for (const tab of rec.tabs) for (const p of tab.panes) if (p.terminal) { p.screen = `screen-${++n}.txt`; screens.push({ file: p.screen, terminal: p.terminal }); }
  const full = { id, at: new Date().toISOString(), ...rec };
  delete full.machine;  // where it is is where it's kept
  await writeOn(key, id, JSON.stringify(full, null, 2), screens);
  setIndex([summary(key, full), ...index().filter(e => !(e.machine === key && e.id === id))]);
  // Stop it: end each terminal first (that stops its agent, and herdr closes a pane whose program ended, then a tab
  // and a space left empty), so closing what's left has no running agent to ask about. Closing a space straight
  // away asks for confirmation when it has agents on another machine, even with confirmed.
  for (const t of rec.tabs) for (const p of t.panes) {
    if (p.address) run("terminal.kill", { terminal: p.address });
    else if (p.pane) run("pane.close", { pane: p.pane });  // a mod pane: nothing to stop
  }
  if (rec.kind === "space") run("space.close", { id: here(key, rec.space.id), confirmed: true });
  return id;
}

export async function load(key, id) {
  safeId(id);
  const out = await shellOn(key, `cat "$HOME/.herdr-ice/${id}/record.json"`, `Get-Content -Raw -Encoding UTF8 (Join-Path $HOME '.herdr-ice/${id}/record.json')`);
  return JSON.parse(out);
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
export function argvFor(p, platform = "unix") {
  const id = p.claude?.sessionId;
  if (!id || !/^[\w-]+$/.test(id)) return null;
  if (!p.claude.pinned) return ["claude", "--resume", id];
  const n = Number(p.claude.account), dir = p.claude.configDir;
  if (platform === "windows") {
    const find = dir ? qps(dir.replace(/\//g, "\\")) : `(Get-ChildItem (Join-Path $HOME '.claude-swap-backup/sessions') -Directory -Filter '${n}-*')[0].FullName`;
    return ["powershell", "-NoProfile", "-Command", `$env:CLAUDE_CONFIG_DIR = ${find}; claude --resume ${id}`];
  }
  const find = dir ? q(dir) : `"$(ls -d "$HOME"/.claude-swap-backup/sessions/${n}-* | head -n 1)"`;
  return ["sh", "-c", `CLAUDE_CONFIG_DIR=${find} exec claude --resume ${id}`];
}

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
export async function thaw(key, id) {
  const rec = await load(key, id);
  const tabs = rec.tabs.filter(t => t.panes.some(p => p.terminal));
  if (!tabs.length) throw new Error("Nothing in this record to bring back.");
  const machine = key;
  const existing = rec.kind === "agent" ? spaces().find(s => s.id === here(key, rec.space.id)) : null;
  let spaceId = existing?.id ?? null;
  for (const [i, tab] of tabs.entries()) {
    const [first, ...rest] = tab.panes.filter(p => p.terminal);
    const platform = rec.platform || await platformOf(key);
    const common = { folder: first.cwd || undefined, argv: argvFor(first, platform) || undefined, focus: true };
    if (!spaceId) {
      const made = await app("space.new", { ...common, name: rec.space.named ? rec.space.name : undefined, machine, tab: tab.name || undefined });
      spaceId = made.space;
    } else {
      await app("tab.new", { ...common, space: spaceId, name: tab.name || undefined });
    }
    // The tab's other panes, split beside the first (the split directions weren't kept).
    for (const p of rest) await app("terminal.open", { folder: p.cwd || undefined, argv: argvFor(p, platform) || undefined, place: "right" });
    if (i === 0 && rec.kind === "space") {
      if (rec.space.color) setShared("space.colors", { ...(shared("space.colors") || {}), [spaceId]: rec.space.color });
      const parent = here(key, bare(rec.space.parent));
      if (parent && spaces().some(s => s.id === parent)) setShared("nest.spaces", { ...(shared("nest.spaces") || {}), [spaceId]: parent });
    }
  }
  await remove(key, id);
  return spaceId;
}
