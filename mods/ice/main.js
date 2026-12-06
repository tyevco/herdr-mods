// Put a space or an agent on ice, and bring it back later.
// props.freeze = { space } | { agent }: the "Put on ice?" dialog. It shows what will be stored and closed, then
// does it. Without props (mod.open, the palette, the sidebar's On ice button): the list of what's on ice, each
// with Thaw, a look at its screens, and Delete. See store.js for what a record keeps.
// props.fork = { agent }: the "Fork" dialog (see fork.js): a new session from the agent's conversation so far, in a
// new worktree or beside it, nested under it.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { theme, props, closeOverlay, checking, notify, settings } from "herdr";
import { capture, freeze, index, load, screen, remove, thaw, scan, scanErrors, normalize } from "./store.js";
import { forkInfo, defaultBranch, fork } from "./fork.js";

const ago = iso => {
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.round(m)}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const leaf = p => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p || "";

export default class Ice extends View {
  init(_props, cx) {
    const p = props() || {};
    this.overlay = p.overlay;
    if (p.fork) { this.forkInit(p.fork, cx); return; }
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
  // One pane of a record: what runs there, its folder, and whether it comes back resumed. Nested ones are indented.
  paneLine(p, i, depth = 0, helper = false) {
    const t = theme();
    const what = p.claude ? (p.claude.name || "Claude session") : p.mod ? `${p.mod} (mod pane)` : p.agent ? (p.app || p.program || "agent") : (p.program || "shell");
    const back = helper ? (p.claude ? "resumes as a tab, nested" : "no session found: not restored")
      : p.claude ? (p.claude.pinned ? `resumes · account ${p.claude.account}` : "resumes")
      : p.mod ? "not restored" : p.agent ? "no session found: opens a shell" : "opens a shell";
    return h_flex().id(`pl-${i}`).gap(8).items_center().text_size(12).pl(depth * 16)
      .when(depth > 0, el => el.child(div().flex_none().text_color(t.dim).child(helper ? "↳ helper" : "↳")))
      .child(div().w(8).h(8).flex_none().rounded(4).bg(p.claude ? t.done : p.agent ? t.blocked : t.dim))
      .child(div().flex_1().min_w(0).truncate().child(what))
      .child(div().flex_none().max_w(160).truncate().text_size(11).text_color(t.dim).child(`${leaf(p.cwd)}${p.branch ? ` · ${p.branch}` : ""}`))
      .child(div().flex_none().w(150).text_right().text_size(11).text_color(p.claude ? t.done : t.dim).child(back));
  }
  // A record's spaces (nested ones indented under their parent), their tabs and panes, and the helpers.
  tabsBlock(raw) {
    const t = theme(), rec = normalize(raw), many = rec.spaces.length > 1;
    const depthOf = s => { let d = 0; for (let p = s.space.parentKey; p && d < 10; d++) p = rec.spaces.find(o => o.space.key === p)?.space.parentKey; return d; };
    const nestDepth = p => { let d = 0; const all = rec.spaces.flatMap(s => s.tabs.flatMap(tb => tb.panes)); for (let u = p.nestUnder; u && d < 10; d++) u = all.find(o => o.key === u)?.nestUnder; return d; };
    return v_flex().gap(14).children(rec.spaces.map((s, si) => v_flex().gap(8).pl(many ? depthOf(s) * 16 : 0)
      .when(many, el => el.child(div().text_size(12).font_semibold().child(`${depthOf(s) ? "↳ " : ""}${s.space.name}`)))
      .children(s.tabs.map((tab, i) => v_flex().gap(5)
        .child(div().text_size(11).font_semibold().text_color(t.dim).child(`TAB ${tab.index ?? i + 1}${tab.name ? ` · ${tab.name}` : ""}`))
        .children(tab.panes.map((p, j) => this.paneLine(p, `${si}-${i}-${j}`, nestDepth(p))))))))
      .when(rec.helpers.length > 0, el => el.child(v_flex().gap(5)
        .child(div().text_size(11).font_semibold().text_color(t.dim).child(`HELPERS · ${rec.helpers.length}`))
        .children(rec.helpers.map((h, i) => this.paneLine(h, `h-${i}`, 1, true)))));
  }

  render(cx) {
    if (this.forkTarget) return this.renderFork();
    return this.target ? this.renderFreeze() : this.renderList();
  }

  // ---- "Fork" ----
  forkInit(target, cx) {
    this.forkTarget = target.agent;
    this.forkWhere = "worktree"; this.forkNest = true;
    this.branchInput = InputState.new({ placeholder: "fork/branch-name" });
    this.taskBox = TextareaState.new({ placeholder: "What should the fork work on? (optional: its first message)", rows: 5 });
    if (checking()) return;
    cx.spawn(async cx => {
      try {
        this.info = await forkInfo(this.forkTarget);
        this.branchInput.set_value(defaultBranch(this.info));
        if (!this.info.top) this.forkWhere = "tab";
      } catch (e) { this.error = String(e?.message || e); }
      cx.notify();
    });
  }
  doFork(cx) {
    if (this.busy || !this.info) return;
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await fork(this.info, { where: this.forkWhere, branch: this.branchInput.value().trim(), task: this.taskBox.value().trim(), nest: this.forkNest });
        notify({ title: `Forked ${this.info.name || "the session"}`, body: this.forkWhere === "worktree" ? `In a worktree: ${r.folder}` : "In a new tab beside it", level: "info", timeout: 5000 });
        closeOverlay(this.overlay);
      } catch (e) { this.error = String(e?.message || e); this.busy = false; cx.notify(); }
    });
  }
  renderFork() {
    const t = theme(), info = this.info;
    const label = text => div().pt(14).pb(6).text_size(11).font_semibold().text_color(t.dim).child(text);
    const choice = (id, value, title, sub, enabled) => {
      const on = this.forkWhere === value;
      return v_flex().id(id).flex_1().p(10).gap(3).rounded(8).border(1).border_color(on ? t.accent : t.border)
        .when(on, el => el.bg(t.selected)).when(!enabled, el => el.opacity(0.5))
        .when(enabled, el => el.hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.forkWhere = value; cx.notify(); }))
        .child(div().text_size(12.5).font_semibold().child(title))
        .child(div().text_size(11).text_color(t.dim).child(sub));
    };
    const body = !info ? div().text_size(12.5).text_color(this.error ? t.blocked : t.dim).child(this.error || "Finding its Claude session…")
      : v_flex()
        .child(div().text_size(12.5).text_color(t.muted).child("Starts a new Claude session that already has this conversation (claude --resume --fork-session). The original keeps its own thread and isn't touched."))
        .child(label("WHERE"))
        .child(h_flex().gap(8)
          .child(choice("fk-wt", "worktree", "New worktree", info.top ? `Its own branch and folder, from ${info.branch || "HEAD"}, as a new space` : "Not a git repo", Boolean(info.top)))
          .child(choice("fk-tab", "tab", "Same folder", "A new tab beside it, sharing its files", true)))
        .when(this.forkWhere === "worktree", el => el.child(label("BRANCH"))
          .child(h_flex().h(30).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
            .child(Input.new(this.branchInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
          .child(div().pt(5).text_size(11).text_color(t.dim).child("Committed work comes along; uncommitted changes stay with the original.")))
        .child(label("TASK"))
        .child(div().p(8).rounded(7).border(1).border_color(t.input).bg(t.background)
          .child(Textarea.new(this.taskBox).w_full().text_size(12.5).text_color(t.foreground)))
        .child(h_flex().id("fk-nest").pt(12).gap(8).items_center()
          .on_click((_e, cx) => { this.forkNest = !this.forkNest; cx.notify(); })
          .child(div().w(14).h(14).flex_none().rounded(3).border(1).border_color(this.forkNest ? t.accent : t.input)
            .when(this.forkNest, el => el.bg(t.accent)).flex().items_center().justify_center()
            .text_size(10).text_color(t.accent_foreground).child(this.forkNest ? "✓" : ""))
          .child(div().text_size(12).child("Nest the fork under this agent in the sidebar")))
        .when(!!this.error, el => el.child(div().pt(10).text_size(12).text_color(t.blocked).child(this.error)));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(this.header("Fork", info ? `${info.name || ""}${info.key ? ` · ${info.key}` : ""}` : ""))
      .child(v_flex().id("fk-body").flex_1().overflow_y_scrollbar().px(18).py(14).child(body))
      .child(h_flex().px(18).h(56).flex_none().gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1())
        .child(this.btn("fk-cancel", "Cancel", () => closeOverlay(this.overlay)))
        .when(!!info, el => el.child(this.btn("fk-go", this.busy ? "Forking…" : "⑂ Fork", cx => this.doFork(cx), "primary"))));
  }

  // ---- "Put on ice?" ----
  doFreeze(cx) {
    if (this.busy || !this.rec) return;
    this.busy = true; cx.notify();
    cx.spawn(async cx => {
      try {
        await freeze(this.rec, cx);
        notify({ title: `On ice: ${this.rec.kind === "agent" ? "an agent from " : ""}${this.rec.spaces[0]?.space.name || ""}`, body: "Open On ice to bring it back.", level: "info", timeout: 5000 });
        closeOverlay(this.overlay);
      } catch (e) { this.error = String(e?.message || e); this.busy = false; cx.notify(); }
    });
  }
  renderFreeze() {
    const t = theme(), rec = this.rec;
    const unknown = rec ? rec.spaces.flatMap(s => s.tabs.flatMap(tb => tb.panes)).filter(p => p.agent && !p.claude).length : 0;
    const root = rec?.spaces[0]?.space, nestedSpaces = rec ? rec.spaces.length - 1 : 0;
    const nestedAgents = rec ? rec.spaces.flatMap(s => s.tabs.flatMap(tb => tb.panes)).filter(p => p.nestUnder).length : 0;
    const also = rec ? [nestedSpaces ? `${nestedSpaces} nested space${nestedSpaces > 1 ? "s" : ""}` : null,
      nestedAgents ? `${nestedAgents} nested agent${nestedAgents > 1 ? "s" : ""}` : null,
      rec.helpers.length ? `${rec.helpers.length} helper${rec.helpers.length > 1 ? "s" : ""}` : null].filter(Boolean) : [];
    const body = !rec ? div().text_size(12.5).text_color(this.error ? t.blocked : t.dim).child(this.error || "Looking at what's running…")
      : v_flex().gap(14)
        .child(div().text_size(12.5).text_color(t.muted).child(rec.kind === "space"
          ? `Saves where everything in ${root.name}${also.length ? `, with its ${also.join(", ")},` : ""} is, its screens and history, and each Claude session to resume, on ${rec.machine || "this computer"} (in ~/.herdr-ice). Then it all closes and its agents stop. Thaw brings it back nested as it was.`
          : `Saves where this agent${also.length ? `, with its ${also.join(", ")},` : ""} is, its screens and history, and each Claude session to resume, on ${rec.machine || "this computer"} (in ~/.herdr-ice). Then its panes close and the agents stop. Thaw brings them back nested as they were.`))
        .child(this.tabsBlock(rec))
        .when(unknown > 0, el => el.child(div().text_size(11.5).text_color(t.blocked)
          .child(`${unknown} agent${unknown > 1 ? "s" : ""} without a Claude session record: ${unknown > 1 ? "they" : "it"} won't resume, but the screen is kept.`)))
        .when(!!this.error, el => el.child(div().text_size(12).text_color(t.blocked).child(this.error)));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(this.header("Put on ice?", rec ? `${root.name}${rec.machine ? ` · ${rec.machine}` : ""}` : ""))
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
        for (const p of [...rec.spaces.flatMap(s => s.tabs.flatMap(tb => tb.panes)), ...rec.helpers]) if (p.screen) screens[p.screen] = (await screen(e.machine, id, p.screen)).split(/\r?\n/).slice(-60).join("\n");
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
              (e.spaces || 1) > 1 ? `${e.spaces} spaces` : null, e.kind === "space" ? `${e.tabs} tab${e.tabs === 1 ? "" : "s"}` : null, `${e.panes} pane${e.panes === 1 ? "" : "s"}`,
              e.helpers ? `${e.helpers} helper${e.helpers === 1 ? "" : "s"}` : null,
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
