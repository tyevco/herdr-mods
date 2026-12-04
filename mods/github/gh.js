// GitHub data through the `gh` CLI (your own login), plus small helpers shared by the panel and its dialogs.
// Adapted from the GitHub tab of dfunq/herdr-mods' work mod, without its Jira and peerlink parts.
import { div } from "gpui-kit";
import { exec, home, shared, window, agents } from "herdr";
import * as fs from "fs/promises";

export const GH_ICON = "mods/github/github.svg";
export const GREEN = "#4BCE97", RED = "#F87168", PURPLE = "#9F8FEF", GREY = "#8993A4", YELLOW = "#F5CD47";

// Only web and mail links are handed to the system: PR text can carry any link.
export const openUrl = url => {
  if (!/^(https?:\/\/|mailto:)/i.test(String(url || ""))) return;
  return window().platform === "windows" ? exec("rundll32", ["url.dll,FileProtocolHandler", url]) : exec("open", [url]);
};
// False only while the window is hidden; polling waits for it to come back.
export const shown = () => { try { return window()?.visible !== false; } catch { return true; } };

export const ago = iso => {
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const AVATAR = ["#5E6AD2", "#2684FF", "#00A3BF", "#36B37E", "#FF8B00", "#E5493A", "#904EE2", "#6554C0"];
export const avatar = (name, size) => div().w(size).h(size).flex_none().rounded(size / 2)
  .bg(AVATAR[[...(name || "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR.length])
  .flex().items_center().justify_center().text_size(size * 0.42).font_semibold().text_color("#ffffff")
  .child((name || "?").slice(0, 2).toUpperCase());
export const chip = s => div().px(5).rounded(4).text_size(10).font_semibold().bg(s.color + "26").text_color(s.color).child(s.label);

export function prState(pr) {
  if (pr.merged || pr.state === "MERGED") return { label: "Merged", color: PURPLE };
  if (pr.state === "CLOSED") return { label: "Closed", color: RED };
  if (pr.isDraft) return { label: "Draft", color: GREY };
  if (pr.reviewDecision === "APPROVED") return { label: "Approved", color: GREEN };
  if (pr.reviewDecision === "CHANGES_REQUESTED") return { label: "Changes requested", color: RED };
  return { label: "Review required", color: "#579DFF" };
}
// Open vs draft, for PRs that are still open; null once merged or closed.
export function openState(pr) {
  if (pr.state !== "OPEN" || pr.merged) return null;
  return pr.isDraft ? { label: "Draft", color: GREY } : { label: "Open", color: GREEN };
}
export function checks(pr) {
  const s = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  if (!s) return null;
  if (s === "SUCCESS") return { label: "checks passing", glyph: "✓", color: GREEN };
  if (s === "FAILURE" || s === "ERROR") return { label: "checks failing", glyph: "✗", color: RED };
  return { label: "checks pending", glyph: "●", color: YELLOW };
}
export function issueState(i) {
  if (i.state === "OPEN") return { label: "Open", color: GREEN };
  return i.stateReason === "NOT_PLANNED" ? { label: "Not planned", color: GREY } : { label: "Closed", color: PURPLE };
}

// The text an agent receives: repo, number, author, title and state, never a bare number.
export function prLine(pr) {
  const c = checks(pr);
  const st = [prState(pr).label.toLowerCase(), c?.label].filter(Boolean).join(", ");
  return `PR ${pr.repository.nameWithOwner}#${pr.number} by ${pr.author?.login || "unknown"}: ${pr.title} (${st}) - ${pr.url}`;
}
export function issueLine(i) {
  const labels = (i.labels?.nodes || []).map(l => l.name).join(", ");
  return `Issue ${i.repository.nameWithOwner}#${i.number} by ${i.author?.login || "unknown"}: ${i.title} (${issueState(i).label.toLowerCase()}${labels ? `; labels: ${labels}` : ""}) - ${i.url}`;
}

export const LIST_FIELDS = `number title url isDraft state updatedAt reviewDecision author{login} repository{nameWithOwner}
  headRefName baseRefName additions deletions commits(last:1){nodes{commit{statusCheckRollup{state}}}}`;
const ISSUE_FIELDS = `number title url state stateReason updatedAt author{login} repository{nameWithOwner}
  labels(first:6){nodes{name color}} assignees(first:3){nodes{login}} comments{totalCount}`;

export async function gql(query, vars) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
  const r = await exec("gh", args, { timeout: 30000 });
  let body = null;
  try { body = JSON.parse(r.stdout); } catch {}
  if (r.code !== 0 || !body?.data) throw new Error((body?.errors || []).map(e => e.message).join(" ") || (r.stderr || "gh failed").trim());
  return body.data;
}
export async function searchIssues(q) {
  const d = await gql(`query($q:String!){search(query:$q,type:ISSUE,first:60){issueCount nodes{... on Issue{${ISSUE_FIELDS}}}}}`, { q });
  return { total: d.search.issueCount, items: d.search.nodes.filter(n => n.number) };
}
export async function searchPRs(q) {
  const d = await gql(`query($q:String!){search(query:$q,type:ISSUE,first:60){issueCount nodes{... on PullRequest{${LIST_FIELDS}}}}}`, { q });
  return { total: d.search.issueCount, prs: d.search.nodes.filter(n => n.number) };
}

// The folder your repos are cloned in: shared "github.root", else the first of the usual places that exists.
const expand = p => String(p).replace(/^~(?=$|[\\/])/, home());
const ROOTS = ["~/.dev", "~/source", "~/src", "~/code", "~/repos", "~/Repos", "C:/source"];
export async function repoRoot() {
  const set = shared("github.root");
  if (set) return expand(set);
  for (const r of ROOTS) {
    if (r.startsWith("C:") && window()?.platform !== "windows") continue;
    try { await fs.readdir(expand(r)); return expand(r); } catch {}
  }
  return expand("~/.dev");
}
const dirs = async p => { try { return (await fs.readdir(p, { withFileTypes: true })).filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => `${p}/${e.name}`); } catch { return []; } };
const isRepo = async p => { try { await fs.stat(`${p}/.git`); return true; } catch { return false; } };
const origin = p => exec("git", ["-C", p, "remote", "get-url", "origin"]).then(r => r.code === 0 ? r.stdout.trim() : "").catch(() => "");
// GitHub repos cloned in the repos folder, as owner/name: the default watch list and the settings candidates.
// Looks one level down too, for folders laid out as <root>/<owner>/<repo>.
export async function localRepos() {
  const root = await repoRoot(), found = [];
  for (const d of await dirs(root)) {
    if (await isRepo(d)) found.push(d);
    else found.push(...await dirs(d));
  }
  const urls = await Promise.all(found.map(origin));
  const repos = urls.map(u => (u.match(/github\.com[:/]([^/]+\/[^/.\s]+?)(\.git)?$/) || [])[1]).filter(Boolean);
  return [...new Set(repos)].sort();
}
export const watched = () => shared("github.watch");

// A tab row's order (shared "<key>"): saved names first, then any new ones. The first is the default view.
export const tabOrder = (key, names) => {
  const saved = shared(key), keep = Array.isArray(saved) ? saved.filter((n, i) => names.includes(n) && saved.indexOf(n) === i) : [];
  return [...keep, ...names.filter(n => !keep.includes(n))];
};

// Agents to send to: every herdr agent, named by where it runs.
export const agentLabel = a => `${a.space_name} · ${a.pane_name || a.tab_name || `tab ${a.tab_index}`}`;
export const liveAgents = () => agents().map(a => ({ address: a.address, name: agentLabel(a), status: a.status, app: a.app || a.program?.name || "" }));
