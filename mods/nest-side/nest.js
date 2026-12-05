// Manual nesting on top of what Herdr nests by itself (helpers under their agent,
// worktree spaces under their checkout), plus which tab a space row is drawn from.
//
// Spaces (this app's shared state; space ids are never reused):
//   "nest.spaces"    { childSpaceId: parentSpaceId }   same machine only
//   "nest.represent" { spaceId: tabId }                the tab the space's row is drawn from
//   "nest.tabs"      { spaceId: true }                 its tabs are listed under it
//   "nest.folded"    { spaceId: true }                 its nested spaces are folded away
// Agents (a label on the child terminal, so every Herdr client sees it and it ends
// with the terminal): nest.parent=<parent>@<parent's created_ms>. <parent> is a bare id
// when both are on the same machine (as any client on that machine names it), else
// "=" + the address as this app names it. The created_ms makes a reused address miss.

import { hc, setShared, shared, spaces, layoutOptions } from "herdr";

export const SPACE_PARENTS = "nest.spaces";
export const REPRESENT = "nest.represent";
export const TABS_OPEN = "nest.tabs";
export const FOLDED = "nest.folded";
export const AGENT_LABEL = "nest.parent";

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
  if (who.startsWith("=")) address = who.slice(1);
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
  const who = same ? bareOf(parent.address) : `=${parent.address}`;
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
