// Which Claude Code session runs in each herdr terminal, on this computer or another herdr machine.
// A copy of the cswap mod's probe (mods can't import each other), keeping each session's id so ice can resume it.
//
// A session started plainly uses the machine's default login: whatever cswap has active. One started with
// `cswap run <n>` is pinned to account n through its own CLAUDE_CONFIG_DIR profile,
// <backup>/sessions/<n>-<email>/. Claude Code writes a sessions/<pid>.json record into the config folder a
// session runs from, so the folder a record sits in names the account. Walking up the process tree from a
// session's pid to a herdr terminal's shell pid (from `hc get`) says which terminal it is.
//
// One script per machine gathers all of it in one round trip: `cswap list`, the process tree, the session
// records and the terminals' pids, as @@-marked sections.
import { exec, window, terminals } from "herdr";

const SH = `
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:$PATH"
echo "@@PS"; ps -A -o pid= -o ppid=
B="$HOME/.claude-swap-backup"
for f in "$HOME"/.claude/sessions/*.json "$B"/sessions/*/sessions/*.json; do
  [ -f "$f" ] && { echo "@@REC $f"; cat "$f"; echo; }
done
`;
// Each terminal's details, from that machine's own hc. Only for another machine: here the mod asks herdr-core
// from its own terminal list, because hc started from inside this app can stall on a terminal this window hasn't shown.
const SH_TERMS = `
for t in $(hc ls --json 2>/dev/null | grep -o '"address":"[^"]*"' | cut -d'"' -f4); do
  echo "@@TERM"; hc get "$t" --json 2>/dev/null; echo
done
`;

const PS = `
$ErrorActionPreference = 'SilentlyContinue'
'@@PS'; Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }
$B = Join-Path $HOME '.claude-swap-backup'
$files = @(Get-ChildItem (Join-Path $HOME '.claude/sessions/*.json')) + @(Get-ChildItem (Join-Path $B 'sessions/*/sessions/*.json'))
foreach ($f in $files) { if ($f) { "@@REC $($f.FullName)"; Get-Content -Raw -LiteralPath $f.FullName } }
`;
const PS_TERMS = `
foreach ($m in [regex]::Matches((hc ls --json | Out-String), '"address":"([^"]*)"')) { '@@TERM'; hc get $m.Groups[1].Value --json }
`;

function parse(out) {
  const parts = String(out || "").split(/^@@(\w+)(.*)$/m), r = { list: null, parent: new Map(), recs: [], terms: [] };
  for (let i = 1; i < parts.length; i += 3) {
    const kind = parts[i], arg = parts[i + 1].trim(), body = parts[i + 2];
    try {
      if (kind === "LIST") r.list = body.trim() ? JSON.parse(body) : null;
      else if (kind === "PS") for (const l of body.split(/\r?\n/)) { const [a, b] = l.trim().split(/\s+/).map(Number); if (a && b) r.parent.set(a, b); }
      else if (kind === "REC") r.recs.push({ path: arg.replace(/\\/g, "/"), ...JSON.parse(body) });
      else if (kind === "TERM") r.terms.push(JSON.parse(body));
    } catch {}
  }
  return r;
}

// The account a record's folder names: <n> for a cswap run profile, null for the default login.
const pinnedOf = path => { const m = path.match(/\/\.claude-swap-backup\/sessions\/(\d+)-[^/]*\/sessions\//); return m ? Number(m[1]) : null; };

// This computer's terminals (address and shell pid) from herdr's own list: no hc call, so nothing can wait on a
// terminal (hc started from inside this app can stall on one this window hasn't shown).
async function localTerms() {
  return terminals().filter(t => t?.address && !String(t.address).includes("/") && t.pid).map(t => ({ address: t.address, pid: t.pid }));
}

async function run(machine) {
  const on = machine || null;
  const local = !machine, win = local && window()?.platform === "windows";
  const sh = local ? SH : SH + SH_TERMS, ps = local ? PS : PS + PS_TERMS;
  const tries = win ? [["powershell", ["-NoProfile", "-Command", ps]]]
    : [["sh", ["-c", sh]], ...(local ? [] : [["powershell", ["-NoProfile", "-Command", ps]]])];
  let last = "";
  for (const [cmd, args] of tries) {
    try {
      const r = await exec(cmd, args, { on, timeout: 45000 });
      if (/^@@PS/m.test(r.stdout || "")) {
        const parsed = parse(r.stdout);
        if (local) parsed.terms = await localTerms();
        return { ...parsed, platform: cmd === "powershell" ? "windows" : "unix" };
      }
      last = (r.stderr || r.stdout || `${cmd} exited ${r.code}`).trim().split("\n").pop();
    } catch (e) { last = String(e?.message || e); }
  }
  throw new Error(last || "couldn't reach it");
}

// The Claude session in each of a machine's terminals: its id, name, and the cswap account it's pinned to (if any), keyed by herdr's terminal address
// (prefixed "<machine>/" for another machine, as herdr's agents() names them).
export async function claudeSessions(machine) {
  const r = await run(machine), prefix = machine ? `${machine}/` : "";
  const termByPid = new Map(r.terms.filter(t => t?.pid && t.address).map(t => [t.pid, t.address]));
  const active = r.list?.activeAccountNumber ?? (r.list?.accounts || []).find(a => a.active)?.number ?? null;
  const sessions = new Map();
  for (const rec of r.recs) {
    if (!rec.pid || !r.parent.has(rec.pid)) continue;  // its process is gone: a record left behind
    let p = rec.pid, address = null;
    for (let i = 0; i < 40 && p; i++) { if (termByPid.has(p)) { address = termByPid.get(p); break; } p = r.parent.get(p); }
    if (!address) continue;  // a session herdr doesn't run (another terminal app, an IDE)
    const pinned = pinnedOf(rec.path);
    // A pinned session's cswap profile: the folder its record sits in, which is its CLAUDE_CONFIG_DIR.
    const configDir = pinned != null ? rec.path.replace(/\/sessions\/[^/]+\.json$/, "") : null;
    sessions.set(prefix + address, { sessionId: rec.sessionId || null, account: pinned ?? active, pinned: pinned != null, configDir, name: rec.name || "", cwd: rec.cwd || "", pid: rec.pid });
  }
  sessions.platform = r.platform;  // "unix" or "windows": how thaw starts a pinned session there
  return sessions;
}
