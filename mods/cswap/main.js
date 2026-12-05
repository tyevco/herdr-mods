// Claude accounts through cswap, on this computer and every herdr machine.
// The card follows the focused agent: it shows the account that session is using (its machine's default login,
// or the one `cswap run` pinned it to; see probe.js), with its 5-hour and 7-day usage. With no Claude session
// focused, it shows this computer's active account. Every machine is probed each minute while the window shows;
// the ↻ in its header probes now.
// Switch is a popup copy of this mod (props.picker) that runs `cswap switch <n>` on the shown machine.
// Clicking the card opens the accounts dialog (props.accounts): every machine's accounts, every limit, resets,
// pace, and the sessions on each.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, checking, window, props, openOverlay, closeOverlay, shared, setShared, notify, machines, focused, agents, run, layoutOptions } from "herdr";
import { probe } from "./probe.js";

const POLL = 60000;
const GREEN = "#4BCE97", YELLOW = "#F5CD47", ORANGE = "#FF8B00", RED = "#F87168";
const shown = () => { try { return window()?.visible !== false; } catch { return true; } };
const level = pct => pct >= 90 ? RED : pct >= 75 ? ORANGE : pct >= 50 ? YELLOW : GREEN;
const pctOf = u => Math.max(0, Math.min(100, Math.round(Number(u?.pct) || 0)));
const nameOf = a => a.alias || a.email || `Account ${a.number}`;
const machineLabel = m => m || "This computer";

// Dates by hand: this runtime ignores toLocaleString's options.
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const valid = iso => { const d = new Date(iso || ""); return Number.isNaN(+d) ? null : d; };
const clock = d => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
const dayTime = iso => { const d = valid(iso); return d ? `${DAYS[d.getDay()]} ${clock(d)}` : ""; };
const dayMonth = iso => { const d = valid(iso); return d ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : ""; };

// Time left until an ISO time, as "4h 24m" or "6d 20h"; falls back to cswap's own text.
function left(iso, fallback) {
  const ms = Date.parse(iso || "") - Date.now();
  if (!Number.isFinite(ms)) return fallback || "";
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

// What every copy (card, picker, dialog) shows, kept at module level: module code is shared by a mod's copies.
// Machines are keyed "" for this computer, else by name. Bumping shared "cswap.rev" re-renders every copy.
const store = { machines: {}, errors: {}, busy: {}, at: {} };
const bump = () => setShared("cswap.rev", ((shared("cswap.rev") || 0) + 1) % 1e9);
const machineNames = () => ["", ...machines().filter(m => m.name && m.layout !== "unavailable").map(m => m.name)];

async function probeOne(key) {
  if (store.busy[key]) return;
  store.busy[key] = true; bump();
  try { store.machines[key] = await probe(key || null); delete store.errors[key]; }
  catch (e) { store.errors[key] = String(e?.message || e); }
  finally { store.busy[key] = false; store.at[key] = Date.now(); bump(); }
}
const probeAll = () => Promise.all(machineNames().map(probeOne));

// `cswap switch <n>` on a machine: here directly, elsewhere through a shell that finds cswap.
async function switchOn(key, number) {
  const r = key
    ? await exec("sh", ["-c", `export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:$PATH"; cswap switch ${Number(number)} --json`], { on: key, timeout: 60000 })
    : await exec("cswap", ["switch", String(Number(number)), "--json"], { timeout: 60000 });
  let d = null;
  try { d = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0) throw new Error((d?.error || r.stderr || r.stdout || `cswap exited ${r.code}`).toString().trim().split("\n").pop());
}

// The focused terminal, when it's an agent: its address, its machine's key, and what the probe knows of it.
function focusedSession() {
  if (layoutOptions().account_card === "local") return null;  // the layout's option: always this computer
  const addr = focused()?.terminal;
  if (!addr || !agents().some(a => a.address === addr)) return null;
  const key = addr.includes("/") ? addr.split("/")[0] : "";
  return { addr, key, info: store.machines[key]?.sessions?.get(addr) || null };
}
const accountOn = (key, number) => (store.machines[key]?.list?.accounts || []).find(a => a.number === number) || null;
const activeOn = key => (store.machines[key]?.list?.accounts || []).find(a => a.active) || null;
// A session, for people: its space, then the Claude session's name (else its pane or tab).
const agentLabel = (addr, s) => {
  const a = agents().find(x => x.address === addr);
  const what = s?.name || a?.pane_name || a?.tab_name || (a ? `tab ${a.tab_index}` : addr);
  return a ? `${a.space_name} · ${what}` : what;
};

export default class Cswap extends View {
  init(_props, cx) {
    const p = props();
    this.error = null;
    if (p?.picker) { this.picker = true; this.machine = p.machine || ""; this.overlay = p.overlay; return; }
    if (p?.accounts) { this.details = true; this.overlay = p.overlay; if (!checking()) this.load(cx); return; }
    if (checking()) return;
    this.load(cx);
    cx.timer.every(5000, cx => {
      if (!shown()) return;
      if (machineNames().some(k => Date.now() - (store.at[k] || 0) >= POLL)) { this.load(cx); return; }
      // A newly focused agent the last probe didn't see: probe its machine again (at most every 15 s).
      const f = focusedSession();
      if (f && !f.info && Date.now() - (store.at[f.key] || 0) >= 15000) cx.spawn(async cx => { await probeOne(f.key); cx.notify(); });
    });
  }

  load(cx) { cx.spawn(async cx => { await probeAll(); cx.notify(); }); }
  loading() { return Object.values(store.busy).some(Boolean); }

  openDetails() { openOverlay({ mod: "cswap", props: { accounts: true }, kind: "dialog", width: 620, height: 0.85 }); }
  openPicker(key) {
    const n = (store.machines[key]?.list?.accounts || []).length || 1;
    openOverlay({ mod: "cswap", props: { picker: true, machine: key }, kind: "popup", width: 330, height: Math.min(540, 78 + n * 64) });
  }

  // One limit, small: label, a thin bar, percent and time to reset.
  meter(id, label, u) {
    const t = theme(), pct = pctOf(u), c = level(pct);
    return v_flex().id(id).gap(3)
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(div().text_color(t.muted).child(label))
        .child(div().flex_1())
        .child(div().font_semibold().text_color(u ? c : t.dim).child(u ? `${pct}%` : "—"))
        .child(div().text_color(t.dim).text_size(10.5).child(u ? `resets in ${left(u.resetsAt, u.countdown)}` : "")))
      .child(div().h(4).w_full().rounded(2).bg(t.raised)
        .child(div().h_full().rounded(2).bg(c).w(`${pct}%`)));
  }

  badge(a, size = 20) {
    const t = theme();
    return div().w(size).h(size).flex_none().rounded(size / 2).bg(a?.active ? t.accent : t.raised).flex().items_center().justify_center()
      .text_size(size * 0.52).font_semibold().text_color(a?.active ? t.accent_foreground : t.muted).child(String(a?.number ?? "?"));
  }
  tag(text, color) {
    const t = theme();
    return div().px(5).rounded(4).text_size(10).font_semibold().bg((color || t.muted) + "26").text_color(color || t.muted).child(text);
  }

  render(cx) {
    shared("cswap.rev");  // re-render when any copy's probe lands
    if (this.picker) return this.renderPicker();
    if (this.details) return this.renderDetails();
    return this.renderCard();
  }

  // ---- the card ----
  renderCard() {
    const t = theme(), f = focusedSession();
    // The session's account when a probed Claude session has focus; else this computer's active one.
    const key = f?.info ? f.key : "", acc = f?.info ? accountOn(key, f.info.account) : activeOn("");
    const total = (store.machines[key]?.list?.accounts || []).length, busy = this.loading();
    const narrow = (this.size?.width ?? 999) < 120;
    const root = v_flex().id("root").size_full().px(narrow ? 0 : 12).py(10).gap(8).bg(t.chrome).text_color(t.foreground)
      .hover(s => s.bg(t.hover)).on_click(() => this.openDetails())
      .on_size_change((size, cx) => { this.size = size; cx.notify(); });
    // A folded sidebar (a rail): the account number and each limit's percent, stacked; click for every account.
    if (narrow) {
      return root.items_center().gap(6)
        .child(this.badge(acc || { number: busy ? "…" : "?" }, 22))
        .when(!!acc, el => el
          .child(div().text_size(10.5).font_semibold().text_color(level(pctOf(acc.usage?.fiveHour))).child(`${pctOf(acc.usage?.fiveHour)}%`))
          .child(div().text_size(10.5).text_color(level(pctOf(acc.usage?.sevenDay))).child(`${pctOf(acc.usage?.sevenDay)}%`)))
        .when(!!f?.info?.pinned, el => el.child(div().text_size(10).text_color(t.accent).child("pin")));
    }
    const title = f?.info ? `THIS SESSION${key ? ` · ${key.toUpperCase()}` : ""}` : "CLAUDE ACCOUNT";
    const head = h_flex().gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.dim).child(title))
      .child(div().id("refresh").w(20).h(18).flex_none().flex().items_center().justify_center().rounded(4).text_size(13)
        .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.load(cx); })
        .child(busy ? "…" : "↻"))
      .when(total > 1, el => el.child(h_flex().id("switch").flex_none().px(6).h(18).gap(4).items_center().rounded(4).border(1).border_color(t.input)
        .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.raised).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.openPicker(key); })
        .child(`Switch · ${total}`).child(div().text_size(9).child("▾"))));
    const err = store.errors[key];
    if (!store.machines[key]) return root.child(head).child(div().text_size(11.5).text_color(err ? t.blocked : t.dim).child(err || "Loading…"));
    if (!acc) return root.child(head).child(div().text_size(11.5).text_color(t.muted).child(total ? "No active account. Pick one with Switch." : "No accounts. Run cswap add."));
    const u = acc.usage || {}, ok = (acc.usageStatus || "ok") === "ok", def = activeOn(key);
    return root.child(head)
      .child(h_flex().gap(8).items_center()
        .child(this.badge(acc))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).font_semibold().truncate().child(nameOf(acc)))
          .when(!!f?.info?.pinned, el => el.child(div().text_size(10.5).text_color(t.dim).truncate()
            .child(`pinned by cswap run${def && def.number !== acc.number ? ` · default is #${def.number}` : ""}`))))
        .when(!!acc.plan?.label, el => el.child(this.tag(acc.plan.label)))
        .when(!ok, el => el.child(this.tag(acc.usageStatus, RED))))
      .child(this.meter("m-5h", "5h limit", u.fiveHour))
      .child(this.meter("m-7d", "7d limit", u.sevenDay))
      .when(!!err, el => el.child(div().text_size(10.5).text_color(t.blocked).truncate().child(`! ${err}`)));
  }

  // ---- switching (the picker and the dialog) ----
  switchTo(key, acc, cx) {
    if (this.switching || acc.active) return;
    this.switching = `${key}:${acc.number}`; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        await switchOn(key, acc.number);
        await probeOne(key);
        notify({ title: "Claude account switched", body: `${machineLabel(key)} now uses ${nameOf(acc)}`, level: "info", timeout: 4000 });
        if (this.picker) closeOverlay(this.overlay);
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.switching = null; cx.notify();
      }
    });
  }

  renderPicker() {
    const t = theme(), key = this.machine, list = store.machines[key]?.list?.accounts || [];
    const mini = (label, u) => h_flex().gap(3).items_center().text_size(10.5)
      .child(div().text_color(t.dim).child(label))
      .child(div().font_semibold().text_color(u ? level(pctOf(u)) : t.dim).child(u ? `${pctOf(u)}%` : "—"));
    const row = acc => {
      const u = acc.usage || {}, busy = this.switching === `${key}:${acc.number}`;
      return h_flex().id(`acc-${acc.number}`).px(10).py(8).gap(10).items_center().rounded(7)
        .when(acc.active, el => el.bg(t.selected))
        .when(!acc.active && !this.switching, el => el.hover(s => s.bg(t.hover)).on_click((_e, cx) => this.switchTo(key, acc, cx)))
        .child(this.badge(acc, 22))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).text_size(12.5).font_semibold().truncate().child(nameOf(acc)))
            .when(!!acc.plan?.label, el => el.child(this.tag(acc.plan.label))))
          .child(h_flex().gap(10).items_center()
            .child(mini("5h", u.fiveHour)).child(mini("7d", u.sevenDay))
            .when(acc.disabled === true, el => el.child(div().text_size(10.5).text_color(t.dim).child("disabled")))
            .when((acc.usageStatus || "ok") !== "ok", el => el.child(div().text_size(10.5).text_color(RED).child(acc.usageStatus)))))
        .child(div().w(58).flex_none().text_size(11).text_color(acc.active ? t.accent : t.dim).text_right()
          .child(busy ? "Switching…" : acc.active ? "✓ default" : ""));
    };
    return v_flex().size_full().bg(t.popover).text_color(t.foreground).p(6).gap(2)
      .child(div().px(10).pt(4).pb(6).text_size(10.5).font_semibold().text_color(t.dim).child(`SWITCH · ${machineLabel(key).toUpperCase()}`))
      .child(v_flex().id("acc-list").flex_1().overflow_y_scrollbar().gap(2)
        .children(list.length ? list.map(row) : [div().px(10).py(6).text_size(12).text_color(t.dim).child("No accounts loaded yet.")]))
      .child(div().px(10).pt(4).text_size(10.5).text_color(t.dim).child("Changes the default login. Sessions started with cswap run keep theirs."))
      .when(!!this.error, el => el.child(div().px(10).py(4).text_size(11).text_color(t.blocked).child(this.error)));
  }

  // ---- the accounts dialog (an overlay copy with props.accounts) ----
  // A limit in full: percent, a bar with a tick where steady use would be by now, reset time and pace.
  limit(id, label, u) {
    const t = theme(), pct = pctOf(u), c = level(pct), exp = Number(u?.expectedPct);
    const hasPace = Number.isFinite(exp);
    let pace = null;
    if (pct >= 100) pace = { text: "used up", color: RED };
    else if (u?.willLastToReset === false && u?.projectedExhaustionAt) pace = { text: `runs out ~${dayTime(u.projectedExhaustionAt)}`, color: ORANGE };
    else if (u?.aheadOfPace === true) pace = { text: "ahead of pace", color: YELLOW };
    else if (u?.willLastToReset === true || u?.aheadOfPace === false) pace = { text: "will last", color: GREEN };
    return v_flex().id(id).gap(4)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(12).text_color(t.foreground).child(label))
        .child(div().flex_1())
        .when(!!pace, el => el.child(div().text_size(10.5).text_color(pace.color).child(pace.text)))
        .child(div().w(40).text_right().text_size(12.5).font_semibold().text_color(c).child(`${pct}%`)))
      .child(div().relative().h(6).w_full().rounded(3).bg(t.raised)
        .child(div().h_full().rounded(3).bg(c).w(`${pct}%`))
        .when(hasPace && exp > 0 && exp < 100, el => el.child(div().absolute().top(-2).left(`${exp}%`).w(2).h(10).rounded(1).bg(t.foreground).opacity(0.7))))
      .child(h_flex().gap(8).text_size(10.5).text_color(t.dim)
        .child(div().child(u?.resetsAt ? `resets in ${left(u.resetsAt, u.countdown)}${u.clock ? ` · ${u.clock}` : ""}` : "no reset reported"))
        .child(div().flex_1())
        .when(hasPace, el => el.child(div().child(`steady use would be ${Math.round(exp)}%`))));
  }

  accountCard(key, acc) {
    const t = theme(), u = acc.usage || {}, scoped = Array.isArray(u.scoped) ? u.scoped : [];
    const busy = this.switching === `${key}:${acc.number}`, id = `${key || "here"}-${acc.number}`;
    const expires = acc.loginExpiresAt ? Date.parse(acc.loginExpiresAt) - Date.now() : NaN, age = Number(acc.usageAgeSeconds);
    const sessions = [...(store.machines[key]?.sessions || new Map()).entries()].filter(([, s]) => s.account === acc.number);
    return v_flex().id(`card-${id}`).p(14).gap(12).rounded(10).border(1).border_color(acc.active ? t.accent : t.border)
      .bg(acc.active ? t.selected : t.surface)
      .child(h_flex().gap(10).items_center()
        .child(this.badge(acc, 26))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(13.5).font_semibold().truncate().child(nameOf(acc)))
          .when(!!acc.alias && !!acc.email, el => el.child(div().text_size(11).text_color(t.dim).truncate().child(acc.email))))
        .when(!!acc.plan?.label, el => el.child(this.tag(acc.plan.label, t.accent)))
        .when(acc.plan?.expired === true || (!!acc.plan?.subscriptionStatus && acc.plan.subscriptionStatus !== "active"),
          el => el.child(this.tag(acc.plan.expired ? "plan expired" : acc.plan.subscriptionStatus, RED)))
        .when(acc.disabled === true, el => el.child(this.tag("disabled")))
        .when((acc.usageStatus || "ok") !== "ok", el => el.child(this.tag(acc.usageStatus, RED)))
        .child(acc.active ? div().px(10).text_size(11.5).font_semibold().text_color(t.accent).child("✓ default")
          : this.switching ? div().px(10).text_size(11.5).text_color(t.dim).child(busy ? "Switching…" : "")
          : h_flex().id(`sw-${id}`).px(10).h(26).items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground)
            .text_size(11.5).font_semibold().hover(s => s.opacity(0.85))
            .on_click((_e, cx) => this.switchTo(key, acc, cx)).child("Make default")))
      .when(!u.fiveHour && !u.sevenDay && !scoped.length, el => el.child(div().text_size(11.5).text_color(t.dim).child("No usage reported yet.")))
      .when(!!u.fiveHour, el => el.child(this.limit(`l5-${id}`, "5-hour limit", u.fiveHour)))
      .when(!!u.sevenDay, el => el.child(this.limit(`l7-${id}`, "7-day limit", u.sevenDay)))
      .children(scoped.map((sc, i) => this.limit(`ls-${id}-${i}`, `${sc.name || "Model"} · 7-day`, sc)))
      // The herdr sessions on this account; click one to go to it.
      .when(sessions.length > 0, el => el.child(v_flex().gap(4)
        .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(`SESSIONS · ${sessions.length}`))
        .child(h_flex().flex_wrap().gap(4).children(sessions.map(([addr, s]) =>
          h_flex().id(`ss-${addr}`).px(7).h(22).gap(5).items_center().rounded(5).bg(t.raised).hover(st => st.bg(t.hover))
            .on_click(() => { run("agent.focus", { terminal: addr }); closeOverlay(this.overlay); })
            .child(div().text_size(11).child(agentLabel(addr, s)))
            .when(s.pinned, e => e.child(div().text_size(10).text_color(t.accent).child("pinned"))))))))
      .child(h_flex().gap(12).pt(2).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .when(Number.isFinite(expires), el => el.child(div().text_color(expires < 3 * 86400000 ? ORANGE : t.dim)
          .child(expires <= 0 ? "sign-in expired" : `sign-in good until ${dayMonth(acc.loginExpiresAt)}`)))
        .child(div().flex_1())
        .when(Number.isFinite(age), el => el.child(div().child(`usage read ${age < 90 ? `${Math.round(age)}s` : left(new Date(Date.now() + age * 1000).toISOString())} ago`))));
  }

  renderDetails() {
    const t = theme(), keys = machineNames(), busy = this.loading();
    const section = key => {
      const m = store.machines[key], err = store.errors[key], list = m?.list?.accounts || [];
      return v_flex().gap(10)
        .child(h_flex().gap(8).items_center().pt(4)
          .child(div().text_size(12).font_semibold().child(machineLabel(key)))
          .child(div().text_size(11).text_color(t.dim).child(m ? `${list.length} account${list.length === 1 ? "" : "s"} · ${m.sessions.size} session${m.sessions.size === 1 ? "" : "s"}` : ""))
          .child(div().flex_1())
          .when(!!store.busy[key], el => el.child(div().text_size(11).text_color(t.dim).child("…"))))
        .when(!!err, el => el.child(div().text_size(11.5).text_color(t.blocked).child(err)))
        .when(!m && !err, el => el.child(div().text_size(11.5).text_color(t.dim).child("Loading…")))
        .when(!!m && !list.length, el => el.child(div().text_size(11.5).text_color(t.dim).child("No accounts. Run cswap add there.")))
        .children(list.map(acc => this.accountCard(key, acc)));
    };
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13.5).font_semibold().child("Claude accounts"))
        .child(div().flex_1())
        .child(div().id("d-refresh").w(28).h(26).flex().items_center().justify_center().rounded(6).text_size(15)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.load(cx))
          .child(busy ? "…" : "↻"))
        .child(div().id("d-close").w(28).h(26).flex().items_center().justify_center().rounded(6).text_size(14)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(this.overlay))
          .child("✕")))
      .when(!!this.error, el => el.child(div().px(18).pt(10).text_size(11.5).text_color(t.blocked).child(this.error)))
      .child(v_flex().id("d-list").flex_1().overflow_y_scrollbar().p(14).gap(18).children(keys.map(section)))
      .child(h_flex().px(18).h(34).flex_none().items_center().border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .child("Each machine has its own cswap. “Make default” switches that machine's default login; pinned sessions keep theirs."));
  }
}
