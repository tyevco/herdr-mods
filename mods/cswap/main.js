// The Claude account cswap has active, how much of its 5-hour and 7-day limits are used, and a picker to switch.
// Reads `cswap list --json` every minute while the window shows; the ↻ in its header refreshes now.
// The picker is a popup copy of this mod (props.picker) that runs `cswap switch <n>`.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, checking, window, props, openOverlay, closeOverlay, shared, setShared, notify } from "herdr";

const POLL = 60000;
const GREEN = "#4BCE97", YELLOW = "#F5CD47", ORANGE = "#FF8B00", RED = "#F87168";
const shown = () => { try { return window()?.visible !== false; } catch { return true; } };
const level = pct => pct >= 90 ? RED : pct >= 75 ? ORANGE : pct >= 50 ? YELLOW : GREEN;
const pctOf = u => Math.max(0, Math.min(100, Math.round(Number(u?.pct) || 0)));

// Time left until an ISO time, as "4h 24m" or "6d 20h"; falls back to cswap's own text.
function left(iso, fallback) {
  const ms = Date.parse(iso || "") - Date.now();
  if (!Number.isFinite(ms)) return fallback || "";
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

// cswap prints JSON on stdout; anything else (an old cswap, an error) becomes a message.
async function cswap(args, timeout = 20000) {
  const r = await exec("cswap", [...args, "--json"], { timeout });
  let d = null;
  try { d = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !d) throw new Error((d?.error || r.stderr || r.stdout || `cswap exited ${r.code}`).toString().trim().split("\n").pop());
  return d;
}

// The latest account list, shared by the card and its picker (module code is shared by a mod's copies).
// Bumping shared "cswap.rev" re-renders every copy so they all show it.
const store = { data: null };
async function refresh() {
  store.data = await cswap(["list"]);
  setShared("cswap.rev", ((shared("cswap.rev") || 0) + 1) % 1e9);
  return store.data;
}
const activeOf = d => (d?.accounts || []).find(a => a.active) || null;
const nameOf = a => a.alias || a.email || `Account ${a.number}`;

export default class Cswap extends View {
  init(_props, cx) {
    const p = props();
    this.error = null; this.loading = false;
    if (p?.picker) { this.picker = true; this.overlay = p.overlay; return; }
    if (checking()) return;
    this.load(cx);
    cx.timer.every(15000, cx => { if (shown() && Date.now() - (this.at || 0) >= POLL) this.load(cx); });
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true; this.at = Date.now(); cx.notify();
    cx.spawn(async cx => {
      try { await refresh(); this.error = null; }
      catch (e) { this.error = String(e?.message || e); }
      finally { this.loading = false; this.at = Date.now(); cx.notify(); }
    });
  }

  openPicker() {
    const n = (store.data?.accounts || []).length || 1;
    openOverlay({ mod: "cswap", props: { picker: true }, kind: "popup", width: 320, height: Math.min(520, 52 + n * 64) });
  }

  // One limit: label, a thin bar, percent and time to reset.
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

  render(cx) {
    shared("cswap.rev");  // re-render when another copy refreshes the list
    if (this.picker) return this.renderPicker();
    const t = theme(), d = store.data, a = activeOf(d), total = (d?.accounts || []).length;
    const narrow = (this.size?.width ?? 999) < 120;
    const root = v_flex().id("root").size_full().px(narrow ? 0 : 12).py(10).gap(8).bg(t.chrome).text_color(t.foreground)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); });
    // A folded sidebar (a rail): the account number and each limit's percent, stacked; click to switch.
    if (narrow) {
      return root.items_center().gap(6).hover(s => s.bg(t.hover)).on_click(() => this.openPicker())
        .child(this.badge(a || { number: this.loading ? "…" : "?" }, 22))
        .when(!!a, el => el
          .child(div().text_size(10.5).font_semibold().text_color(level(pctOf(a.usage?.fiveHour))).child(`${pctOf(a.usage?.fiveHour)}%`))
          .child(div().text_size(10.5).text_color(level(pctOf(a.usage?.sevenDay))).child(`${pctOf(a.usage?.sevenDay)}%`)))
        .when(!a && !!this.error, el => el.child(div().text_size(12).text_color(t.blocked).child("!")));
    }
    const head = h_flex().gap(6).items_center()
      .child(div().text_size(10.5).font_semibold().text_color(t.dim).child("CLAUDE ACCOUNT"))
      .child(div().flex_1())
      .child(div().id("refresh").w(20).h(18).flex().items_center().justify_center().rounded(4).text_size(13)
        .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.load(cx); })
        .child(this.loading ? "…" : "↻"))
      .when(total > 1, el => el.child(h_flex().id("switch").px(6).h(18).gap(4).items_center().rounded(4).border(1).border_color(t.input)
        .text_size(10.5).text_color(t.muted).hover(s => s.bg(t.raised).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.openPicker(); })
        .child(`Switch · ${total}`).child(div().text_size(9).child("▾"))));
    if (this.error && !d) return root.child(head).child(div().text_size(11.5).text_color(t.blocked).child(this.error));
    if (!d) return root.child(head).child(div().text_size(11.5).text_color(t.dim).child("Loading…"));
    if (!a) return root.child(head).child(div().text_size(11.5).text_color(t.muted).child(total ? "No active account. Pick one with Switch." : "No accounts. Run cswap add."));
    const u = a.usage || {}, ok = (a.usageStatus || "ok") === "ok";
    return root.child(head)
      .child(h_flex().gap(8).items_center()
        .child(this.badge(a))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).font_semibold().truncate().child(nameOf(a)))
          .when(!!a.alias && !!a.email, el => el.child(div().text_size(10.5).text_color(t.dim).truncate().child(a.email))))
        .when(!!a.plan?.label, el => el.child(div().px(5).rounded(4).text_size(10).font_semibold().bg(t.raised).text_color(t.muted).child(a.plan.label)))
        .when(!ok, el => el.child(div().px(5).rounded(4).text_size(10).font_semibold().bg(RED + "26").text_color(RED).child(a.usageStatus))))
      .child(this.meter("m-5h", "5h limit", u.fiveHour))
      .child(this.meter("m-7d", "7d limit", u.sevenDay))
      .when(!!this.error, el => el.child(div().text_size(10.5).text_color(t.blocked).truncate().child(`! ${this.error}`)));
  }

  // ---- the picker (a popup copy with props.picker) ----
  switchTo(acc, cx) {
    if (this.switching || acc.active) return;
    this.switching = acc.number; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        await cswap(["switch", String(acc.number)], 60000);
        await refresh().catch(() => {});
        notify({ title: "Claude account switched", body: `Now using ${nameOf(acc)}`, level: "info", timeout: 4000 });
        closeOverlay(this.overlay);
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.switching = null; cx.notify();
      }
    });
  }

  renderPicker() {
    const t = theme(), list = store.data?.accounts || [];
    const mini = (label, u) => h_flex().gap(3).items_center().text_size(10.5)
      .child(div().text_color(t.dim).child(label))
      .child(div().font_semibold().text_color(u ? level(pctOf(u)) : t.dim).child(u ? `${pctOf(u)}%` : "—"));
    const row = acc => {
      const u = acc.usage || {}, off = acc.disabled === true, busy = this.switching === acc.number;
      return h_flex().id(`acc-${acc.number}`).px(10).py(8).gap(10).items_center().rounded(7)
        .when(acc.active, el => el.bg(t.selected))
        .when(!acc.active && !this.switching, el => el.hover(s => s.bg(t.hover)).on_click((_e, cx) => this.switchTo(acc, cx)))
        .child(this.badge(acc, 22))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).text_size(12.5).font_semibold().truncate().child(nameOf(acc)))
            .when(!!acc.plan?.label, el => el.child(div().px(5).rounded(4).text_size(10).bg(t.raised).text_color(t.muted).child(acc.plan.label))))
          .child(h_flex().gap(10).items_center()
            .child(mini("5h", u.fiveHour)).child(mini("7d", u.sevenDay))
            .when(off, el => el.child(div().text_size(10.5).text_color(t.dim).child("disabled")))
            .when((acc.usageStatus || "ok") !== "ok", el => el.child(div().text_size(10.5).text_color(RED).child(acc.usageStatus)))))
        .child(div().w(54).flex_none().text_size(11).text_color(acc.active ? t.accent : t.dim).text_right()
          .child(busy ? "Switching…" : acc.active ? "✓ active" : ""));
    };
    return v_flex().size_full().bg(t.popover).text_color(t.foreground).p(6).gap(2)
      .child(div().px(10).pt(4).pb(6).text_size(10.5).font_semibold().text_color(t.dim).child("SWITCH CLAUDE ACCOUNT"))
      .child(v_flex().id("acc-list").flex_1().overflow_y_scrollbar().gap(2)
        .children(list.length ? list.map(row) : [div().px(10).py(6).text_size(12).text_color(t.dim).child("No accounts loaded yet.")]))
      .when(!!this.error, el => el.child(div().px(10).py(4).text_size(11).text_color(t.blocked).child(this.error)));
  }
}
