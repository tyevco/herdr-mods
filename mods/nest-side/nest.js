// Manual nesting on top of what Herdr nests by itself (helpers under their agent,
// worktree spaces under their checkout), plus which tab a space row is drawn from.
//
// Spaces (this app's shared state; space ids are never reused):
//   "nest.spaces"    { childSpaceId: parentSpaceId }   same machine only
//   "nest.represent" { spaceId: tabId }                the tab the space's row is drawn from
//   "nest.tabs"      { spaceId: true }                 its tabs are listed under it
//   "nest.folded"    { spaceId: true }                 its nested spaces are folded away
// The first two are kept on each space's own machine too, in ~/.herdr-nest.json ({spaces, represent}, that
// machine's own ids), so every herdr window that reaches it sees the same nesting; shared state is this window's
// copy of them all (pullNest reads them in, every change writes its machine's file back). Tab lists and folds stay
// per window: they're how this window looks, not how the spaces are arranged.
// Agents (a label on the child terminal, so every Herdr client sees it and it ends
// with the terminal): nest.parent=<parent>@<parent's created_ms>. <parent> is a bare id
// when both are on the same machine (as any client on that machine names it), else
// "=core:<core id>/<id>": the parent's machine by its herdr-core id, which every window maps to its own name for that
// machine (older labels: "=" + the address as the window that wrote it named it). The created_ms makes a reused
// address miss.

import { hc, exec, window, setShared, shared, spaces, layoutOptions } from "herdr";

export const SPACE_PARENTS = "nest.spaces";
export const REPRESENT = "nest.represent";
export const TABS_OPEN = "nest.tabs";
export const FOLDED = "nest.folded";
export const AGENT_LABEL = "nest.parent";
const SYNCED = [SPACE_PARENTS, REPRESENT];

const map = key => {
  const v = shared(key);
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
};
export const spaceParentMap = () => map(SPACE_PARENTS);
export const representMap = () => map(REPRESENT);
export const tabsOpen = id => Boolean(map(TABS_OPEN)[id]);
export const foldedSpace = id => Boolean(map(FOLDED)[id]);

function put(key, id, value) {
  const next = { ...map(key) };
  if (value === null || value === undefined || value === false) delete next[id];
  else next[id] = value;
  setShared(key, next);
  if (SYNCED.includes(key)) pushNest(keyOf(id)).catch(() => {});
}

// ---- each machine's own copy: ~/.herdr-nest.json ----
const keyOf = id => (String(id).includes("/") ? String(id).slice(0, String(id).lastIndexOf("/")) : "");
const bareId = id => String(id).slice(String(id).lastIndexOf("/") + 1);
const withKey = (key, id) => (key ? `${key}/${id}` : id);
const qsh = s => `'${String(s).replace(/'/g, "'\\''")}'`;
const qps = s => `'${String(s).replace(/'/g, "''")}'`;
const platforms = {};
async function platformOf(key) {
  if (!key) return window()?.platform === "windows" ? "windows" : "unix";
  if (!platforms[key]) {
    const r = await exec("sh", ["-c", "echo unix"], { on: key, timeout: 20000 }).catch(() => null);
    platforms[key] = /unix/.test(r?.stdout || "") ? "unix" : "windows";
  }
  return platforms[key];
}
async function readNestFile(key) {
  const on = key || null;
  const r = (await platformOf(key)) === "windows"
    ? await exec("powershell", ["-NoProfile", "-Command", "$f = Join-Path $HOME '.herdr-nest.json'; if (Test-Path $f) { Get-Content -Raw -Encoding UTF8 $f }"], { on, timeout: 20000 })
    : await exec("sh", ["-c", 'cat "$HOME/.herdr-nest.json" 2>/dev/null; true'], { on, timeout: 20000 });
  if (r.code !== 0) throw new Error((r.stderr || "").trim() || "couldn't read nesting");
  const t = (r.stdout || "").trim();
  if (!t) return null;  // no file yet (an empty one still holds "{...}")
  const d = JSON.parse(t);
  const obj = v => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  return { spaces: obj(d.spaces), represent: obj(d.represent) };
}
async function writeNestFile(key, data) {
  const json = JSON.stringify(data);
  const on = key || null;
  const r = (await platformOf(key)) === "windows"
    ? await exec("powershell", ["-NoProfile", "-Command", `[IO.File]::WriteAllText((Join-Path $HOME '.herdr-nest.json'), ${qps(json)})`], { on, timeout: 20000 })
    : await exec("sh", ["-c", `printf '%s' ${qsh(json)} > "$HOME/.herdr-nest.json"`], { on, timeout: 20000 });
  if (r.code !== 0) throw new Error((r.stderr || "").trim() || "couldn't save nesting");
}
// What this window holds for one machine, in that machine's own ids.
function machinePart(key) {
  const part = { spaces: {}, represent: {} };
  for (const [c, p] of Object.entries(map(SPACE_PARENTS))) if (keyOf(c) === key && keyOf(p) === key) part.spaces[bareId(c)] = bareId(p);
  for (const [s, t] of Object.entries(map(REPRESENT))) if (keyOf(s) === key) part.represent[bareId(s)] = bareId(t);
  return part;
}
// Writes this window's view of one machine's nesting to that machine.
export async function pushNest(key) { await writeNestFile(key, machinePart(key)); }
// Reads one machine's nesting into this window: its entries replace what this window had for that machine.
// A machine without the file yet (nesting from before it was kept there) gets this window's copy written to it;
// a file that's there, even with nothing in it, is what that machine has.
export async function pullNest(key) {
  let file;
  try { file = await readNestFile(key); } catch { return; }
  if (!file) {
    const mine = machinePart(key);
    if (Object.keys(mine.spaces).length || Object.keys(mine.represent).length) await pushNest(key).catch(() => {});
    return;
  }
  const merge = (k, entries) => {
    const next = Object.fromEntries(Object.entries(map(k)).filter(([id]) => keyOf(id) !== key));
    for (const [a, b] of Object.entries(entries)) next[withKey(key, a)] = withKey(key, b);
    if (JSON.stringify(next) !== JSON.stringify(map(k))) setShared(k, next);
  };
  merge(SPACE_PARENTS, file.spaces);
  merge(REPRESENT, file.represent);
}
// After entries were dropped (spaces or tabs that are gone): each affected machine's file follows.
export const pushAll = keys => Promise.all([...new Set(keys)].map(k => pushNest(k).catch(() => {})));
export const keyOfId = keyOf;

// ---- herdr-core ids: how a cross-machine agent label names its parent's machine ----
const cores = { self: null, byId: new Map(), byName: new Map() };
export async function loadCores() {
  try { cores.self = JSON.parse((await hc(["server", "status", "--json"])).stdout)?.core?.id || cores.self; } catch {}
  try {
    for (const m of JSON.parse((await hc(["machine", "ls", "--json"])).stdout)?.machines || []) {
      if (m?.id && m?.name) { cores.byId.set(m.id, m.name); cores.byName.set(m.name, m.id); }
    }
  } catch {}
}
export const toggleTabs = id => put(TABS_OPEN, id, !tabsOpen(id));
// The layout's "Tabs in sidebar" option: "click" (the tab count on a space's row opens its list), "always"
// (every space with several tabs lists them) or "off". "Split panes" lists a split tab's panes under it.
export const tabsMode = () => { const m = layoutOptions().space_tabs; return m === "always" || m === "off" ? m : "click"; };
export const tabsShown = space => { const m = tabsMode(); return m === "always" ? (space.tabs ?? []).length > 1 : m === "click" && tabsOpen(space.id); };
export const splitPanesOn = () => layoutOptions().split_panes !== false;
export const toggleFolded = id => put(FOLDED, id, !foldedSpace(id));
export const setFolded = (id, folded) => put(FOLDED, id, folded);
export const setRepresent = (space, tab) => put(REPRESENT, space, tab);

// Manual parents that still make sense: both spaces here, same machine, no loop.
export function spaceParents(sp = spaces()) {
  const byId = new Map(sp.map(s => [s.id, s]));
  const raw = spaceParentMap();
  const out = new Map();
  for (const [child, parent] of Object.entries(raw)) {
    const c = byId.get(child), p = byId.get(parent);
    if (!c || !p || child === parent || (c.machine ?? null) !== (p.machine ?? null)) continue;
    out.set(child, parent);
  }
  for (const id of [...out.keys()]) {
    const seen = new Set([id]);
    for (let at = out.get(id); at; at = out.get(at)) {
      if (seen.has(at)) { out.delete(id); break; }
      seen.add(at);
    }
  }
  return out;
}

export function spaceDescendants(id, parents = spaceParents()) {
  const out = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [child, parent] of parents) {
      if ((parent === id || out.has(parent)) && !out.has(child)) { out.add(child); grew = true; }
    }
  }
  return out;
}

// Nest `child` under `parent` (null: unnest). Refuses other machines and loops.
export function nestSpace(child, parent) {
  if (!parent) { put(SPACE_PARENTS, child, null); return true; }
  const sp = spaces();
  const c = sp.find(s => s.id === child), p = sp.find(s => s.id === parent);
  if (!c || !p || child === parent || (c.machine ?? null) !== (p.machine ?? null)) return false;
  if (spaceDescendants(child, spaceParents(sp)).has(parent)) return false;
  put(SPACE_PARENTS, child, parent);
  setFolded(parent, false);
  return true;
}

// The tab a space's row is drawn from, when someone chose one and it still exists.
export function representTab(space) {
  const id = representMap()[space.id];
  return id ? (space.tabs ?? []).find(t => t.id === id) ?? null : null;
}

// --- agents ---

const machineOf = address => address.includes("/") ? address.slice(0, address.lastIndexOf("/")) : null;
const bareOf = address => address.slice(address.lastIndexOf("/") + 1);
const createdOf = k => k?.created_ms ?? null;

function parseLabel(child, value) {
  if (typeof value !== "string" || !value) return null;
  const at = value.lastIndexOf("@");
  const who = at > 0 ? value.slice(0, at) : value;
  const created = at > 0 ? Number(value.slice(at + 1)) : null;
  let address;
  if (who.startsWith("=core:")) {
    // =core:<core id>/<id>: this machine's core, or another machine by its core id.
    const m = who.slice(6).match(/^([0-9a-f]+)\/(.+)$/i);
    if (!m) return null;
    if (m[1] === cores.self) address = m[2];
    else { const name = cores.byId.get(m[1]); if (!name) return null; address = `${name}/${m[2]}`; }
  } else if (who.startsWith("=")) address = who.slice(1);
  else {
    const m = machineOf(child);
    address = m ? `${m}/${who}` : who;
  }
  return address ? { address, created: Number.isFinite(created) ? created : null } : null;
}

// Child address -> parent address, for live terminals whose label still points at the
// same live parent (its created_ms matches), without loops. `all`: terminals().
export function agentParents(all, pending = new Map()) {
  const live = new Map(all.filter(k => k.state === "live").map(k => [k.address, k]));
  const out = new Map();
  for (const k of live.values()) {
    const value = pending.has(k.address) ? pending.get(k.address) : k.labels?.[AGENT_LABEL];
    const p = parseLabel(k.address, value);
    if (!p || p.address === k.address) continue;
    const parent = live.get(p.address);
    if (!parent) continue;
    const created = createdOf(parent);
    if (p.created !== null && created !== null && p.created !== created) continue;
    out.set(k.address, p.address);
  }
  for (const id of [...out.keys()]) {
    const seen = new Set([id]);
    for (let at = out.get(id); at; at = out.get(at)) {
      if (seen.has(at)) { out.delete(id); break; }
      seen.add(at);
    }
  }
  return out;
}

export function agentDescendants(address, parents) {
  const out = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [child, parent] of parents) {
      if ((parent === address || out.has(parent)) && !out.has(child)) { out.add(child); grew = true; }
    }
  }
  return out;
}

// The label value that points `child` at `parent` (a terminals() entry), or "" to unnest.
export function labelValue(child, parent) {
  if (!parent) return "";
  const same = machineOf(child) === machineOf(parent.address);
  const m = machineOf(parent.address), core = m ? cores.byName.get(m) : cores.self;
  const who = same ? bareOf(parent.address) : core ? `=core:${core}/${bareOf(parent.address)}` : `=${parent.address}`;
  const created = createdOf(parent);
  return created === null ? who : `${who}@${created}`;
}

// Writes the label. Resolves true when the core took it.
export async function writeAgentParent(child, value) {
  try {
    const r = await hc(["label", child, `${AGENT_LABEL}=${value}`]);
    return r.code === 0;
  } catch { return false; }
}
