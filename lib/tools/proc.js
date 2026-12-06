// 进程与端口占用者：查进程树、定位端口被谁占、杀掉需要 confirm。
// Windows 走 PowerShell -EncodedCommand（UTF-16LE base64），彻底绕开引号与代码页问题。
// 关键：查询类调用必须 clip:false —— 否则 exec 的默认截断会在 JSON 中间插省略标记，解析必失败。
import { run, clip } from "../core/exec.js";

const PROTECTED = new Set([
  "system", "system idle process", "registry", "memory compression", "smss",
  "csrss", "wininit", "winlogon", "services", "lsass",
]);

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function bareName(s) {
  return String(s || "").replace(/\.exe$/i, "").toLowerCase();
}

function psEncode(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}

async function runPs(script, timeoutMs = 30000) {
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", psEncode(script)], {
    timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    clip: false,
  });
}

function parsePs(out) {
  let s = String(out || "").replace(/^\uFEFF/, "").trim();
  if (!s) return [];
  const i = s.search(/[\[{]/);
  if (i > 0) s = s.slice(i);
  const lastBracket = Math.max(s.lastIndexOf("]"), s.lastIndexOf("}"));
  if (lastBracket >= 0) s = s.slice(0, lastBracket + 1);
  const parsed = JSON.parse(s);
  return Array.isArray(parsed) ? parsed : [parsed];
}

const PS_BASE = "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)";

function fastScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    PS_BASE,
    "$out = foreach ($p in Get-Process) { [pscustomobject]@{ pid=[int]$p.Id; ppid=0; name=[string]$p.ProcessName; cmdline=''; mem=[int64]$p.WorkingSet64 } }",
    "ConvertTo-Json -InputObject @($out) -Compress -Depth 2",
  ].join("\n");
}

function fullScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    PS_BASE,
    "$rows = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, WorkingSetSize",
    "$out = foreach ($r in $rows) { [pscustomobject]@{ pid=[int]$r.ProcessId; ppid=[int]$r.ParentProcessId; name=[string]$r.Name; cmdline=[string]$r.CommandLine; mem=[int64]$r.WorkingSetSize } }",
    "ConvertTo-Json -InputObject @($out) -Compress -Depth 3",
  ].join("\n");
}

async function listWindows(full) {
  const r = await runPs(full ? fullScript() : fastScript(), full ? 45000 : 20000);
  if (!r.ok) return { ok: false, reason: "PowerShell 查询进程失败", detail: clip(String(r.stderr || r.error || ""), 1500) };
  let rows;
  try { rows = parsePs(r.stdout); } catch (e) {
    return { ok: false, reason: "进程列表 JSON 解析失败：" + String((e && e.message) || e), detail: clip(String(r.stdout || ""), 600), bytes: String(r.stdout || "").length };
  }
  return {
    ok: true,
    processes: rows.map((x) => ({
      pid: Number(x.pid) || 0,
      ppid: Number(x.ppid) || 0,
      name: String(x.name || ""),
      cmdline: String(x.cmdline || "").slice(0, 400),
      memMB: Math.round((Number(x.mem) || 0) / 1048576 * 10) / 10,
    })),
  };
}

async function listUnix() {
  const r = await run("ps", ["-eo", "pid=,ppid=,rss=,comm=,args="], { timeoutMs: 20000, clip: false, maxBuffer: 32 * 1024 * 1024 });
  if (!r.ok) return { ok: false, reason: "ps 执行失败", detail: clip(String(r.stderr || r.error || ""), 800) };
  const processes = [];
  for (const line of String(r.stdout).split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/);
    if (!m) continue;
    processes.push({ pid: Number(m[1]), ppid: Number(m[2]), memMB: Math.round(Number(m[3]) / 1024 * 10) / 10, name: m[4], cmdline: String(m[5] || "").slice(0, 400) });
  }
  return { ok: true, processes };
}

async function listProcesses(full) {
  return process.platform === "win32" ? listWindows(full) : listUnix();
}

function buildTree(rows) {
  const byPid = new Map(rows.map((p) => [p.pid, { ...p, children: [] }]));
  const roots = [];
  for (const node of byPid.values()) {
    const parent = byPid.get(node.ppid);
    if (parent && parent.pid !== node.pid) parent.children.push(node);
    else roots.push(node);
  }
  return { roots, byPid };
}

// children 一律是数组，数量单独给 childCount。原先「有子节点给数组、没子节点给数字」
// 让调用方必须先判断类型，是纯粹的自找麻烦。
function trimTree(nodes, depthLeft) {
  return nodes.map((n) => ({
    pid: n.pid, name: n.name, memMB: n.memMB,
    childCount: n.children.length,
    children: depthLeft > 1 && n.children.length ? trimTree(n.children, depthLeft - 1) : [],
  }));
}

export async function procAction(params = {}) {
  const p = params || {};
  const action = String(p.action || "list");
  const limit = clampInt(p.limit, 60, 1, 500);

  if (action === "kill") {
    if (p.confirm !== true) return { ok: false, reason: "kill 需要 confirm:true（会立即终止进程）", pid: Number(p.pid) || null };
    const pid = Number(p.pid);
    if (!Number.isInteger(pid) || pid <= 0) return { ok: false, reason: "pid 必须是正整数" };
    if (pid <= 4 || pid === process.pid) return { ok: false, reason: "拒绝终止 PID " + pid + "（系统进程或本进程）" };
    const listed = await listProcesses(true);
    if (!listed.ok) return listed;
    const target = listed.processes.find((x) => x.pid === pid);
    if (!target) return { ok: false, reason: "找不到 PID " + pid + "，可能已退出" };
    if (PROTECTED.has(bareName(target.name))) return { ok: false, reason: "拒绝终止受保护的关键进程：" + target.name, pid };
    if (p.name && !bareName(target.name).includes(bareName(p.name))) {
      return { ok: false, reason: "PID " + pid + " 的进程名是 " + target.name + "，与 name 参数不符，已拒绝", pid };
    }
    // tree:true 才连子进程一起终止，否则只杀这一个 —— 参数得真的生效，不能只是回显
    const killTree = p.tree === true;
    const r = process.platform === "win32"
      ? await run("taskkill", killTree ? ["/PID", String(pid), "/T", "/F"] : ["/PID", String(pid), "/F"], { timeoutMs: 20000 })
      : await run("kill", killTree ? ["-9", "-" + String(pid)] : ["-9", String(pid)], { timeoutMs: 10000 });
    return { ok: r.ok, pid, name: target.name, tree: p.tree === true, detail: clip(String((r.stdout || "") + (r.stderr || "")), 800), exitCode: r.exitCode };
  }

  if (action === "port") {
    const port = Number(p.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, reason: "port 必须是 1-65535 的整数" };
    if (process.platform !== "win32") {
      const r = await run("ss", ["-tnp", "sport = :" + port], { timeoutMs: 15000, clip: false });
      return { ok: r.ok, action, port, detail: clip(String(r.stdout || r.stderr || ""), 2000) };
    }
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      PS_BASE,
      "$conns = @(Get-NetTCPConnection -LocalPort " + port + ")",
      "$out = foreach ($c in $conns) { $pr = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; [pscustomobject]@{ state=[string]$c.State; local=([string]$c.LocalAddress + ':' + [string]$c.LocalPort); remote=([string]$c.RemoteAddress + ':' + [string]$c.RemotePort); pid=[int]$c.OwningProcess; name=[string]$(if ($pr) { $pr.ProcessName } else { '' }) } }",
      "ConvertTo-Json -InputObject @($out) -Compress -Depth 3",
    ].join("\n");
    const r = await runPs(script, 30000);
    if (!r.ok) return { ok: false, reason: "Get-NetTCPConnection 失败", detail: clip(String(r.stderr || r.error || ""), 1200) };
    let rows = [];
    try { rows = parsePs(r.stdout); } catch (e) { return { ok: false, reason: "端口 JSON 解析失败：" + String((e && e.message) || e), detail: clip(String(r.stdout || ""), 600) }; }
    return { ok: true, action, port, count: rows.length, connections: rows };
  }

  const needFull = action === "tree" || String(p.cmdline || "").trim() !== "";
  const listed = await listProcesses(needFull);
  if (!listed.ok) return listed;
  const all = listed.processes;

  if (action === "list" || action === "find") {
    const name = bareName(p.name || "");
    const cmd = String(p.cmdline || "").trim().toLowerCase();
    let rows = all;
    if (name) rows = rows.filter((x) => bareName(x.name).includes(name));
    if (cmd) rows = rows.filter((x) => x.cmdline.toLowerCase().includes(cmd));
    rows.sort((a, b) => b.memMB - a.memMB);
    const total = rows.length;
    const page = rows.slice(0, limit);
    return { ok: true, action, platform: process.platform, total, count: page.length, truncated: total > limit, processes: page, source: needFull ? "cim" : "process" };
  }

  if (action === "tree") {
    const { roots, byPid } = buildTree(all);
    const pid = Number(p.pid) || 0;
    if (pid) {
      const node = byPid.get(pid);
      if (!node) return { ok: false, reason: "找不到 PID " + pid };
      return { ok: true, action, pid, root: trimTree([node], 4)[0], total: all.length };
    }
    // 父进程互指成环时 roots 会为空，此时退回「把每个节点都当根」，否则整棵树看起来像不存在
    const base = roots.length ? roots : Array.from(byPid.values());
    return { ok: true, action, roots: trimTree(base.slice(0, limit), 3), rootCount: base.length, total: all.length, truncated: base.length > limit };
  }

  return { ok: false, reason: "未知 action：" + action + "（可选 list/find/tree/port/kill）" };
}
