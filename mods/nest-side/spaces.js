// Workspace spaces adapted from Herdr's shipped spaces mod. Worktrees sit under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.
// nest-side adds (see nest.js): spaces nested under other spaces (drop onto the middle of
// a row, or the menu's Nest under), foldable; a space's tabs listed under it; and a chosen
// tab the row is drawn from (its folder, repo and branch) instead of the first one.
// Pods: on a machine whose terminals carry herdr-cluster's `herdr-cluster/pod` label (a
// herdr-cluster, like k3s), its spaces are grouped under a foldable header per pod, with
// the node it runs on (`herdr-cluster/node`); a space goes where its first such terminal is.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, machines, panes, terminals, notify, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions, home } from "herdr";
import { FOLDED, REPRESENT, SPACE_PARENTS, TABS_OPEN, pushAll, keyOfId, foldedSpace, nestSpace, representMap, representTab, spaceDescendants, spaceParents, tabsOpen, tabsMode, tabsShown, splitPanesOn, toggleFolded, toggleTabs } from "./nest.js";

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // A space drawn from a chosen tab (nest.represent) is where that tab's first terminal is.
  const chosen = representMap();
  const repTabs = new Map();
  for (const s of sp) if (chosen[s.id] && (s.tabs ?? []).some(t => t.id === chosen[s.id])) repTabs.set(chosen[s.id], s.id);
  for (const pane of ps) {
    const id = repTabs.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
// herdr-cluster's labels on its terminals (herdr-cluster README, "Where a terminal runs").
const POD_LABEL = "herdr-cluster/pod";
const NODE_LABEL = "herdr-cluster/node";
const VARIANT_LABEL = "herdr-cluster/variant";

// Space id -> { pod, node } of its first terminal (in pane order) that has a pod label.
// `ps`: panes(), or null to read them here.
function podsBySpace(sp, ps) {
  const labels = new Map();
  for (const term of terminals()) {
    const pod = term.labels?.[POD_LABEL];
    if (!pod) continue;
    const at = { pod, node: term.labels?.[NODE_LABEL] || null, variant: term.labels?.[VARIANT_LABEL] || null };
    labels.set(term.address, at);
    // Also by its last two parts ("pod/tN"), in case panes name it with or without the machine.
    labels.set(String(term.address).split("/").slice(-2).join("/"), at);
  }
  const out = new Map();
  if (!labels.size) return out;
  const spaceByTab = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  for (const pane of ps ?? panes()) {
    const id = spaceByTab.get(pane.tab);
    if (!id || out.has(id) || !pane.terminal) continue;
    const at = labels.get(pane.terminal) ?? labels.get(pane.terminal.split("/").slice(-2).join("/"));
    if (at) out.set(id, at);
  }
  return out;
}

// A machine added through herdr-bridge (a herdr-cluster): the bridge program and its --addr, else null.
export function bridgeOf(machine) {
  if (!machine?.via || typeof machine.target !== "string") return null;
  const words = machine.target.trim().split(/\s+/);
  const at = words.indexOf("--addr");
  // The bridge program: …/herdr-bridge, or on Windows …\herdr-bridge.exe.
  if (!/(^|[\\/])herdr-bridge(\.exe)?$/i.test(words[0] ?? "") || at < 0 || !words[at + 1]) return null;
  return { bridge: words[0], addr: words[at + 1] };
}

// Starts a new space on herdr-cluster machine `m`: its shell pinned to `pod`
// (herdr-cluster/on), or on your node set on `node` (herdr-cluster/node), on the image
// `variant` (herdr.dev/variant; "default" or none: the default), labelled with a fresh
// space and tab, which the app adopts. The sidebar shows it once it appears (shared
// "nest.selectNew"). Returns null, or why it failed (the cluster refuses a pod, node or
// image that isn't yours).
export async function startOnPod(m, { pod, node, variant } = {}) {
  const id = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  const space = `sp${id()}`, tab = `tb${id()}`;
  const labels = [`herdr.space=${space}`, `herdr.tab=${tab}`];
  if (pod) labels.push(`herdr-cluster/on=${pod}`);
  if (node) labels.push(`herdr-cluster/node=${node}`);
  if (variant && variant !== "default") labels.push(`herdr.dev/variant=${variant}`);
  const r = await hc(["run", "--bg", "--keep", "--no-parent", "--json", "--on", m, ...labels.flatMap(l => ["--label", l])]);
  if (r.code === 0) { setShared("nest.selectNew", space); return null; }
  let why;
  try { why = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
  const message = why || (r.stderr || r.stdout).trim().slice(0, 300) || "hc run failed";
  const where = pod ?? (node ? `node ${node}` : m);
  notify({ title: `Couldn't start a space on ${where}`, body: message, level: "error" });
  return message;
}

// Attaches a running terminal that is in no space (`address`, e.g. k3s/pod/t7) as a new
// space: labels it with a fresh space and tab, which the app adopts. Returns null, or why
// it failed (a session that isn't yours is refused).
export async function attachTerminal(address) {
  const id = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  const space = `sp${id()}`, tab = `tb${id()}`;
  const r = await hc(["label", address, `herdr.space=${space}`, `herdr.tab=${tab}`]);
  if (r.code === 0) { setShared("nest.selectNew", space); return null; }
  const message = (r.stderr || r.stdout).trim().slice(0, 300) || "hc label failed";
  notify({ title: `Couldn't attach ${address}`, body: message, level: "error" });
  return message;
}

// A new space on machine `m`: on a herdr-cluster, the menu of where and which image
// (menus.js podItems); elsewhere, straight away.
export function newSpaceOn(m, machine) {
  if (bridgeOf(machine)) openOverlay({ mod: "nest-side", kind: "popup", width: 260, height: 320, props: { menu: "pods", machine: m } });
  else run("space.new", { machine: m ?? "" });
}

const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
export const markFill = (t, color) => lettersOn() && STRONG[color ?? DEFAULT_COLOR] || colorFill(t, color);
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const letterMark = (name, fill, size, text) => h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold()
  // White on the strong colors; on a custom color, whichever of white or near-black reads better.
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const colorFill = (t, color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
  ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

const leaf = path => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const sameDir = (a, b) => Boolean(a && b) && a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

// What a tab is doing, from its lead pane: the pane's name, else the program's title
// unless that is just a path, else the program.
function paneLabel(pane) {
  if (!pane) return null;
  if (pane.name) return pane.name;
  const title = (pane.title ?? "").replace(/^[^\p{L}\p{N}~/\\]+/u, "").trim();
  const path = /^[~/]|^[A-Za-z]:[\\/]/.test(title);
  return (title && !path ? title : null) || pane.program?.name || null;
}

function tabMark(t, status) {
  const slot = h_flex().w(10).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(10).text_color(t.working).spin(900));
  const dot = div().size(6).rounded_full();
  if (status === "blocked") return slot.child(dot.bg(t.blocked));
  if (status === "done") return slot.child(dot.bg(t.done));
  if (status === "idle") return slot.child(dot.border(1.2).border_color(t.idle ?? t.dim));
  return slot.child(div().size(4).rounded_full().bg(t.dim).opacity(0.6));
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

export class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.podStarting = new Set(); // "machine/pod" while a pod's + is starting a space there
    this.loose = {}; // machine -> running terminals in no space, on a pod: [{ address, pod, label, status }]
    this.looseKey = "";
    try { this.podsFolded = new Set(JSON.parse(localStorage.getItem("pods.folded") ?? "[]")); } catch { this.podsFolded = new Set(); }
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Sessions running on a cluster's pods but in no space: listed under their pod.
    this.pollLoose(cx);
    cx.timer.every(5000, cx => { if (window()?.visible) this.pollLoose(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }

  // Live terminals at "machine/pod/tN" (a herdr-cluster's) with no space (`where`), sub-agents
  // left out (they go with their parent), from the core's list.
  pollLoose(cx) {
    if (this.loosePolling) return;
    this.loosePolling = true;
    cx.spawn(async cx => {
      try {
        const r = await hc(["ls", "--json"]);
        const d = JSON.parse(r.stdout);
        const out = {};
        const all = Array.isArray(d) ? d : d.terminals ?? [];
        // A sub-agent goes with its parent while that runs; one whose parent is gone
        // (a session csess resumed) stands alone.
        const live = new Set(all.filter(t => t.state === "live").map(t => t.address));
        for (const t of all) {
          const parts = String(t.address).split("/");
          if (parts.length !== 3 || t.state !== "live" || t.where || live.has(t.parent)) continue;
          (out[parts[0]] ??= []).push({ address: t.address, pod: parts[1], label: t.name ?? t.agent ?? parts[2], status: t.status ?? null });
        }
        const key = JSON.stringify(out);
        if (key !== this.looseKey) { this.looseKey = key; this.loose = out; cx.notify(); }
      } catch {}
      this.loosePolling = false;
    });
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    openOverlay({ mod: "nest-side", kind: "popup", width: 240, height: 400, props: { menu: "space", space: w.id } });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      return { w, i, g: this.git[key] ?? null };
    });
    // Each space's parent: the one someone nested it under (same machine), else for a
    // worktree its main checkout's. A loop through both kinds drops the manual link.
    const manual = spaceParents(sp);
    const mainOf = new Map();
    for (const r of list) if (r.g && !r.g.linked && !mainOf.has(r.g.repo)) mainOf.set(r.g.repo, r.w.id);
    const parent = new Map();
    const viaTree = new Set();
    for (const r of list) {
      const m = manual.get(r.w.id);
      if (m) { parent.set(r.w.id, m); continue; }
      const main = r.g?.linked ? mainOf.get(r.g.repo) : null;
      if (main && main !== r.w.id) { parent.set(r.w.id, main); viaTree.add(r.w.id); }
    }
    for (const r of list) {
      const seen = new Set([r.w.id]);
      for (let at = parent.get(r.w.id); at; at = parent.get(at)) {
        if (seen.has(at)) { parent.delete(r.w.id); viaTree.delete(r.w.id); break; }
        seen.add(at);
      }
    }
    const kids = new Map();
    for (const r of list) {
      const p = parent.get(r.w.id);
      if (!p) continue;
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(r);
    }
    const out = [];
    const walk = (r, depth) => {
      const mine = kids.get(r.w.id) ?? [];
      out.push({ ...r, cwd: locations[r.i].cwd, depth, tree: viaTree.has(r.w.id), nested: manual.has(r.w.id), parent: parent.get(r.w.id) ?? null, kids: mine.length });
      for (const k of mine) walk(k, depth + 1);
    };
    for (const r of list) if (!parent.has(r.w.id)) walk(r, 0);
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors) {
    const rows = this.ordered(sp, ms);
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const draw = r => {
      const fill = markFill(t, colors[r.w.id]);
      return collapsed ? this.compact(r, t, fill) : this.row(r, t, fill, fromIndex, sp);
    };
    // A machine's rows as drawn: folded nested spaces left out, each open space's tabs
    // under it. `active`: where the active space (or the fold hiding it) lands.
    const ps = collapsed ? null : panes();
    const expand = mine => {
      if (collapsed) return { els: mine.map(draw), active: mine.findIndex(r => r.w.active) };
      const els = [];
      let active = -1, hideBelow = null;
      for (const r of mine) {
        if (hideBelow !== null && r.depth > hideBelow) {
          if (r.w.active && active < 0) active = this.foldAt;
          continue;
        }
        hideBelow = null;
        if (r.kids > 0 && foldedSpace(r.w.id)) { hideBelow = r.depth; this.foldAt = els.length; }
        if (r.w.active) active = els.length;
        els.push(draw(r));
        if (tabsShown(r.w)) els.push(...this.tabRows(r, t, ps));
      }
      return { els, active };
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const pods = collapsed ? null : podsBySpace(sp, ps);
    const selectNew = shared("nest.selectNew");
    if (typeof selectNew === "string" && selectNew) {
      const made = sp.find(s => s.id === selectNew || s.id.endsWith(`/${selectNew}`));
      if (made) { setShared("nest.selectNew", null); if (!made.active) run("space.select", { id: made.id }); }
    }
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      const { els, active } = expand(rows);
      this.activeAt = active;
      return els;
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .when(Boolean(bridgeOf(machine)), el => el.tooltip("New space: any pod, or pick one"))
            .on_click((_e, cx) => { cx.stop_propagation(); newSpaceOn(m, machine); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => newSpaceOn(m, machine))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const hasLoose = !collapsed && (this.loose?.[m]?.length ?? 0) > 0;
      const drawn = folded || (!mine.length && !hasLoose) ? { els: [], active: -1 } : this.byPod(m, mine, expand, pods, t);
      const items = [cell(head), ...guidance, ...(folded ? [] : drawn.els.length ? drawn.els : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = drawn.active;
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // A machine's rows under a header per pod (see podsBySpace), after the spaces on no pod.
  // A nested space stays with its top-level space. Without pods: just `expand`.
  byPod(m, mine, expand, pods, t) {
    const chunks = [];
    for (const r of mine) {
      if (r.depth === 0 || !chunks.length) chunks.push({ at: pods?.get(r.w.id) ?? null, rows: [] });
      chunks[chunks.length - 1].rows.push(r);
    }
    const loose = pods ? this.loose?.[m] ?? [] : []; // none in the rail (pods is null there)
    if (!chunks.some(c => c.at) && !loose.length) return expand(mine);
    const groups = new Map();
    for (const c of chunks) {
      const pod = c.at?.pod ?? "";
      if (!groups.has(pod)) groups.set(pod, { node: null, variant: null, rows: [] });
      const g = groups.get(pod);
      g.rows.push(...c.rows);
      g.node ??= c.at?.node ?? null;
      g.variant ??= c.at?.variant ?? null;
    }
    for (const l of loose) if (!groups.has(l.pod)) groups.set(l.pod, { node: null, variant: null, rows: [] });
    const order = [...groups.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const els = [];
    let active = -1;
    for (const pod of order) {
      const { node, variant, rows } = groups.get(pod);
      if (!pod) {
        const d = expand(rows);
        if (d.active >= 0) active = els.length + d.active;
        els.push(...d.els);
        continue;
      }
      const key = `${m}/${pod}`;
      const folded = this.podsFolded.has(key);
      const looseHere = loose.filter(l => l.pod === pod);
      const spacesIn = rows.filter(r => r.depth === 0).length + looseHere.length;
      const busy = rows.some(r => r.w.status === "blocked") ? t.blocked : rows.some(r => r.w.status === "working") ? t.working ?? t.accent : null;
      els.push(h_flex().id(`pod-${key}`).h(24).flex_none().pl(18).pr(8).gap(6).items_center().rounded(6)
        .text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.muted))
        .tooltip(`pod ${pod}${node ? ` on node ${node}` : ""}${variant ? `, ${variant} image` : ""}`)
        .on_click((_e, cx) => {
          folded ? this.podsFolded.delete(key) : this.podsFolded.add(key);
          this.save("pods.folded", [...this.podsFolded]);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(10).flex_none())
        // Every pod starts "herdr-": shown without it; the node only when the name lacks it (node sets).
        .child(div().min_w(0).truncate().text_color(t.muted).child(pod.replace(/^herdr-/, "")))
        .when(Boolean(node) && !pod.includes(node), el => el.child(div().min_w(0).truncate().child(`\u00b7 ${node}`)))
        .when(Boolean(variant), el => el.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border)
          .text_size(10).when(variant !== "default", el => el.text_color(t.accent).border_color(t.accent)).child(variant)))
        .child(div().flex_1())
        .child(div().id(`pod-add-${key}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(`New space on ${pod}`)
          .on_click((_e, cx) => { cx.stop_propagation(); this.newOnPod(m, pod, cx); })
          .child(this.podStarting.has(key) ? "\u2026" : "+"))
        .when(folded && Boolean(busy), el => el.child(div().size(6).rounded(3).flex_none().bg(busy)))
        .when(folded, el => el.child(div().flex_none().child(String(spacesIn)))));
      if (folded) {
        if (rows.some(r => r.w.active)) active = els.length - 1;
        continue;
      }
      const d = expand(rows);
      if (d.active >= 0) active = els.length + d.active;
      // One step in from the pod's header, each row still its own child (the list scrolls by them).
      els.push(...d.els.map((el, i) => v_flex().id(`pod-row-${key}-${i}`).flex_none().pl(22).child(el)));
      // Running here but in no space: click to attach it as one.
      for (const l of looseHere) {
        els.push(h_flex().id(`pod-loose-${l.address}`).h(26).flex_none().ml(22).px(8).gap(6).items_center().rounded(7)
          .text_size(12).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(`${l.address}: running, in no space. Click to attach it as a space.`)
          .on_click((_e, cx) => { cx.spawn(async () => { await attachTerminal(l.address); }); })
          .child(div().flex_none().child("\u21b3"))
          .child(div().flex_1().min_w(0).truncate().child(l.label))
          .when(l.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.working).spin(900)))
          .when(l.status === "blocked", el => el.child(div().size(6).rounded(3).flex_none().bg(t.blocked)))
          .child(div().flex_none().text_size(11).child("attach")));
      }
    }
    return { els, active };
  }

  // A new space whose shell runs on that pod: started with hc, pinned there
  // (herdr-cluster/on), and labelled with a fresh space and tab, which the app adopts
  // as a new space on the machine. The cluster refuses a pod that isn't yours.
  newOnPod(m, pod, cx) {
    const key = `${m}/${pod}`;
    if (this.podStarting.has(key)) return;
    this.podStarting.add(key);
    cx.notify();
    cx.spawn(async cx => {
      await startOnPod(m, { pod });
      this.podStarting.delete(key);
      cx.notify();
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip(where).child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  // What the row calls the space: its name, unless nobody named it and a tab was chosen
  // to represent it; then, like Herdr's own naming, the repo or folder that tab is in.
  label({ w, g, cwd }) {
    if (w.named || !representTab(w)) return w.name;
    if (g?.name) return g.name;
    if (!cwd) return w.name;
    if (!w.machine && sameDir(cwd, home())) return "~";
    return leaf(cwd) || w.name;
  }

  // Released beside another space (above or below it): it moves there and takes that
  // space's manual parent (none: unnested).
  dropBeside(from, target, zone) {
    const manual = spaceParents();
    const targetParent = manual.get(target.id) ?? null;
    if ((manual.get(from) ?? null) !== targetParent) {
      if (targetParent === from || spaceDescendants(from, manual).has(target.id)) return;
      nestSpace(from, targetParent);
    }
    const order = spaces().map(s => s.id);
    const f = order.indexOf(from), at = order.indexOf(target.id);
    if (f < 0 || at < 0) return;
    const pos = zone === "above" ? (f < at ? at - 1 : at) : (f < at ? at : at + 1);
    if (pos !== f) run("space.move", { id: from, index: pos + 1 });
  }

  control(t, id, tip, child, action) {
    return h_flex().id(id).flex_none().h(18).px(3).gap(2).rounded(4).items_center().text_size(11)
      .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(); cx.notify(); })
      .children(child);
  }

  row(r, t, fill, fromIndex, sp) {
    const { w, i, g, tree, depth = 0, kids = 0 } = r;
    const on = w.active;
    const rep = representTab(w);
    const name = this.label(r);
    const emoji = EMOJI.exec(name)?.[0];
    const letters = lettersOn();
    const zone = this.pressed !== null && this.over?.id === w.id && this.pressed !== w.id ? this.over.zone : null;
    const folded = kids > 0 && foldedSpace(w.id);
    const showTabs = tabsShown(w), tabsByClick = tabsMode() === "click";
    const tabCount = (w.tabs ?? []).length;
    const indent = tree ? 22 + Math.max(0, depth - 1) * 16 : depth * 16;
    const tip = rep ? `Shown from tab ${rep.named ? `“${rep.name}”` : rep.index}` : null;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(tree ? 28 : 30)
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(tip), el => el.tooltip(tip))
      .when(this.pressed === w.id && this.over && this.over.id !== w.id, (el) => el.opacity(0.5))
      .when(zone === "into", el => el.border_1().border_color(t.accent).bg(t.accent + "22"))
      .when(zone === "above" || zone === "below", (el) => el.child(
        div().absolute().left(indent).right(0).h(2).bg(t.accent)
          .when(zone === "below", line => line.bottom(0))
          .when(zone === "above", line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = { id: w.id, zone: null };
      })
      .on_mouse_move((e, cx) => {
        if (this.pressed === null) return;
        const source = sp.find(s => s.id === this.pressed);
        let next = null;
        if (source && (source.machine ?? null) === (w.machine ?? null)) {
          if (w.id === this.pressed) next = { id: w.id, zone: null };
          else {
            // The middle of a row nests into it; its top and bottom edges place beside it.
            const f = (e.local_position?.y ?? 0) / (e.bounds?.height || 30);
            const z = f < 0.3 ? "above" : f > 0.7 ? "below" : "into";
            const loop = z === "into" && spaceDescendants(this.pressed).has(w.id);
            next = { id: w.id, zone: loop ? null : z };
          }
        }
        if (this.over?.id !== next?.id || this.over?.zone !== next?.zone) {
          this.over = next;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over?.id === w.id && from !== w.id && over.zone) {
          if (over.zone === "into") nestSpace(from, w.id);
          else this.dropBeside(from, w, over.zone);
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(indent > 0, el => el.pl(indent))
          .when(Boolean(tree), el => el.child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree && letters, el => el.child(letterMark(name, fill, 18, 10.5)))
          .when(!tree && !letters, el => el.child(h_flex().w(15).flex_none().items_center().justify_center()
            .child(emoji ? div().text_size(13).child(emoji) : div().size(9).rounded(3).bg(fill))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(on ? t.foreground : t.muted).child(emoji && !tree ? name.slice(emoji.length).trimStart() : name))
          .child(g ? this.gitTail(g, tree, name, t) : div().flex_1())
          .when(tabsByClick && (tabCount > 1 || showTabs), el => el.child(this.control(t, `space-tabs-${w.id}`, showTabs ? "Hide tabs" : "Show tabs",
            [svg("mods/workspace-chrome/layers.svg").size(11).flex_none(), div().child(String(tabCount))], () => toggleTabs(w.id))
            .when(showTabs, c => c.text_color(t.muted))))
          .when(kids > 0, el => el.child(this.control(t, `space-fold-${w.id}`, folded ? "Show nested spaces" : "Fold nested spaces",
            [svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none(), ...(folded ? [div().child(String(kids))] : [])],
            () => toggleFolded(w.id)))),
      );
  }

  // A space's tabs, under its row: click to show one, right-click for its menu
  // (represent the space, rename, settle). A tab split into several panes lists them under it.
  tabRows({ w, depth = 0, tree }, t, ps) {
    const rep = representTab(w);
    const tabs = w.tabs ?? [];
    const ids = new Set(tabs.map(tab => tab.id));
    const leads = new Map();
    for (const pane of ps) {
      if (!ids.has(pane.tab)) continue;
      const lead = leads.get(pane.tab);
      if (!lead || (!lead.program?.agent && pane.program?.agent)) leads.set(pane.tab, pane);
    }
    const indent = (tree ? 22 + Math.max(0, depth - 1) * 16 : depth * 16) + 24;
    const byTab = new Map();
    for (const pane of ps) if (ids.has(pane.tab)) (byTab.get(pane.tab) ?? byTab.set(pane.tab, []).get(pane.tab)).push(pane);
    return tabs.flatMap(tab => {
      const split = byTab.get(tab.id) ?? [];
      const paneRows = split.length > 1 && splitPanesOn() ? split.map((pane, i) => this.paneRow(w, tab, pane, i === split.length - 1, indent, t)) : [];
      return [this.tabRow(w, tab, rep, leads, indent, t), ...paneRows];
    });
  }

  tabRow(w, tab, rep, leads, indent, t) {
    const sel = w.active && tab.active;
    const lead = leads.get(tab.id);
    const what = paneLabel(lead);
    const label = tab.named ? tab.name : what;
    const isRep = rep?.id === tab.id;
    return h_flex().id(`space-tab-${tab.id}`).h(24).flex_none().pl(8 + indent).pr(8).gap(7).rounded(6).items_center()
      .text_size(12).cursor_pointer()
      .when(sel, el => el.bg(t.selected))
      .when(!sel, el => el.hover(s => s.bg(t.hover)))
      .tooltip([tab.named ? tab.name : `Tab ${tab.index}`, what, tab.panes > 1 ? `${tab.panes} panes` : null, tab.settled ? "settled" : null,
        isRep ? "represents the space" : null].filter(Boolean).join(" · "))
      .on_click(() => {
        if (!w.active) run("space.select", { id: w.id });
        run("tab.select", { id: tab.id });
      })
      .on_mouse_down("right", () => openOverlay({ mod: "nest-side", kind: "popup", width: 240, height: 200,
        props: { menu: "tab", space: w.id, tab: tab.id } }))
      .child(tabMark(t, tab.status))
      .when(!tab.named || !label, el => el.child(div().flex_none().text_color(t.dim).child(String(tab.index))))
      .when(Boolean(label), el => el.child(div().flex_1().min_w(0).truncate()
        .text_color(sel ? t.foreground : tab.settled ? t.dim : t.muted).child(label)))
      .when(!label, el => el.child(div().flex_1()))
      .when(isRep, el => el.child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.dim)));
  }

  // One pane of a split tab, under the tab's row: its state, what runs there and its folder.
  // Click to focus it; right-click for its menu (focus, zoom, rename, close).
  paneRow(w, tab, pane, last, indent, t) {
    const sel = w.active && tab.active && pane.focused;
    // A shell that sets no title of its own reports its terminal's address as one: no help to anyone.
    const bare = pane.terminal ? pane.terminal.split("/").pop() : null;
    const addressOnly = bare && (pane.title === pane.terminal || pane.title === bare || (pane.title ?? "").endsWith(`/${bare}`));
    const label = paneLabel(addressOnly ? { ...pane, title: "" } : pane) || pane.mod || "pane";
    const folder = pane.cwd ? leaf(pane.cwd) : "";
    return h_flex().id(`space-pane-${pane.pane}`).h(22).flex_none().pl(8 + indent + 6).pr(8).gap(6).rounded(6).items_center()
      .text_size(11.5).cursor_pointer()
      .when(sel, el => el.bg(t.selected))
      .when(!sel, el => el.hover(s => s.bg(t.hover)))
      .tooltip([label, pane.cwd, pane.branch, pane.zoomed ? "zoomed" : null].filter(Boolean).join(" · "))
      .on_click(() => {
        if (!w.active) run("space.select", { id: w.id });
        if (!tab.active) run("tab.select", { id: tab.id });
        run("pane.focus", { pane: pane.pane });
      })
      .on_mouse_down("right", () => openOverlay({ mod: "nest-side", kind: "popup", width: 220, height: 170,
        props: { menu: "pane", space: w.id, tab: tab.id, pane: pane.pane } }))
      .child(div().w(10).flex_none().text_color(t.dim).child(last ? "└" : "├"))
      .child(tabMark(t, pane.status))
      .child(div().flex_1().min_w(0).truncate().text_color(sel ? t.foreground : t.muted).child(label))
      .when(Boolean(folder) && folder !== label, el => el.child(div().flex_none().max_w(96).truncate().text_size(10.5).text_color(t.dim).child(folder)))
      .when(pane.zoomed, el => el.child(div().flex_none().text_size(10).text_color(t.dim).child("zoomed")));
  }

  compact(r, t, fill) {
    const { w } = r;
    const name = this.label(r);
    const status = representTab(w)?.status ?? w.status;
    const emoji = EMOJI.exec(name)?.[0];
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip(name)
      // The same mark as the open list (the color dot a size up), so a folded space is still recognised.
      .child(lettersOn() ? letterMark(name, fill, 18, 10.5)
        : emoji ? div().text_size(14).child(emoji)
        : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, status)).child(glyph(status))));
  }

  // Forget nesting, tab choices and folds of spaces that are gone (and chosen tabs that
  // closed), once every machine's spaces are known.
  prune(sp, ids) {
    const tabs = new Map(sp.map(s => [s.id, new Set((s.tabs ?? []).map(t => t.id))]));
    for (const key of [SPACE_PARENTS, REPRESENT, TABS_OPEN, FOLDED]) {
      const value = shared(key);
      if (!value || typeof value !== "object") continue;
      const next = Object.fromEntries(Object.entries(value).filter(([id, v]) => ids.has(id)
        && (key !== SPACE_PARENTS || ids.has(v)) && (key !== REPRESENT || tabs.get(id)?.has(v))));
      if (Object.keys(next).length !== Object.keys(value).length) {
        setShared(key, next);
        // Nesting and representing tabs are kept on each machine too: the ones that changed follow.
        if (key === SPACE_PARENTS || key === REPRESENT) pushAll(Object.keys(value).filter(id => !(id in next)).map(keyOfId));
      }
    }
  }

  rows(t, collapsed, sp) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name))) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
      this.prune(sp, ids);
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    return this.grouped(t, collapsed, sp, ms, colors);
  }
}
