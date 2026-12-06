// Jira through Atlassian's `twg` CLI and its own saved login, read-only.
// Adapted from the twg layer of the Mac's work-panel mod. Every argv is built and checked here before it runs
// (isTwgReadArgv): only the reads the panel uses (workitem query and get), only the flags they need, an optional
// profile that must be a plain name. Nothing writes to Jira.
// twg finds its saved login only in a login shell, so on macOS and Linux it runs as /bin/sh -c TWG_SH <bin> <argv...>:
// the user's login shell execs twg with the argv as positional arguments, never joined into a string.
// What twg returns is untrusted: issues are mapped to a small REST-like shape ({key, fields, url}) and cleaned.
import { exec, home, window } from "herdr";

const str = v => (typeof v === "string" ? v : v == null ? "" : String(v));
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
export const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
// One line of text from outside: no control characters, at most `max` characters.
export const cleanLine = (v, max = 300) => str(v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
// An https origin (the Jira site) from a url, else null.
export const safeSite = url => { const m = str(url).match(/^(https:\/\/[A-Za-z0-9.-]+)(\/|$)/); return m ? m[1] : null; };

export const NOT_INSTALLED = "missing";
export const SIGN_IN = "sign-in";
export const UPGRADE = "upgrade";

export const TWG_SH = `exec "\${SHELL:-sh}" -lic 'exec "$0" "$@"' "$0" "$@"`;
const loginArgv = (bin, argv) => ["-c", TWG_SH, str(bin), ...argv];

const READS = { workitem: { query: { flags: ["--jql", "--fields", "-n", "--after"], pos: 0 }, get: { flags: ["--fields"], pos: 20 } } };
const PROFILE = /^[A-Za-z0-9][\w.-]{0,63}$/;
export const twgProfile = v => (PROFILE.test(str(v)) ? str(v) : null);

// Is this argv a twg read? Globals first, then "jira <resource> <verb>", then only that verb's flags and positionals.
export function isTwgReadArgv(argv) {
  if (!Array.isArray(argv) || argv.some(a => typeof a !== "string")) return false;
  let i = 0;
  const seen = new Set();
  while (i < argv.length && argv[i] !== "jira") {
    const f = argv[i], v = argv[i + 1];
    if (seen.has(f) || v === undefined) return false;
    seen.add(f);
    if (f === "-p" && PROFILE.test(v)) i += 2;
    else if (f === "-o" && v === "json") i += 2;
    else if (f === "--output-summary" && v === "none") i += 2;
    else if (f === "--select" && /^[\w.@,]{1,400}$/.test(v)) i += 2;
    else return false;
  }
  if (!seen.has("-o") || !seen.has("--output-summary")) return false;
  const [jira, res, verb, ...rest] = argv.slice(i);
  const spec = jira === "jira" && Object.hasOwn(READS, res) && Object.hasOwn(READS[res], verb) ? READS[res][verb] : null;
  if (!spec) return false;
  let pos = 0;
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (a.startsWith("-")) {
      if (!spec.flags.includes(a)) return false;
      const v = rest[k + 1];
      if (v === undefined || v.startsWith("-")) return false;
      if (a === "-n" && !/^\d{1,3}$/.test(v)) return false;
      if (a === "--fields" && !/^[\w,]{1,400}$/.test(v)) return false;
      k++;
    } else {
      if (++pos > spec.pos) return false;
      if (verb === "get" && !ISSUE_KEY.test(a)) return false;
    }
  }
  return true;
}

const globals = (profile, select) => [...(twgProfile(profile) ? ["-p", twgProfile(profile)] : []), "-o", "json", "--output-summary", "none", ...(select ? ["--select", select] : [])];
export const FIELDS = "summary,status,issuetype,priority,assignee,updated,parent";
export const queryArgs = (jql, { limit = 50, after = null, profile = null } = {}) =>
  [...globals(profile, "data,pageInfo"), "jira", "workitem", "query", "--jql", str(jql), "--fields", FIELDS, "-n", String(Math.min(100, Math.max(1, Math.round(limit) || 1))), ...(after ? ["--after", str(after)] : [])];
export const getArgs = (key, { profile = null } = {}) => {
  const k = str(key).toUpperCase();
  if (!ISSUE_KEY.test(k)) throw new Error("Not a Jira key.");
  return [...globals(profile, "data"), "jira", "workitem", "get", k, "--fields", FIELDS];
};

// Runs a checked read. macOS/Linux: through the login shell (twg on PATH there, else ~/.local/bin/twg).
// Windows: twg straight from PATH, else ~/.local/bin. Answers {missing: true} when twg isn't installed.
let found = null;
export async function twg(argv, timeout = 30000) {
  if (!isTwgReadArgv(argv)) throw new Error("Refused a twg call that isn't a read.");
  const win = window()?.platform === "windows";
  const bins = win ? ["twg", `${home()}\\.local\\bin\\twg.exe`] : ["twg", `${home()}/.local/bin/twg`];
  for (const bin of found ? [found, ...bins.filter(b => b !== found)] : bins) {
    let r;
    try { r = win ? await exec(bin, argv, { timeout }) : await exec("/bin/sh", loginArgv(bin, argv), { timeout }); }
    catch (e) { if (/not found|cannot (start|find)|ENOENT|No such file/i.test(String(e?.message || e))) continue; throw e; }
    if (r.code === 127 || (!/^\s*\{/m.test(r.stdout || "") && /command not found|No such file|not recognized/i.test(r.stderr || ""))) continue;
    found = bin;
    return r;
  }
  return { missing: true };
}

const vparts = v => str(v).split(/[.+-]/).slice(0, 3).map(n => Number.parseInt(n, 10) || 0);
const versionBelow = (a, b) => { const x = vparts(a), y = vparts(b); for (let k = 0; k < 3; k++) if (x[k] !== y[k]) return x[k] < y[k]; return false; };
const belowMinimum = p => isObj(p) && p.minimumVersion && p.mode && p.mode !== "none" && versionBelow(p.currentVersion, p.minimumVersion);
// The JSON document in twg's stdout: a login shell may print lines of its own first.
function jsonOf(stdout) {
  const t = str(stdout), at = t.startsWith("{") ? 0 : t.indexOf("\n{") + 1;
  if (at <= 0 && !t.startsWith("{")) return null;
  try { return JSON.parse(t.slice(at)); } catch { return null; }
}
// twg's answer: {ok: true, data, pageInfo} or {ok: false, reason: NOT_INSTALLED | SIGN_IN | UPGRADE | null, message}.
export function parseTwg(r) {
  if (!r || r.missing) return { ok: false, reason: NOT_INSTALLED, message: "twg isn't installed." };
  const d = jsonOf(r.stdout);
  if (isObj(d) && belowMinimum(d.runtime_advisories?.updatePolicy)) return { ok: false, reason: UPGRADE, message: "twg is below its minimum version: run `twg upgrade` in a terminal." };
  if (isObj(d) && d.ok !== false && !isObj(d.error) && "data" in d) return { ok: true, data: d.data, pageInfo: isObj(d.pageInfo) ? d.pageInfo : null };
  const e = isObj(d?.error) ? d.error : {};
  if (/^AUTH/.test(str(e.code)) || e.statusCode === 401) return { ok: false, reason: SIGN_IN, message: "twg isn't signed in." };
  return { ok: false, reason: null, message: cleanLine(e.summary || e.message || (d ? "Jira refused the request." : r.stderr || "twg didn't answer."), 200) };
}

// One twg work item as {key, fields, url}: only the fields the panel shows, each cleaned.
function toIssue(item) {
  if (!isObj(item)) return null;
  const key = str(item.key).toUpperCase();
  if (!ISSUE_KEY.test(key)) return null;
  const f = isObj(item.fields) ? item.fields : item;
  const name = o => (isObj(o) ? cleanLine(o.name || o.displayName, 80) : "");
  const type = f.issuetype || f.issueType;
  return {
    key, url: safeSite(item.url) ? str(item.url) : null,
    fields: {
      summary: cleanLine(f.summary, 300),
      status: isObj(f.status) ? { name: name(f.status), statusCategory: { key: cleanLine(f.status.statusCategory?.key, 20) } } : null,
      issuetype: isObj(type) ? { name: name(type), subtask: Boolean(type.subtask) } : null,
      priority: isObj(f.priority) ? { name: name(f.priority) } : null,
      assignee: isObj(f.assignee) ? { displayName: cleanLine(f.assignee.displayName, 80) } : null,
      updated: cleanLine(f.updated, 40),
      parent: isObj(f.parent) && ISSUE_KEY.test(str(f.parent.key)) ? { key: str(f.parent.key), summary: cleanLine(f.parent.fields?.summary || f.parent.summary, 200) } : null,
    },
  };
}
export function issuesOf(data) {
  const list = Array.isArray(data?.issues) ? data.issues : Array.isArray(data?.items) ? data.items.map(x => (isObj(x?.data) ? x.data : x)) : Array.isArray(data) ? data : [data];
  return list.map(toIssue).filter(Boolean);
}
export function nextCursor(r) {
  const p = r?.pageInfo;
  if (!p?.hasNextPage) return null;
  const c = typeof p.nextCursor === "string" ? p.nextCursor : typeof p.endCursor === "string" ? p.endCursor : null;
  return c && /^[A-Za-z0-9+/=_][A-Za-z0-9+/=_-]{0,1999}$/.test(c) ? c : null;
}
