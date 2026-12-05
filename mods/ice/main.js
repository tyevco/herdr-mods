// Put a space or an agent on ice, and bring it back later.
// props.freeze = { space } | { agent }: the "Put on ice?" dialog. It shows what will be stored and closed, then
// does it. Without props (mod.open, the palette, the sidebar's On ice button): the list of what's on ice, each
// with Thaw, a look at its screens, and Delete. See store.js for what a record keeps.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { theme, props, closeOverlay, checking, notify, settings } from "herdr";
import { capture, freeze, index, load, screen, remove, thaw, scan, scanErrors } from "./store.js";

const ago = iso => {
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.round(m)}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const leaf = p => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p || "";

export default class Ice extends View {
  init(_props, cx) {
    const p = props() || {};
    this.overlay = p.overlay;
    if (p.freeze) {
      this.target = p.freeze;
      if (checking()) return;
      cx.spawn(async cx => {
        try { this.rec = await capture(this.target); } catch (e) { this.error = String(e?.message || e); }
        cx.notify();
      });
    }
    this.open = null; this.details = {}; this.confirmDelete = null;
    // The list looks at every machine's ~/.herdr-ice when it opens; until then it shows the last look.
    if (!this.target && !checking()) cx.spawn(async cx => {
      this.scanning = true; cx.notify();
      try { await scan(); } catch (e) { this.error = String(e?.message || e); }
      this.scanning = false; cx.notify();
    });
  }

  btn(id, label, on, kind = "plain") {
    const t = theme();
    return div().id(id).px(12).py(6).rounded(7).text_size(12.5).font_semibold().flex_none()
      .when(kind === "primary", el => el.bg(t.solid).text_color(t.solid_foreground))
      .when(kind === "danger", el => el.border(1).border_color(t.blocked).text_color(t.blocked))
      .when(kind === "plain", el => el.border(1).border_color(t.input).text_color(t.foreground))
      .hover(s => s.opacity(0.85)).on_click((_e, cx) => on(cx)).child(label);
  }
  header(title, sub) {
    const t = theme();
    return h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(13.5).font_semibold().child(title))
      .when(!!sub, el => el.child(div().text_size(11.5).text_color(t.dim).child(sub)))
      .child(div().flex_1())
      .child(div().id("x").w(28).h(26).flex().items_center().justify_center().rounded(6).text_size(14).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(this.overlay)).child("✕"));
  }
  // One pane of a record: what runs there, its folder, and whether it comes back resumed.
  paneLine(p, i) {
    const t = theme();
    const what = p.claude ? (p.claude.name || "Claude session") : p.mod ? `${p.mod} (mod pane)` : p.agent ? (p.app || p.program || "agent") : (p.program || "shell");
    const back = p.claude ? (p.claude.pinned ? `resumes · account ${p.claude.account}` : "resumes")
      : p.mod ? "not restored" : p.agent ? "no session found: opens a shell" : "opens a shell";
    return h_flex().id(`pl-${i}`).gap(8).items_center().text_size(12)
      .child(div().w(8).h(8).flex_none().rounded(4).bg(p.claude ? t.done : p.agent ? t.blocked : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(what))
      .child(div().flex_none().max_w(160).truncate().text_size(11).text_color(t.dim).child(`${leaf(p.cwd)}${p.branch ? ` · ${p.branch}` : ""}`))
      .child(div().flex_none().w(150).text_right().text_size(11).text_color(p.claude ? t.done : t.dim).child(back));
  }
  tabsBlock(rec) {
    const t = theme();
    return v_flex().gap(10).children(rec.tabs.map((tab, i) => v_flex().gap(5)
      .child(div().text_size(11).font_semibold().text_color(t.dim).child(`TAB ${tab.index ?? i + 1}${tab.name ? ` · ${tab.name}` : ""}`))
      .children(tab.panes.map((p, j) => this.paneLine(p, `${i}-${j}`)))));
  }

  render(cx) {
    return this.target ? this.renderFreeze() : this.renderList();
  }

  // ---- "Put on ice?" ----
  doFreeze(cx) {
    if (this.busy || !this.rec) return;
    this.busy = true; cx.notify();
    cx.spawn(async cx => {
      try {
        await freeze(this.rec, cx);
        notify({ title: `On ice: ${this.rec.kind === "agent" ? "an agent from " : ""}${this.rec.space.name}`, body: "Open On ice to bring it back.", level: "info", timeout: 5000 });
        closeOverlay(this.overlay);
      } catch (e) { this.error = String(e?.message || e); this.busy = false; cx.notify(); }
    });
  }
  renderFreeze() {
    const t = theme(), rec = this.rec;
    const unknown = rec ? rec.tabs.flatMap(tb => tb.panes).filter(p => p.agent && !p.claude).length : 0;
    const body = !rec ? div().text_size(12.5).text_color(this.error ? t.blocked : t.dim).child(this.error || "Looking at what's running…")
      : v_flex().gap(14)
        .child(div().text_size(12.5).text_color(t.muted).child(rec.kind === "space"
          ? `Saves where everything in ${rec.space.name}${rec.machine ? ` (on ${rec.machine})` : ""} is, its screens and history, and each Claude session to resume, on ${rec.machine || "this computer"} (in ~/.herdr-ice). Then the space closes and its agents stop.`
          : `Saves where this agent is, its screen and history, and its Claude session to resume, on ${rec.machine || "this computer"} (in ~/.herdr-ice). Then its pane closes and the agent stops.`))
        .child(this.tabsBlock(rec))
        .when(unknown > 0, el => el.child(div().text_size(11.5).text_color(t.blocked)
          .child(`${unknown} agent${unknown > 1 ? "s" : ""} without a Claude session record: ${unknown > 1 ? "they" : "it"} won't resume, but the screen is kept.`)))
        .when(!!this.error, el => el.child(div().text_size(12).text_color(t.blocked).child(this.error)));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(this.header("Put on ice?", rec ? `${rec.space.name}${rec.machine ? ` · ${rec.machine}` : ""}` : ""))
      .child(v_flex().id("fz-body").flex_1().overflow_y_scrollbar().px(18).py(14).child(body))
      .child(h_flex().px(18).h(56).flex_none().gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1())
        .child(this.btn("fz-cancel", "Cancel", () => closeOverlay(this.overlay)))
        .when(!!rec, el => el.child(this.btn("fz-go", this.busy ? "Putting on ice…" : "❄ Put on ice", cx => this.doFreeze(cx), "primary"))));
  }

  // ---- the list ----
  toggle(e, cx) {
    const id = e.id;
    this.open = this.open === id ? null : id; this.confirmDelete = null; cx.notify();
    if (this.open && !this.details[id]) cx.spawn(async cx => {
      try {
        const rec = await load(e.machine, id), screens = {};
        for (const tab of rec.tabs) for (const p of tab.panes) if (p.screen) screens[p.screen] = (await screen(e.machine, id, p.screen)).split(/\r?\n/).slice(-60).join("\n");
        this.details[id] = { rec, screens };
      } catch (err) { this.details[id] = { error: String(err?.message || err) }; }
      cx.notify();
    });
  }
  doThaw(e, cx) {
    if (this.thawing) return;
    this.thawing = e.id; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try { await thaw(e.machine, e.id); notify({ title: "Back from ice", level: "info", timeout: 4000 }); closeOverlay(this.overlay); }
      catch (e) { this.error = String(e?.message || e); }
      finally { this.thawing = null; cx.notify(); }
    });
  }
  renderList() {
    const t = theme(), list = index();
    const row = e => {
      const open = this.open === e.id, d = this.details[e.id];
      return v_flex().id(`ice-${e.id}`).rounded(10).border(1).border_color(open ? t.accent : t.border).bg(t.surface)
        .child(h_flex().id(`ice-h-${e.id}`).px(14).py(10).gap(10).items_center().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggle(e, cx))
          .child(div().text_size(15).child("❄"))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().gap(6).items_center()
              .child(div().text_size(13).font_semibold().truncate().child(e.name))
              .when(e.kind === "agent", el => el.child(div().px(5).rounded(4).text_size(10).bg(t.raised).text_color(t.muted).child(`agent · ${e.space}`))))
            .child(div().text_size(11).text_color(t.dim).truncate().child([e.machine || "This computer", ago(e.at),
              e.kind === "space" ? `${e.tabs} tab${e.tabs === 1 ? "" : "s"}` : null, `${e.panes} pane${e.panes === 1 ? "" : "s"}`,
              e.sessions?.length ? `${e.sessions.length} Claude session${e.sessions.length === 1 ? "" : "s"}` : null].filter(Boolean).join(" · "))))
          .child(this.btn(`thaw-${e.id}`, this.thawing === e.id ? "Thawing…" : "Thaw", cx => this.doThaw(e, cx), "primary")))
        .when(open, el => el.child(v_flex().px(14).pb(14).pt(4).gap(12).border_t(1).border_color(t.border)
          .child(!d ? div().text_size(12).text_color(t.dim).child("Loading…")
            : d.error ? div().text_size(12).text_color(t.blocked).child(d.error)
            : v_flex().gap(12).child(this.tabsBlock(d.rec))
              .children(Object.entries(d.screens).filter(([, s]) => s.trim()).map(([f, s]) => v_flex().gap(4)
                .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(`LAST SCREEN · ${f.replace(/\.txt$/, "")}`))
                // A plain scroll area with its own scrollbar laid over it, always shown (as herdr's own lists do it).
                .child(div().relative().rounded(6).bg(t.background).border(1).border_color(t.border)
                  // Lines stay as the terminal drew them (no wrapping): long ones scroll sideways.
                  .child(div().id(`scr-${e.id}-${f}`).max_h(220).overflow_scroll().pt(8).pl(8).pr(16).pb(16)
                    .text_size(11).font_family(settings().font_family ?? "JetBrains Mono").whitespace_nowrap().text_color(t.muted).child(s))
                  .child(Scrollbar.new(`scr-${e.id}-${f}`).mode("always").absolute().inset_0())))))
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().text_size(11).text_color(t.dim).child("Thaw reopens each tab in its folder and resumes its Claude sessions."))
            .child(this.confirmDelete === e.id
              ? this.btn(`del2-${e.id}`, "Delete for good", cx => cx.spawn(async cx => { try { await remove(e.machine, e.id); } catch (err) { this.error = String(err?.message || err); } this.open = null; cx.notify(); }), "danger")
              : this.btn(`del-${e.id}`, "Delete", cx => { this.confirmDelete = e.id; cx.notify(); })))));
    };
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(this.header("On ice", `${list.length ? String(list.length) : ""}${this.scanning ? " · looking on every machine…" : ""}`))
      .when(!!this.error, el => el.child(div().px(18).pt(10).text_size(12).text_color(t.blocked).child(this.error)))
      // Machines whose records couldn't be read: what's shown for them is from the last look.
      .children(Object.entries(scanErrors).map(([m, why]) => div().px(18).pt(8).text_size(11.5).text_color(t.blocked)
        .child(`${m || "This computer"}: couldn't read its records (${why}).`)))
      .child(v_flex().id("ice-list").flex_1().overflow_y_scrollbar().p(14).gap(10)
        .children(list.length ? list.map(row) : this.scanning ? [] : [div().text_size(12.5).text_color(t.dim)
          .child("Nothing on ice. Right-click a space or an agent in the sidebar and pick Put on ice.")]));
  }
}
