// The panel's Jira tool: your open issues, the open sprint or everything open, grouped by status; search by key, JQL
// or text; click an issue to open it, ➤ to send it to an agent. Data through twg (jira.js), read-only.
// When twg is missing or not signed in, the tool shows how to set it up instead.
import { div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, shared, checking } from "herdr";
import { openUrl, shown, ago, tabOrder } from "./gh.js";
import { twg, parseTwg, queryArgs, getArgs, issuesOf, nextCursor, twgProfile, ISSUE_KEY, NOT_INSTALLED, SIGN_IN, UPGRADE } from "./jira.js";

export const JIRA_ICON = "mods/github/jira.svg";
const VIEWS = ["mine", "sprint", "all"];
const MAX = 100;  // issues a list shows at most
// The projects the Sprint tab covers (shared "jira.keys"); none means every open sprint.
const keys = () => (Array.isArray(shared("jira.keys")) ? shared("jira.keys") : []).filter(k => /^[A-Z][A-Z0-9_]*$/.test(k));
const sprintJql = () => `${keys().length ? `project in (${keys().join(", ")}) AND ` : ""}sprint in openSprints()`;
const SCOPE = { mine: () => "assignee = currentUser() AND statusCategory != Done", sprint: sprintJql, all: () => "statusCategory != Done" };
const isJql = q => /[=~]|\border by\b|\b(in|is|was)\b.*\(/i.test(q);
// Status columns in working order; unknown ones slot in by category.
const ORDER = ["to do", "selected for development", "in progress", "blocked", "in review", "review", "ready for qa", "qa", "done"];
const rank = g => { const i = ORDER.indexOf(g.name.toLowerCase()); return i >= 0 ? i : g.cat === "new" ? 0.5 : g.cat === "indeterminate" ? 3.5 : g.cat === "done" ? 20 : 10; };
const statusColor = (cat, name = "") => /blocked/i.test(name) ? "#F87168" : /review|qa/i.test(name) ? "#9F8FEF"
  : cat === "done" ? "#4BCE97" : cat === "indeterminate" ? "#579DFF" : "#8993A4";
const prioColor = n => /p1|highest|critical|blocker/i.test(n) ? "#F87168" : /p2|high/i.test(n) ? "#FF8B00" : /p3|medium/i.test(n) ? "#F5CD47" : /p4|low/i.test(n) ? "#579DFF" : "#8993A4";
export const issueLineFor = i => { const f = i.fields; return `Jira ${i.key} (${[f.issuetype?.name, f.status?.name, f.priority?.name].filter(Boolean).join(", ")}): ${f.summary}${i.url ? ` - ${i.url}` : ""}`; };

export function installJira(P) {
  P.jiraInit = function (cx) {
    this.jView = tabOrder("jira.tabs.order", VIEWS)[0]; this.jIssues = []; this.jError = null; this.jReason = null; this.jLoading = false; this.jQuery = "";
    this.jInput = InputState.new({ placeholder: "ABC-123, text, or JQL…" });
    this.jInput.on("submit", (_e, cx) => { this.jQuery = this.jInput.value().trim(); this.jiraLoad(cx); });
    this.jInput.on("change", (_e, cx) => {
      const v = this.jInput.value().trim(); this.jHasText = !!v;
      if (!v && this.jQuery) { this.jQuery = ""; this.jiraLoad(cx); }
      cx.notify();
    });
    if (checking()) return;
    this.jiraLoad(cx);
    cx.timer.every(15000, cx => { if (this.enabledTool?.("jira") && shown() && Date.now() - (this.jLoadedAt || 0) >= 180000) this.jiraLoad(cx); });
  };

  P.jiraJql = function () {
    const q = this.jQuery, scope = SCOPE[this.jView]();
    if (!q) return `${scope} ORDER BY priority DESC, updated DESC`;
    const [, body, order] = q.match(/^([\s\S]*?)\s*(\border by\b[\s\S]*)?$/i);
    const where = isJql(q) ? `(${body})` : `text ~ "${body.replace(/["\\]/g, "\\$&")}"`;
    return `${scope} AND ${where} ${order || "ORDER BY priority DESC, updated DESC"}`;
  };

  P.jiraLoad = function (cx) {
    if (!this.enabledTool?.("jira")) return;
    // Only the newest request may fill the list.
    const seq = this.jSeq = (this.jSeq || 0) + 1, profile = twgProfile(shared("jira.twgProfile"));
    this.jLoadedAt = Date.now();
    cx.spawn(async cx => {
      const stale = () => seq !== this.jSeq;
      this.jLoading = true; cx.notify();
      try {
        const q = this.jQuery.toUpperCase();
        const found = [];
        if (ISSUE_KEY.test(q)) {
          const r = parseTwg(await twg(getArgs(q, { profile })));
          if (stale()) return;
          if (!r.ok) { this.jFail(r); return; }
          found.push(...issuesOf(r.data));
        } else {
          let after = null;
          for (;;) {
            const r = parseTwg(await twg(queryArgs(this.jiraJql(), { limit: Math.min(100, MAX - found.length), after, profile })));
            if (stale()) return;
            if (!r.ok) { this.jFail(r); return; }
            found.push(...issuesOf(r.data));
            after = nextCursor(r);
            if (!after || found.length >= MAX) break;
          }
        }
        this.jIssues = found.slice(0, MAX); this.jMore = found.length >= MAX;
        this.jError = null; this.jReason = null; this.jAt = new Date();
      } catch (e) {
        if (!stale()) this.jFail({ message: String(e?.message || e) });
      } finally {
        if (!stale()) this.jLoading = false;
        cx.notify();
      }
    });
  };
  // A refresh that fails keeps the list showing, unless twg itself needs setting up.
  P.jFail = function (r) {
    this.jReason = r.reason || null;
    if (r.reason || !this.jIssues.length) { this.jIssues = r.reason ? [] : this.jIssues; this.jError = r.message; }
    else this.jWarn = r.message;
  };

  P.jiraSetup = function () {
    const t = theme(), mono = s => div().px(6).py(1).rounded(4).bg(t.raised).text_size(11.5).child(s);
    const step = (n, text, cmd) => h_flex().gap(8).items_start()
      .child(div().w(18).h(18).flex_none().rounded(9).bg(t.raised).flex().items_center().justify_center().text_size(10.5).font_semibold().child(String(n)))
      .child(v_flex().flex_1().gap(4).child(div().text_size(12).child(text)).when(!!cmd, el => el.child(h_flex().child(mono(cmd)))));
    const title = this.jReason === SIGN_IN ? "Sign in to Jira" : this.jReason === UPGRADE ? "Update twg" : "Set up Jira";
    return v_flex().p(14).gap(12).text_color(t.foreground)
      .child(div().text_size(13).font_semibold().child(title))
      .child(div().text_size(11.5).text_color(t.muted).child("Jira comes through Atlassian's twg CLI (Teamwork Graph) and its own saved login. Nothing here writes to Jira."))
      .when(this.jReason === NOT_INSTALLED, el => el
        .child(step(1, "Install Atlassian's twg CLI so the twg command is on your PATH (or in ~/.local/bin).", null))
        .child(step(2, "In a terminal, finish setup and sign in:", "twg setup"))
        .child(step(3, "Come back and refresh.", null)))
      .when(this.jReason === SIGN_IN, el => el
        .child(step(1, "In a terminal, sign in:", "twg login"))
        .child(step(2, "Signed in with a profile other than the default? Name it in the panel's settings.", null))
        .child(step(3, "Come back and refresh.", null)))
      .when(this.jReason === UPGRADE, el => el.child(step(1, "In a terminal:", "twg upgrade")))
      .child(h_flex().child(this.action("j-retry", "Refresh", cx => this.jiraLoad(cx), true)));
  };

  P.jiraRow = function (i) {
    const t = theme(), f = i.fields, sc = statusColor(f.status?.statusCategory?.key, f.status?.name);
    const who = this.jView !== "mine" ? f.assignee?.displayName || "Unassigned" : "";
    return h_flex().id(`j-${i.key}`).items_stretch().rounded(6).hover(s => s.bg(t.hover)).on_click(() => i.url && openUrl(i.url))
      .child(div().w(3).my(6).flex_none().rounded(2).bg(sc))
      .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().text_color(t.muted).child(f.issuetype?.name || ""))
          .child(div().text_color(t.accent).font_semibold().child(i.key))
          .child(div().flex_1())
          .child(div().text_color(t.dim).text_size(10.5).child(f.updated ? ago(f.updated) : ""))
          .when(!!f.priority?.name, el => el.child(div().px(5).rounded(4).text_size(10).font_semibold()
            .bg(prioColor(f.priority.name) + "26").text_color(prioColor(f.priority.name)).child(f.priority.name)))
          .child(this.sendBtn(`jsend-${i.key}`, () => this.openSend({ key: i.key, summary: f.summary, line: issueLineFor(i), jira: true }))))
        .child(div().text_size(12.5).line_height(1.35).text_color(t.foreground).child(f.summary))
        .when(!!who || !!f.parent, el => el.child(h_flex().gap(6).items_center().text_size(10.5).text_color(t.dim)
          .when(!!who, e => e.child(div().truncate().child(who)))
          .when(!!f.parent, e => e.child(div().truncate().child(`↑ ${f.parent.key} ${f.parent.summary || ""}`))))));
  };

  P.jiraBody = function () {
    const t = theme();
    if (this.jReason) return this.jiraSetup();
    if (this.jError) return div().p(12).text_size(12).text_color(t.blocked).child(this.jError);
    if (!this.jIssues.length) return div().p(12).text_size(12).text_color(t.dim).child(this.jLoading ? "Loading…" : "No issues.");
    const by = new Map();
    for (const i of this.jIssues) {
      const s = i.fields.status, name = s?.name || "Unknown";
      (by.get(name) ?? by.set(name, { name, cat: s?.statusCategory?.key, items: [] }).get(name)).items.push(i);
    }
    const groups = [...by.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    return v_flex().px(4).pb(8)
      .children(groups.map(g => {
        const shut = this.folded(`jira:${g.name}`);
        return v_flex().pb(6)
          .child(h_flex().id(`jg-${g.name}`).px(8).py(6).gap(7).items_center().rounded(6).border_b(1).border_color(t.border)
            .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.fold(`jira:${g.name}`, cx))
            .child(div().w(10).text_size(10).text_color(t.dim).child(shut ? "▸" : "▾"))
            .child(div().w(8).h(8).rounded(4).bg(statusColor(g.cat, g.name)))
            .child(div().flex_1().text_size(11).font_semibold().child(g.name.toUpperCase()))
            .child(div().px(7).rounded(8).bg(t.raised).text_size(10.5).font_semibold().text_color(t.muted).child(String(g.items.length))))
          .when(!shut, el => el.child(v_flex().pt(4).gap(2).children(g.items.map(i => this.jiraRow(i)))));
      }))
      .when(!!this.jMore, el => el.child(div().px(8).py(8).text_size(11).text_color(t.dim).child(`Showing the first ${MAX}. Search to narrow it down.`)));
  };

  P.jiraPanel = function () {
    const t = theme();
    const at = this.jAt ? `${this.jAt.getHours()}:${String(this.jAt.getMinutes()).padStart(2, "0")}` : "";
    return v_flex().flex_1().min_w(0).h_full()
      .child(h_flex().px(10).h(40).flex_none().gap(4).items_center().border_b(1).border_color(t.border)
        .child(image(JIRA_ICON).w(16).h(16).flex_none())
        .child(div().pl(2).font_semibold().text_size(13).child("Jira"))
        .child(div().w(6))
        .children(this.tabRow("jira.tabs.order", { mine: "Mine", sprint: "Sprint", all: "All" }, name => !this.jQuery && this.jView === name,
          (name, cx) => { this.jView = name; this.jiraLoad(cx); }))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(this.jWarn && !this.jLoading ? t.blocked : t.dim).child(this.jLoading ? "…" : this.jWarn ? `! ${at}` : at))
        .child(this.icon("j-refresh", "↻", cx => this.jiraLoad(cx), { size: 17 })))
      .when(!this.jReason, el => el.child(h_flex().px(10).py(6).flex_none().child(
        h_flex().flex_1().h(28).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.jInput).flex_1().h_full().text_size(12).text_color(t.foreground))
          .when(!!this.jHasText || !!this.jQuery, e => e.child(div().id("j-clear").w(20).h(20).flex_none().flex().items_center().justify_center()
            .rounded(10).text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.jInput.set_value(""); this.jHasText = false; if (this.jQuery) { this.jQuery = ""; this.jiraLoad(cx); } else cx.notify(); })
            .child("✕"))))))
      .child(div().flex_1().id("j-list").overflow_y_scrollbar().child(this.jiraBody()));
  };
}
