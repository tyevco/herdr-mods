// The work side panel: GitHub (open PRs and issues in watched repos or involving you, PR details) and Jira (through
// Atlassian's twg CLI, see jira-panel.js), each a button on the strip; send any of them to an agent.
// GitHub adapted from the GitHub tab of dfunq/herdr-mods' work mod. Its layout block must have the id "github-panel":
// the strip's buttons fold the panel to the strip and back with layout.resize, and it's hidden when both tools are off
// (Settings: Integrations; the palette's "GitHub & Jira settings" opens them then).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, TextareaState, Textarea } from "gpui-base";
import { theme, run, checking, nextCommand, props, openOverlay, closeOverlay, hc, notify, shared, setShared } from "herdr";
import {
  GH_ICON, GREEN, RED, GREY, YELLOW, openUrl, shown, ago, avatar, chip, prState, openState, checks, issueState,
  prLine, issueLine, LIST_FIELDS, gql, searchIssues, searchPRs, repoRoot, localRepos, watched, tabOrder, liveAgents,
} from "./gh.js";
import { installJira, JIRA_ICON } from "./jira-panel.js";

const STRIP = 48, BLOCK = "github-panel";
const VIEWS = ["mine", "watched"], KINDS = ["pr", "issue"];
// Which tools are on (shared "integrations": {github, jira}); both until turned off in Settings.
const enabled = name => ((shared("integrations") || {})[name] ?? true) !== false;

export default class GitHub extends View {
  init(_props, cx) {
    const p = props();
    if (p?.pr) { this.prRef = p.pr; this.overlay = p.overlay; if (!checking()) this.loadPR(cx); return; }
    if (p?.settings) { this.settingsMode = true; this.overlay = p.overlay; this.settingsInit(cx); return; }
    if (p?.send) { this.sendInit(p, cx); return; }
    // Opened from the palette (mod.open: an overlay with no other props): the settings.
    if (p?.overlay) { this.settingsMode = true; this.overlay = p.overlay; this.settingsInit(cx); return; }
    this.enabledTool = enabled;
    try { this.tool = localStorage.getItem("github.tool") || "github"; } catch { this.tool = "github"; }

    this.view = tabOrder("gh.tabs.order", VIEWS)[0]; this.kind = tabOrder("gh.kinds.order", KINDS)[0];
    this.issues = []; this.prs = []; this.error = null; this.loading = false; this.query = "";
    this.input = InputState.new({ placeholder: "repo, repo#123, or text…" });
    this.input.on("submit", (_e, cx) => { this.query = this.input.value().trim(); this.runQuery(cx); });
    this.input.on("change", (_e, cx) => {
      const v = this.input.value().trim(); this.hasText = !!v;
      if (!v && this.query) { this.query = ""; this.load(cx); }
      cx.notify();
    });
    this.jiraInit(cx);
    if (checking()) return;
    if (!enabled("github") && !enabled("jira")) run("layout.hide", { id: BLOCK });
    cx.spawn(async cx => { this.candidates = await localRepos(); this.load(cx); });
    cx.spawn(async cx => { for (;;) { const c = await nextCommand(); if (c === "toggle") this.toggle(); else if (c === "refresh") this.load(cx); else if (c === "settings") this.openSettings(); cx.notify(); } });
    // Polls only while the window shows; a tick soon after it comes back catches up.
    cx.timer.every(15000, cx => { if (shown() && Date.now() - (this.loadedAt || 0) >= 180000) this.load(cx); });
  }

  repos() { return watched() || this.candidates || []; }

  // repo#123 / #123 opens a PR (or issue); a repo name lists its PRs; anything else is a text search.
  runQuery(cx) {
    const q = this.query, all = [...new Set([...(this.candidates || []), ...this.repos()])];
    const resolve = name => name.includes("/") ? name : all.find(r => r.split("/")[1].toLowerCase() === name.toLowerCase());
    const m = q.match(/^([\w.-]+(?:\/[\w.-]+)?)?#(\d+)$/);
    if (m) {
      const repo = m[1] ? resolve(m[1]) : this.repos().length === 1 ? this.repos()[0] : null;
      if (repo) { this.kind === "issue" ? openUrl(`https://github.com/${repo}/issues/${m[2]}`) : this.openPR(repo, Number(m[2])); return; }
    }
    this.load(cx);
  }

  search() {
    const q = this.query, repos = this.repos(), kind = this.kind === "issue" ? "is:issue" : "is:pr";
    const all = [...new Set([...(this.candidates || []), ...repos])], scope = repos.map(r => `repo:${r}`).join(" ");
    this.repo = null;
    if (q) {
      const repo = q.includes("/") && !q.includes(" ") ? q : all.find(r => r.split("/")[1].toLowerCase() === q.toLowerCase());
      if (repo) { this.repo = repo; return `${kind} is:open repo:${repo} -author:app/dependabot sort:updated-desc`; }
      return `${kind} ${q} ${scope} sort:updated-desc`;
    }
    return this.view === "mine"
      ? `${kind} is:open involves:@me sort:updated-desc`
      : `${kind} is:open -author:app/dependabot ${scope} sort:updated-desc`;
  }

  load(cx) {
    if (!enabled("github")) return;
    // Only the newest request may fill the list: an older, slower answer is for a tab or search already left.
    const seq = this.seq = (this.seq || 0) + 1, issues = this.kind === "issue";
    this.loadedAt = Date.now();
    cx.spawn(async cx => {
      const stale = () => seq !== this.seq;
      this.loading = true; cx.notify();
      try {
        if (this.view === "watched" && !this.query && !this.repos().length) { this.prs = []; this.issues = []; this.error = "no-repos"; return; }
        const q = this.search();
        if (issues) { const r = await searchIssues(q); if (stale()) return; this.issues = r.items; this.total = r.total; }
        else { const r = await searchPRs(q); if (stale()) return; this.prs = r.prs; this.total = r.total; }
        this.error = null; this.warn = null; this.at = new Date();
      } catch (e) {
        if (stale()) return;
        // A refresh that fails keeps the list already showing.
        const items = issues ? this.issues : this.prs;
        if (items.length) this.warn = String(e?.message || e); else this.error = String(e?.message || e);
      } finally {
        if (!stale()) this.loading = false;
        cx.notify();
      }
    });
  }

  openPR(repo, number) { openOverlay({ mod: "github", props: { pr: { repo, number } }, kind: "dialog", width: 1000, height: 760 }); }
  openSettings() { openOverlay({ mod: "github", props: { settings: true }, kind: "dialog", width: 480, height: 620 }); }
  openSend(item) { openOverlay({ mod: "github", props: { send: item }, kind: "dialog", width: 540, height: 460 }); }
  sendPR(pr) { this.openSend({ key: `${pr.repository.nameWithOwner.split("/")[1]}#${pr.number}`, summary: pr.title, line: prLine(pr) }); }
  sendIssue(i) { this.openSend({ key: `${i.repository.nameWithOwner.split("/")[1]}#${i.number}`, summary: i.title, line: issueLine(i) }); }

  // ---- small parts ----
  collapsed() { return (this.size?.width ?? 999) < 90; }
  toggle() {
    if (this.collapsed()) {
      let w = 380;
      try { w = Number(localStorage.getItem("github.width")) || 380; } catch {}
      run("layout.resize", { id: BLOCK, px: w });
    } else {
      try { localStorage.setItem("github.width", String(Math.round(this.size?.width || 380))); } catch {}
      run("layout.resize", { id: BLOCK, px: STRIP });
    }
  }
  icon(id, label, on, { size = 15 } = {}) {
    const t = theme();
    return div().id(id).w(30).h(28).flex().items_center().justify_center().rounded(6).text_size(size)
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => on(cx)).child(label);
  }
  action(id, label, on, primary) {
    const t = theme();
    return div().id(id).px(12).py(7).rounded(7).text_size(12.5).font_semibold()
      .when(primary, el => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, el => el.border(1).border_color(t.input).text_color(t.foreground))
      .hover(s => s.opacity(0.85)).on_click((_e, cx) => on(cx)).child(label);
  }
  tab(id, label, on, active) {
    const t = theme();
    return div().id(id).px(9).py(3).rounded(6).text_size(12)
      .text_color(active ? t.foreground : t.muted).when(active, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).on_click((_e, cx) => on(cx)).child(label);
  }
  // A row of view tabs the user can reorder: press one, release it over another to move it there.
  tabRow(key, labels, isActive, pick) {
    const t = theme(), order = tabOrder(key, Object.keys(labels)), drag = this.tabDrag?.key === key ? this.tabDrag : null;
    return order.map(name => this.tab(`${key}-${name}`, labels[name], cx => pick(name, cx), isActive(name))
      .when(!!drag && drag.over === name && drag.name !== name, el => el.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => { this.tabDrag = { key, name, over: name }; cx.notify(); })
      .on_hover((on, cx) => { const d = this.tabDrag; if (on && d?.key === key && d.over !== name) { d.over = name; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => {
        const d = this.tabDrag; this.tabDrag = null;
        if (d?.key !== key || d.name === name) return;
        const next = order.filter(n => n !== d.name);
        next.splice(next.indexOf(name) + (order.indexOf(d.name) < order.indexOf(name) ? 1 : 0), 0, d.name);
        setShared(key, next); cx.notify();
      }));
  }
  folded(name) { try { return JSON.parse(localStorage.getItem("github.folded") || "{}")[name] === true; } catch { return false; } }
  fold(name, cx) {
    let m = {};
    try { m = JSON.parse(localStorage.getItem("github.folded") || "{}"); } catch {}
    m[name] = !m[name];
    try { localStorage.setItem("github.folded", JSON.stringify(m)); } catch {}
    cx.notify();
  }
  sendBtn(id, on) {
    const t = theme();
    return div().id(id).w(22).h(20).flex().items_center().justify_center().rounded(4).text_size(12)
      .text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.accent))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); on(); })
      .child("➤");
  }

  // ---- list ----
  issueRow(i) {
    const t = theme(), st = issueState(i), repo = i.repository.nameWithOwner.split("/")[1], id = `${i.repository.nameWithOwner}-${i.number}`;
    const labels = i.labels?.nodes || [], who = (i.assignees?.nodes || []).map(a => a.login);
    return h_flex().id(`is-${id}`).items_stretch().rounded(6)
      .hover(s => s.bg(t.hover)).on_click(() => openUrl(i.url))
      .child(div().w(3).my(6).flex_none().rounded(2).bg(st.color))
      .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().w(9).h(9).flex_none().rounded(5).border(2).border_color(st.color))
          .child(div().text_color(t.muted).truncate().child(repo))
          .child(div().text_color(t.accent).font_semibold().child(`#${i.number}`))
          .child(div().flex_1())
          .child(div().text_color(t.dim).text_size(10.5).child(ago(i.updatedAt)))
          .when(i.state !== "OPEN", el => el.child(chip(st)))
          .when((i.comments?.totalCount || 0) > 0, el => el.child(div().text_color(t.dim).text_size(10.5).child(`💬 ${i.comments.totalCount}`)))
          .child(this.sendBtn(`issend-${id}`, () => this.sendIssue(i))))
        .child(div().text_size(12.5).line_height(1.35).text_color(t.foreground).child(i.title))
        .child(h_flex().gap(6).items_center().pt(1).flex_wrap()
          .child(avatar(i.author?.login, 16))
          .child(div().text_size(10.5).text_color(t.muted).child(i.author?.login || ""))
          .when(who.length > 0, el => el.child(div().text_size(10.5).text_color(t.dim).child(`→ ${who.join(", ")}`)))
          .children(labels.map(l => div().px(6).rounded(4).bg(`#${l.color}33`).text_color(`#${l.color}`).text_size(10).child(l.name)))));
  }

  prRow(pr) {
    const t = theme(), st = prState(pr), c = checks(pr), repo = pr.repository.nameWithOwner.split("/")[1], id = `${pr.repository.nameWithOwner}-${pr.number}`;
    return h_flex().id(`pr-${id}`).items_stretch().rounded(6)
      .hover(s => s.bg(t.hover)).on_click(() => this.openPR(pr.repository.nameWithOwner, pr.number))
      .child(div().w(3).my(6).flex_none().rounded(2).bg(st.color))
      .child(v_flex().flex_1().min_w(0).pl(9).pr(8).py(7).gap(3)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(svg(GH_ICON).w(13).h(13).flex_none().text_color(t.muted))
          .child(div().text_color(t.muted).truncate().child(repo))
          .child(div().id(`prn-${id}`).text_color(t.accent).font_semibold().hover(s => s.underline())
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); openUrl(pr.url); })
            .child(`#${pr.number}`))
          .child(div().flex_1())
          .child(div().text_color(t.dim).text_size(10.5).child(ago(pr.updatedAt)))
          .when(!!c, el => el.child(div().text_size(11).font_semibold().text_color(c.color).child(c.glyph)))
          .when(!!openState(pr), el => el.child(chip(openState(pr))))
          .when(!pr.isDraft || pr.state !== "OPEN", el => el.child(chip(st)))
          .child(this.sendBtn(`prsend-${id}`, () => this.sendPR(pr))))
        .child(div().text_size(12.5).line_height(1.35).text_color(t.foreground).child(pr.title))
        .child(h_flex().gap(6).items_center().pt(1)
          .child(avatar(pr.author?.login, 16))
          .child(div().text_size(10.5).text_color(t.muted).child(pr.author?.login || ""))
          .child(div().flex_1().min_w(0).text_size(10.5).text_color(t.dim).truncate().child(`${pr.headRefName} → ${pr.baseRefName}`))));
  }

  body() {
    const t = theme();
    if (this.error === "no-repos") {
      return v_flex().p(14).gap(10).text_size(12).text_color(t.muted)
        .child(div().child("No watched repos yet."))
        .child(this.action("gh-pick", "Choose repos to watch", () => this.openSettings(), true));
    }
    if (this.error) return div().p(12).text_size(12).text_color(t.blocked).child(this.error);
    const issues = this.kind === "issue", items = issues ? this.issues : this.prs, row = p => issues ? this.issueRow(p) : this.prRow(p);
    if (!items.length) return div().p(12).text_size(12).text_color(t.dim).child(this.loading ? "Loading…" : issues ? "No open issues." : "No open pull requests.");
    // GitHub's search answers with the first 60: say so when there are more.
    const more = (this.total || 0) > items.length
      ? div().px(8).py(8).text_size(11).text_color(t.dim).child(`Showing ${items.length} of ${this.total}. Search to narrow it down.`) : null;
    if (this.view === "mine" || this.query) return v_flex().px(4).pt(4).gap(2).children(items.map(row)).when(!!more, el => el.child(more));
    const by = new Map();
    for (const p of items) { const r = p.repository.nameWithOwner; (by.get(r) ?? by.set(r, []).get(r)).push(p); }
    return v_flex().px(4).pb(8).children([...by.entries()].map(([repo, list]) => {
      const shut = this.folded(repo);
      return v_flex().pb(6)
        .child(h_flex().id(`ghg-${repo}`).px(8).py(6).gap(7).items_center().rounded(6).border_b(1).border_color(t.border)
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.fold(repo, cx))
          .child(div().w(10).text_size(10).text_color(t.dim).child(shut ? "▸" : "▾"))
          .child(div().text_size(11.5).font_semibold().child(repo.split("/")[1]))
          .child(div().text_size(10.5).text_color(t.dim).child(repo.split("/")[0]))
          .child(div().flex_1())
          .child(div().id(`gho-${repo}`).text_size(10.5).text_color(t.dim).hover(s => s.text_color(t.accent))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); openUrl(`https://github.com/${repo}/${issues ? "issues" : "pulls"}`); }).child("↗"))
          .child(div().px(7).rounded(8).bg(t.raised).text_size(10.5).font_semibold().text_color(t.muted).child(String(list.length))))
        .when(!shut, el => el.child(v_flex().pt(4).gap(2).children(list.map(row))));
    })).when(!!more, el => el.child(more));
  }

  panel() {
    const t = theme();
    const at = this.at ? `${this.at.getHours()}:${String(this.at.getMinutes()).padStart(2, "0")}` : "";
    return v_flex().flex_1().min_w(0).h_full()
      .child(h_flex().px(10).h(40).flex_none().gap(4).items_center().border_b(1).border_color(t.border)
        .child(svg(GH_ICON).w(16).h(16).flex_none().text_color(t.foreground))
        .child(div().pl(2).font_semibold().text_size(13).child("GitHub"))
        .child(div().w(6))
        .children(this.tabRow("gh.tabs.order", { mine: "Mine", watched: "Watched" }, name => !this.query && this.view === name,
          (name, cx) => { this.view = name; this.load(cx); }))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(this.warn && !this.loading ? t.blocked : t.dim).child(this.loading ? "…" : this.warn ? `! ${at}` : at))
        .child(this.icon("gh-refresh", "↻", cx => this.load(cx), { size: 17 })))
      .child(h_flex().px(10).pt(6).flex_none().gap(4).items_center()
        .children(this.tabRow("gh.kinds.order", { pr: "Pull requests", issue: "Issues" }, name => this.kind === name,
          (name, cx) => { this.kind = name; this.load(cx); })))
      .child(h_flex().px(10).py(6).flex_none().child(
        h_flex().flex_1().h(28).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground))
          .when(!!this.hasText || !!this.query, el => el.child(div().id("gh-clear").w(20).h(20).flex_none().flex().items_center().justify_center()
            .rounded(10).text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { this.input.set_value(""); this.hasText = false; if (this.query) { this.query = ""; this.load(cx); } else cx.notify(); })
            .child("✕")))))
      .when(!!this.repo, el => el.child(h_flex().id("gh-repo").mx(10).mb(6).px(10).py(6).gap(8).items_center().rounded(6).bg(t.surface)
        .border(1).border_color(t.border).hover(s => s.bg(t.hover)).on_click(() => openUrl(`https://github.com/${this.repo}`))
        .child(svg(GH_ICON).w(14).h(14).text_color(t.foreground))
        .child(div().flex_1().text_size(12).font_semibold().child(this.repo))
        .child(div().text_size(11).text_color(t.accent).child("Open repo ↗"))))
      .child(div().flex_1().id("gh-list").overflow_y_scrollbar().child(this.body()));
  }

  // The tool showing: GitHub or Jira, whichever is on (GitHub when both are).
  shownTool() { return this.tool === "jira" && enabled("jira") ? "jira" : enabled("github") ? "github" : "jira"; }
  setTool(tool) {
    this.tool = tool;
    try { localStorage.setItem("github.tool", tool); } catch {}
    if (this.collapsed()) this.toggle();
  }

  // The strip at the panel's right edge: a button per tool (the open one folds the panel); refresh; settings.
  strip() {
    const t = theme(), open = !this.collapsed(), tool = this.shownTool();
    const btn = (id, name, glyph, count, bad, loading) => {
      const active = open && tool === name;
      return v_flex().id(id).w(36).py(6).gap(3).items_center().rounded(8)
        .when(active, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { if (active) this.toggle(); else this.setTool(name); cx.notify(); })
        .child(glyph)
        .child(div().min_w(22).px(4).rounded(5).bg(t.raised).flex().justify_center().text_size(10.5).font_semibold()
          .text_color(bad ? t.blocked : active ? t.foreground : t.muted).child(loading ? "…" : bad ? "!" : count));
    };
    const items = this.kind === "issue" ? this.issues : this.prs;
    return v_flex().w(STRIP).flex_none().h_full().items_center().pt(8).gap(6).bg(t.chrome).border_l(1).border_color(t.border)
      .when(enabled("github"), el => el.child(btn("tb-github", "github", svg(GH_ICON).w(18).h(18).text_color(t.foreground),
        `${items.length}${(this.total || 0) > items.length ? "+" : ""}`, !!this.error && this.error !== "no-repos", this.loading)))
      .when(enabled("jira"), el => el.child(btn("tb-jira", "jira", image(JIRA_ICON).w(18).h(18),
        this.jReason ? "set up" : `${this.jIssues.length}${this.jMore ? "+" : ""}`, !!this.jError && !this.jReason, this.jLoading)))
      .child(div().flex_1())
      .child(this.icon("tb-refresh", "↻", cx => { this.load(cx); this.jiraLoad(cx); }, { size: 16 }))
      .child(div().pb(8).child(this.icon("tb-settings", "⚙", () => this.openSettings(), { size: 16 })));
  }

  render(cx) {
    if (this.sendItem) return this.renderSend();
    if (this.prRef) return this.renderPR();
    if (this.settingsMode) return this.renderSettings();
    const t = theme();
    return h_flex().id("root").size_full().bg(t.chrome).text_color(t.foreground)
      .on_mouse_up("left", (_e, cx) => { if (this.tabDrag) { this.tabDrag = null; cx.notify(); } })
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .when(!this.collapsed(), el => el.child(this.shownTool() === "jira" ? this.jiraPanel() : this.panel()))
      .child(this.strip());
  }

  // ---- PR details dialog (an overlay copy with props.pr) ----
  loadPR(cx) {
    const { repo, number } = this.prRef, [owner, name] = repo.split("/");
    cx.spawn(async cx => {
      try {
        const d = await gql(`query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){pullRequest(number:$num){
          ${LIST_FIELDS} merged bodyHTML createdAt changedFiles comments{totalCount}
          labels(first:10){nodes{name color}}
          reviewRequests(first:10){nodes{requestedReviewer{... on User{login} ... on Team{name}}}}
          latestReviews(first:10){nodes{author{login} state submittedAt}}
          checkCommit: commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:40){nodes{
            ... on CheckRun{name conclusion status detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}}}}`,
          { o: owner, n: name, num: number });
        this.pr = d.repository.pullRequest;
        if (!this.pr) this.prError = `No PR ${repo}#${number}.`;
      } catch (e) {
        this.prError = String(e?.message || e);
      } finally {
        cx.notify();
      }
    });
  }

  renderPR() {
    const t = theme(), pr = this.pr, { repo, number } = this.prRef;
    const url = pr?.url || `https://github.com/${repo}/pull/${number}`;
    const head = h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
      .child(svg(GH_ICON).w(16).h(16).flex_none().text_color(t.foreground))
      .child(div().text_size(12).text_color(t.muted).child(repo))
      .child(div().id("pr-num").text_size(12.5).font_semibold().text_color(t.accent).hover(s => s.underline()).on_click(() => openUrl(url)).child(`#${number}`))
      .child(div().flex_1())
      .when(!!pr, el => el.child(this.action("pr-send", "➤ Send to agent", () => this.sendPR(pr), true)))
      .child(this.action("pr-open", "Open in GitHub ↗", () => openUrl(url), false))
      .child(this.icon("pr-close", "✕", () => closeOverlay(this.overlay), { size: 14 }));
    if (!pr) {
      return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(head)
        .child(div().p(18).text_size(12.5).text_color(this.prError ? t.blocked : t.dim).child(this.prError || "Loading…"));
    }
    const st = prState(pr), fmt = iso => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
    const roll = pr.checkCommit?.nodes?.[0]?.commit?.statusCheckRollup;
    const ctx = (roll?.contexts?.nodes || []).map(n => n.name
      ? { name: n.name, ok: n.conclusion, url: n.detailsUrl, pending: n.status !== "COMPLETED" }
      : { name: n.context, ok: n.state, url: n.targetUrl, pending: n.state === "PENDING" });
    const ckColor = c => c.pending ? YELLOW : /SUCCESS|NEUTRAL|SKIPPED/.test(c.ok || "") ? GREEN : RED;
    const label = text => div().pb(5).text_size(10.5).font_semibold().text_color(t.dim).child(text.toUpperCase());
    const field = (k, v) => v_flex().pb(14).child(label(k)).child(typeof v === "string" ? div().text_size(12.5).child(v) : v);
    const person = login => h_flex().gap(8).items_center().child(avatar(login, 22)).child(div().text_size(12.5).child(login || "—"));
    const reviewColor = s => s === "APPROVED" ? GREEN : s === "CHANGES_REQUESTED" ? RED : GREY;
    const side = v_flex().w(250).flex_none().p(18).border_l(1).border_color(t.border).bg(t.surface)
      .child(field("Status", h_flex().gap(6).items_center().when(!!openState(pr) && !pr.isDraft, el => el.child(chip(openState(pr)))).child(h_flex().gap(6).items_center().px(10).py(4).rounded(6).bg(t.raised)
        .child(div().w(8).h(8).rounded(4).bg(st.color)).child(div().text_size(12).font_semibold().child(st.label)))))
      .child(field("Author", person(pr.author?.login)))
      .child(field("Branch", v_flex().gap(2).child(div().text_size(12).child(pr.headRefName)).child(div().text_size(11).text_color(t.dim).child(`into ${pr.baseRefName}`))))
      .child(field("Changes", h_flex().gap(8).text_size(12.5)
        .child(div().text_color(GREEN).child(`+${pr.additions}`)).child(div().text_color(RED).child(`−${pr.deletions}`))
        .child(div().text_color(t.dim).child(`${pr.changedFiles} files`))))
      .when((pr.latestReviews?.nodes || []).length > 0, el => el.child(field("Reviews", v_flex().gap(6).children(pr.latestReviews.nodes.map(r =>
        h_flex().gap(8).items_center().child(avatar(r.author?.login, 18)).child(div().flex_1().text_size(12).child(r.author?.login || ""))
          .child(div().text_size(10.5).font_semibold().text_color(reviewColor(r.state)).child(r.state.replace(/_/g, " ").toLowerCase())))))))
      .when((pr.reviewRequests?.nodes || []).length > 0, el => el.child(field("Requested", (pr.reviewRequests.nodes.map(n => n.requestedReviewer?.login || n.requestedReviewer?.name).filter(Boolean).join(", ")) || "—")))
      .when((pr.labels?.nodes || []).length > 0, el => el.child(field("Labels", h_flex().flex_wrap().gap(4).children(pr.labels.nodes.map(l =>
        div().px(7).py(1).rounded(4).bg(`#${l.color}33`).text_color(`#${l.color}`).text_size(11).child(l.name))))))
      .child(div().h(1).my(6).bg(t.border))
      .child(field("Created", fmt(pr.createdAt)))
      .child(field("Updated", `${fmt(pr.updatedAt)} · ${ago(pr.updatedAt)} ago`));
    const heading = text => div().pt(22).pb(10).text_size(13).font_semibold().child(text);
    const main = v_flex().id("pr-main").flex_1().min_w(0).overflow_y_scrollbar().px(24).pb(24)
      .child(div().pt(18).text_size(19).font_semibold().line_height(1.3).child(pr.title))
      .child(heading("Description"))
      .child(pr.bodyHTML ? TextView.html("pr-body", pr.bodyHTML).text_size(13).selectable(true).on_link_click(u => openUrl(u))
        : div().text_size(12.5).text_color(t.dim).child("No description."))
      .child(heading(`Checks · ${ctx.length}`))
      .children(ctx.length ? ctx.map((c, i) => h_flex().id(`ck-${i}`).px(10).py(6).gap(8).items_center().rounded(6)
        .hover(s => s.bg(t.hover)).on_click(() => c.url && openUrl(c.url))
        .child(div().w(8).h(8).flex_none().rounded(4).bg(ckColor(c)))
        .child(div().flex_1().text_size(12.5).truncate().child(c.name))
        .child(div().text_size(11).text_color(t.dim).child(c.pending ? "pending" : (c.ok || "").toLowerCase())))
        : [div().text_size(12.5).text_color(t.dim).child("No checks reported.")])
      .child(div().pt(18).text_size(11.5).text_color(t.dim).child(`${pr.comments?.totalCount ?? 0} comments on GitHub`));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(head)
      .child(h_flex().flex_1().min_h(0).items_stretch().child(main).child(side));
  }

  // ---- send to agent (an overlay copy with props.send): types the PR or issue into an agent's terminal ----
  sendInit(p, cx) {
    this.sendItem = p.send; this.overlay = p.overlay; this.agentMenu = false;
    const last = shared("github.send.agent"), list = liveAgents();
    this.agent = (list.find(a => a.address === last) || list.find(a => a.status === "idle") || list[0])?.address || "";
    this.prompt = TextareaState.new({ placeholder: "What should the agent do with it? (optional)", rows: 6 });
    // Enter sends (dropping the newline the textarea just typed); Shift+Enter keeps its newline.
    this.prompt.on("submit", (e, cx) => {
      if (e?.shift) return;
      const v = this.prompt.value(), at = this.prompt.selected_range().start;
      if (v[at - 1] === "\n") this.prompt.set_value(v.slice(0, at - 1) + v.slice(at));
      this.doSend(cx);
    });
  }

  doSend(cx) {
    if (this.sending) return;
    const target = liveAgents().find(a => a.address === this.agent);
    if (!target) { this.sendError = "That agent isn't running. Pick another."; cx.notify(); return; }
    const extra = this.prompt.value().trim(), text = this.sendItem.line + (extra ? `\n\n${extra}` : "");
    setShared("github.send.agent", target.address);
    this.sending = true; this.sendError = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await hc(["send", target.address, text]);
        if (r.code !== 0) { this.sendError = (r.stderr || r.stdout || "Send failed").trim(); return; }
        notify({ title: `Sent ${this.sendItem.key} to ${target.name}`, body: extra || this.sendItem.summary || "", level: "info", timeout: 4000 });
        closeOverlay(this.overlay);
      } catch (e) {
        this.sendError = `Send failed: ${e?.message || e}`;
      } finally {
        this.sending = false; cx.notify();
      }
    });
  }

  renderSend() {
    const t = theme(), i = this.sendItem, agents = liveAgents(), cur = agents.find(a => a.address === this.agent);
    const label = text => div().pt(14).pb(6).text_size(11).font_semibold().text_color(t.dim).child(text);
    const dot = s => div().w(8).h(8).flex_none().rounded(4).bg(t[s] || t.unknown);
    const picker = h_flex().id("a-pick").h(34).px(10).gap(8).items_center().rounded(7).border(1)
      .border_color(this.agentMenu ? t.accent : t.input).bg(t.background).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.agentMenu = !this.agentMenu; cx.notify(); })
      .when(!!cur, el => el.child(dot(cur.status)))
      .child(div().flex_1().text_size(12.5).truncate().child(cur ? cur.name : agents.length ? "Pick an agent" : "No agents running"))
      .child(div().text_size(11).text_color(t.dim).child(cur ? `${cur.app} · ${cur.status}` : ""))
      .child(div().text_size(10).text_color(t.dim).child(this.agentMenu ? "▴" : "▾"));
    const menu = v_flex().mt(4).p(4).rounded(8).border(1).border_color(t.border).bg(t.popover)
      .children(agents.map(a => {
        const sel = a.address === this.agent;
        return h_flex().id(`a-${a.address}`).px(8).py(6).gap(8).items_center().rounded(5)
          .when(sel, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.agent = a.address; this.agentMenu = false; this.sendError = null; cx.notify(); })
          .child(dot(a.status))
          .child(div().flex_1().text_size(12.5).truncate().child(a.name))
          .child(div().text_size(11).text_color(t.dim).child(`${a.app} · ${a.status}`))
          .child(div().w(14).text_size(12).text_color(t.accent).child(sel ? "✓" : ""));
      }));
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13.5).font_semibold().child("Send to agent"))
        .child(div().flex_1())
        .child(this.icon("x-close", "✕", () => closeOverlay(this.overlay), { size: 14 })))
      .child(v_flex().id("x-body").flex_1().overflow_y_scrollbar().px(18).pb(14)
        .child(h_flex().mt(14).p(10).gap(8).items_center().rounded(8).bg(t.surface).border(1).border_color(t.border)
          .child(i.jira ? image(JIRA_ICON).w(16).h(16).flex_none() : svg(GH_ICON).w(16).h(16).flex_none().text_color(t.foreground))
          .child(div().text_size(12.5).font_semibold().text_color(t.accent).child(i.key))
          .child(div().flex_1().text_size(12.5).truncate().child(i.summary || "")))
        .child(label("AGENT"))
        .child(picker)
        .when(this.agentMenu, el => el.child(menu))
        .child(label("PROMPT"))
        .child(div().p(8).rounded(7).border(1).border_color(t.input).bg(t.background)
          .child(Textarea.new(this.prompt).w_full().text_size(12.5).text_color(t.foreground)))
        .child(div().pt(8).text_size(11).text_color(t.dim).child(i.jira ? "The agent gets the ticket key, type, status, priority, summary and link, then your prompt."
          : "The agent gets the repo, number, author, title, state and link, then your prompt."))
        .when(!!this.sendError, el => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.sendError))))
      .child(h_flex().px(18).h(56).flex_none().gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1())
        .child(this.action("x-cancel", "Cancel", () => closeOverlay(this.overlay), false))
        .child(this.action("x-send", this.sending ? "Sending…" : "➤ Send", cx => this.doSend(cx), true)));
  }

  // ---- settings dialog (an overlay copy with props.settings, or opened from the palette): which tools are on,
  // Jira's twg profile and Sprint projects, the repos folder and watched repos ----
  settingsInit(cx) {
    this.intOn = { github: enabled("github"), jira: enabled("jira") };
    this.profileInput = InputState.new({ placeholder: "empty: twg's default login" });
    this.profileInput.set_value(String(shared("jira.twgProfile") || ""));
    this.keysInput = InputState.new({ placeholder: "ABC, XYZ (empty: every project)" });
    this.keysInput.set_value((Array.isArray(shared("jira.keys")) ? shared("jira.keys") : []).join(", "));
    this.watchSel = new Set(watched() || []);
    this.watchSet = !!watched();
    this.rootInput = InputState.new({ placeholder: "folder your repos are cloned in" });
    this.rootInput.set_value(String(shared("github.root") || ""));
    this.rootInput.on("submit", (_e, cx) => this.rescan(cx));
    this.addInput = InputState.new({ placeholder: "owner/repo" });
    this.addInput.on("submit", (_e, cx) => this.addRepo(cx));
    if (checking()) return;
    cx.spawn(async cx => {
      if (!this.rootInput.value()) { this.rootInput.set_value(await repoRoot()); cx.notify(); }
      this.cands = await localRepos();
      if (!this.watchSet) this.watchSel = new Set(this.cands);
      cx.notify();
    });
  }
  // Looks again in the folder typed in (saved, since the scan reads shared "github.root").
  rescan(cx) {
    const v = this.rootInput.value().trim();
    setShared("github.root", v || null);
    this.cands = null; cx.notify();
    cx.spawn(async cx => { this.cands = await localRepos(); if (!this.watchSet) this.watchSel = new Set(this.cands); cx.notify(); });
  }
  addRepo(cx) {
    const v = this.addInput.value().trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
    if (/^[\w.-]+\/[\w.-]+$/.test(v)) { this.watchSel.add(v); this.extra = [...new Set([...(this.extra || []), v])]; this.addInput.set_value(""); }
    cx.notify();
  }
  renderSettings() {
    const t = theme();
    const heading = text => div().px(4).pb(8).text_size(11).font_semibold().text_color(t.dim).child(text);
    const note = text => div().px(4).pb(10).text_size(11.5).text_color(t.muted).child(text);
    const list = [...new Set([...(this.cands || []), ...(this.extra || []), ...this.watchSel])].sort();
    const row = repo => {
      const on = this.watchSel.has(repo);
      return h_flex().id(`w-${repo}`).px(8).py(5).gap(8).items_center().rounded(5).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { on ? this.watchSel.delete(repo) : this.watchSel.add(repo); this.watchSet = true; cx.notify(); })
        .child(div().w(14).h(14).flex_none().rounded(3).border(1).border_color(on ? t.accent : t.input)
          .when(on, el => el.bg(t.accent)).flex().items_center().justify_center()
          .text_size(10).text_color(t.accent_foreground).child(on ? "✓" : ""))
        .child(div().flex_1().text_size(12.5).child(repo.split("/")[1]))
        .child(div().text_size(11).text_color(t.dim).child(repo.split("/")[0]));
    };
    const toggle = (id, on, flip) => div().id(id).w(36).h(20).flex_none().rounded(10).p(2)
      .bg(on ? t.accent : t.input).on_click((_e, cx) => { flip(); cx.notify(); })
      .child(div().w(16).h(16).rounded(8).bg("#ffffff").when(on, el => el.ml(16)));
    const integration = (k, name, glyph, about) => h_flex().px(10).py(10).gap(10).items_center().rounded(8).border(1).border_color(t.border).mb(8)
      .child(glyph).child(v_flex().flex_1().gap(2).child(div().text_size(12.5).font_semibold().child(name)).child(div().text_size(11).text_color(t.dim).child(about)))
      .child(toggle(`tg-${k}`, this.intOn[k], () => { this.intOn[k] = !this.intOn[k]; }));
    const field = input => h_flex().h(30).px(8).mb(14).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
      .child(Input.new(input).flex_1().h_full().text_size(12).text_color(t.foreground));
    const body = v_flex()
      .child(heading("INTEGRATIONS"))
      .child(note("A tool that's off leaves the strip and stops refreshing. With both off, the panel hides; open these settings again from the palette (GitHub & Jira settings)."))
      .child(integration("github", "GitHub", svg(GH_ICON).w(20).h(20).text_color(t.foreground), "PRs and issues, through your gh login"))
      .child(integration("jira", "Jira", image(JIRA_ICON).w(20).h(20), "Your issues and the sprint, through Atlassian's twg CLI"))
      .child(div().h(8))
      .child(heading("JIRA"))
      .child(note("twg login profile (optional): use a saved twg profile other than the default."))
      .child(field(this.profileInput))
      .child(note("Sprint projects: the Jira project keys the Sprint tab covers."))
      .child(field(this.keysInput))
      .child(heading("REPOS FOLDER"))
      .child(note("Where your clones live, read for the watch list. Repos one folder down (owner/repo) count too."))
      .child(h_flex().pb(16).gap(8).items_center()
        .child(h_flex().flex_1().h(30).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.rootInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(this.action("w-rescan", "Scan", cx => this.rescan(cx), false)))
      .child(h_flex().px(4).pb(8).gap(12).text_size(11.5)
        .child(div().flex_1().text_size(11).font_semibold().text_color(t.dim).child(`WATCHED REPOS · ${this.watchSel.size}`))
        .child(div().id("w-all").text_color(t.accent).on_click((_e, cx) => { list.forEach(r => this.watchSel.add(r)); this.watchSet = true; cx.notify(); }).child("All"))
        .child(div().id("w-none").text_color(t.accent).on_click((_e, cx) => { this.watchSel.clear(); this.watchSet = true; cx.notify(); }).child("None")))
      .children(this.cands ? (list.length ? list.map(row) : [div().p(8).text_size(12).text_color(t.dim).child("No GitHub clones found there.")])
        : [div().p(8).text_size(12).text_color(t.dim).child("Finding repos…")])
      .child(h_flex().pt(10).gap(8).items_center()
        .child(h_flex().flex_1().h(30).px(8).rounded(6).border(1).border_color(t.input).bg(t.background).items_center()
          .child(Input.new(this.addInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(this.action("w-add", "Add", cx => this.addRepo(cx), false)));
    const save = () => {
      setShared("github.root", this.rootInput.value().trim() || null);
      setShared("github.watch", [...this.watchSel].sort());
      setShared("integrations", { ...this.intOn });
      setShared("jira.twgProfile", this.profileInput.value().trim() || null);
      setShared("jira.keys", this.keysInput.value().split(/[\s,]+/).map(k => k.trim().toUpperCase()).filter(k => /^[A-Z][A-Z0-9_]*$/.test(k)));
      // Both tools off: the panel goes; either on: it comes back.
      run(this.intOn.github || this.intOn.jira ? "layout.show" : "layout.hide", { id: BLOCK });
      closeOverlay(this.overlay);
    };
    return v_flex().size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().px(18).h(48).flex_none().gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg(GH_ICON).w(15).h(15).text_color(t.foreground))
        .child(div().text_size(13.5).font_semibold().child("GitHub & Jira settings"))
        .child(div().flex_1())
        .child(this.icon("w-close", "✕", () => closeOverlay(this.overlay), { size: 14 })))
      .child(v_flex().id("st-body").flex_1().overflow_y_scrollbar().px(14).py(12).child(body))
      .child(h_flex().px(18).h(54).flex_none().gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1())
        .child(this.action("w-cancel", "Cancel", () => closeOverlay(this.overlay), false))
        .child(this.action("w-save", "Save", save, true)));
  }
}

installJira(GitHub.prototype);
