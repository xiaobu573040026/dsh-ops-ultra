// 命令执行：一条命令、一个脚本、一个可以离开的前台，以及能回来收的后台。
// 与宿主 pwsh/bash 工具的分工不是抢活，而是补三件宿主没做的事：
//   1) 大输出不丢 —— 超限时落盘 spill 并把「头尾 + 行数 + 全量路径」带回来
//   2) 结构化摘要 —— stdout 是 JSON 时给键名/数组长度/采样，而不是把 4000 行铺出来
//   3) 后台可回收 —— list/logs/wait/kill 四个动作，日志落盘，退出码落盘
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { currentBase } from "../core/paths.js";

const DEFAULT_TIMEOUT = 120000;
const MAX_TIMEOUT = 600000;
const DEFAULT_MAX_OUTPUT = 512 * 1024;
const RUNS_DIR = ".ops-ultra/runs";

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function runsDir(base) {
  return path.join(base, RUNS_DIR);
}

function safeId(id) {
  return String(id || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
}

function newId() {
  return "run-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// 这里必须自己解析可执行文件：这台机器上没有 pwsh（只有 Windows PowerShell 5.1），
// 而 Node 的 spawn("pwsh") 失败时给的是 ENOENT，看起来像「工具坏了」而不是「这台机器没装」。
function resolveExe(name) {
  const raw = String(name || "");
  if (!raw) return null;
  if (raw.includes("/") || raw.includes("\\")) return fs.existsSync(raw) ? raw : null;
  const exts = process.platform === "win32"
    ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, raw + ext);
      try { if (fs.existsSync(p)) return p; } catch { /* 单个目录不可读就跳过 */ }
    }
  }
  return null;
}

const SHELL_CANDIDATES = {
  pwsh: ["pwsh", "pwsh.exe"],
  powershell: ["powershell", "powershell.exe"],
  cmd: ["cmd", "cmd.exe"],
  bash: ["bash", "bash.exe"],
  sh: ["sh"],
};

function availableShells() {
  const out = {};
  for (const [name, cands] of Object.entries(SHELL_CANDIDATES)) {
    for (const c of cands) {
      const p = resolveExe(c);
      if (p) { out[name] = p; break; }
    }
  }
  return out;
}

function pickDefaultShell() {
  const avail = availableShells();
  if (process.platform === "win32") return avail.pwsh ? "pwsh" : (avail.powershell ? "powershell" : "cmd");
  return avail.bash ? "bash" : "sh";
}

function shellSpec(shellName, command, scriptPath) {
  const s = String(shellName || pickDefaultShell()).toLowerCase();
  const cands = SHELL_CANDIDATES[s];
  if (!cands) return { error: "不支持的 shell：" + s + "（pwsh/powershell/cmd/bash/sh）" };
  let exe = null;
  for (const c of cands) { exe = resolveExe(c); if (exe) break; }
  if (!exe) return { error: "这台机器上找不到 " + s + "（试过 " + cands.join(", ") + "）；可用的是：" + Object.keys(availableShells()).join(", ") };
  if (s === "pwsh" || s === "powershell") return { file: exe, args: ["-NoProfile", "-NonInteractive", scriptPath ? "-File" : "-Command", scriptPath || command] };
  if (s === "cmd") return { file: exe, args: ["/d", "/s", "/c", scriptPath || command] };
  return { file: exe, args: scriptPath ? [scriptPath] : ["-lc", command] };
}

/** 大输出的结构化摘要：JSON 给形状，否则给首尾。 */
function summarize(text, maxOutput) {
  const info = { bytes: Buffer.byteLength(text, "utf8"), lines: text ? text.split(/\r\n|\r|\n/).length : 0 };
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const data = JSON.parse(text);
      info.json = shapeOf(data, 3);
    } catch { /* 不是合法 JSON，退回文本摘要 */ }
  }
  return info;
}

function shapeOf(data, depth, seen = 0) {
  if (data === null || typeof data !== "object") return typeof data;
  if (Array.isArray(data)) {
    const head = depth > 0 ? data.slice(0, 2).map((x) => shapeOf(x, depth - 1)) : undefined;
    return { type: "array", length: data.length, sample: head };
  }
  const keys = Object.keys(data);
  const out = { type: "object", keys: keys.slice(0, 40) };
  if (keys.length > 40) out.keysTruncatedTo = 40;
  if (depth > 0) {
    out.sample = {};
    for (const k of keys.slice(0, 6)) out.sample[k] = shapeOf(data[k], depth - 1);
  }
  return out;
}

function spillWrite(base, id, text, suffix) {
  const dir = runsDir(base);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, safeId(id) + (suffix || ".out") + ".log");
  fs.writeFileSync(file, text);
  return file;
}

function headTail(text, headBytes, tailBytes) {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= headBytes + tailBytes) return { text, truncated: false };
  const head = buf.subarray(0, headBytes).toString("utf8");
  const tail = buf.subarray(buf.length - tailBytes).toString("utf8");
  return { text: head + "\n…[省略 " + (buf.length - headBytes - tailBytes) + " 字节]…\n" + tail, truncated: true };
}

export async function shAction(params = {}) {
  const p = params || {};
  const action = String(p.action || "run").toLowerCase();
  const base = baseDir(p.cwd);

  if (action === "list") {
    const dir = runsDir(base);
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return { ok: true, tool: "ultra_sh", runs: [], root: base }; }
    const runs = names.map((n) => {
      let meta = {};
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); } catch { /* 坏文件跳过 */ }
      return { id: meta.id || n.replace(/\.json$/, ""), pid: meta.pid || null, shell: meta.shell, startedAt: meta.startedAt, command: String(meta.command || "").slice(0, 200), logFile: meta.logFile || null, running: alive(meta.pid) };
    }).sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
    return { ok: true, tool: "ultra_sh", action, root: base, count: runs.length, runs };
  }

  if (action === "logs") {
    if (!p.jobId) return { ok: false, tool: "ultra_sh", reason: "logs 需要 jobId" };
    const meta = readMeta(base, p.jobId);
    if (!meta) return { ok: false, tool: "ultra_sh", reason: "找不到作业 " + p.jobId };
    if (!meta.logFile || !fs.existsSync(meta.logFile)) return { ok: true, tool: "ultra_sh", id: meta.id, running: alive(meta.pid), chunk: "", note: "日志文件不存在（可能还没输出）" };
    const stat = fs.statSync(meta.logFile);
    const from = clampInt(p.offset, 0, 0, stat.size);
    const fd = fs.openSync(meta.logFile, "r");
    let chunk = "";
    try {
      const len = Math.min(stat.size - from, clampInt(p.maxBytes, 64 * 1024, 1024, 2 * 1024 * 1024));
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, from);
      chunk = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
    const nextOffset = from + Buffer.byteLength(chunk, "utf8");
    return { ok: true, tool: "ultra_sh", id: meta.id, running: alive(meta.pid), exitCode: meta.exitCode ?? null, bytesTotal: stat.size, offset: from, nextOffset, more: nextOffset < stat.size, chunk };
  }

  if (action === "kill") {
    if (!p.jobId) return { ok: false, tool: "ultra_sh", reason: "kill 需要 jobId" };
    const meta = readMeta(base, p.jobId);
    if (!meta) return { ok: false, tool: "ultra_sh", reason: "找不到作业 " + p.jobId };
    if (!alive(meta.pid)) return { ok: true, tool: "ultra_sh", id: meta.id, killed: false, note: "进程已不在" };
    const res = await killTree(meta.pid);
    meta.killedAt = new Date().toISOString();
    try { fs.writeFileSync(metaFile(base, meta.id), JSON.stringify(meta, null, 2)); } catch { /* 元数据写失败不影响结果 */ }
    return { ok: res.ok, tool: "ultra_sh", id: meta.id, pid: meta.pid, killed: res.ok, reason: res.reason || null };
  }

  if (action === "wait") {
    if (!p.jobId) return { ok: false, tool: "ultra_sh", reason: "wait 需要 jobId" };
    const meta = readMeta(base, p.jobId);
    if (!meta) return { ok: false, tool: "ultra_sh", reason: "找不到作业 " + p.jobId };
    const budget = clampInt(p.timeoutMs, 60000, 100, MAX_TIMEOUT);
    const started = Date.now();
    while (alive(meta.pid) && Date.now() - started < budget) await sleep(200);
    const stillRunning = alive(meta.pid);
    let text = "";
    try { text = fs.readFileSync(meta.logFile, "utf8"); } catch { /* 无日志 */ }
    const capped = headTail(text, 8192, 8192);
    return {
      ok: true, tool: "ultra_sh", id: meta.id, running: stillRunning,
      exitCode: readExit(base, meta.id), waitedMs: Date.now() - started, truncated: capped.truncated,
      output: capped.text, logFile: meta.logFile, summary: summarize(text, DEFAULT_MAX_OUTPUT),
    };
  }

  if (action !== "run") return { ok: false, tool: "ultra_sh", reason: "未知 action：" + action + "（run/list/logs/kill/wait）" };

  const command = p.command === undefined || p.command === null ? "" : String(p.command);
  const script = p.script === undefined || p.script === null ? "" : String(p.script);
  if (!command && !script) return { ok: false, tool: "ultra_sh", reason: "缺少 command 或 script" };
  const shell = String(p.shell || pickDefaultShell()).toLowerCase();
  const probe = shellSpec(shell, command);
  if (!probe || probe.error) {
    return { ok: false, tool: "ultra_sh", reason: probe && probe.error ? probe.error : ("不支持的 shell：" + shell), available: Object.keys(availableShells()) };
  }
  const timeoutMs = clampInt(p.timeoutMs, DEFAULT_TIMEOUT, 1000, MAX_TIMEOUT);
  const maxOutput = clampInt(p.maxOutputBytes, DEFAULT_MAX_OUTPUT, 1024, 16 * 1024 * 1024);
  const id = newId();
  const dir = runsDir(base);
  const logFile = path.join(dir, id + ".log");
  const outLimit = clampInt(p.inlineLimitBytes, 65536, 1024, 4 * 1024 * 1024);

  let scriptPath = null;
  if (script) {
    fs.mkdirSync(dir, { recursive: true });
    const ext = shell === "pwsh" || shell === "powershell" ? ".ps1" : shell === "cmd" ? ".cmd" : ".sh";
    scriptPath = path.join(dir, id + ext);
    fs.writeFileSync(scriptPath, script);
  }
  const spec = shellSpec(shell, command, scriptPath);
  const env = { ...process.env, ...(p.env && typeof p.env === "object" ? p.env : {}) };
  for (const [k, v] of Object.entries(env)) if (v === undefined || v === null) delete env[k];

  fs.mkdirSync(dir, { recursive: true });
  const meta = { id, pid: null, shell, command: (command || "[script " + scriptPath + "]").slice(0, 2000), scriptPath, startedAt: new Date().toISOString(), logFile, cwd: base, background: p.background === true };
  fs.writeFileSync(metaFile(base, id), JSON.stringify(meta, null, 2));

  const child = spawn(spec.file, spec.args, {
    cwd: base,
    env,
    windowsHide: true,
    stdio: p.background === true ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
  });

  // 必须挂 error 监听：spawn 一个不存在的可执行文件时，Node 会以 unhandled 'error' 事件崩掉整个进程
  const spawnErrRef = { value: null };
  child.on("error", (e) => { spawnErrRef.value = String((e && e.message) || e); });

  meta.pid = child.pid;
  fs.writeFileSync(metaFile(base, id), JSON.stringify(meta, null, 2));
  const logFd = fs.openSync(logFile, "a");
  const errFd = fs.openSync(path.join(dir, id + ".err.log"), "a");

  let stdoutBytes = 0;
  let stderrBytes = 0;
  let hitCap = false;

  child.stdout.on("data", (chunk) => {
    stdoutBytes += chunk.length;
    if (stdoutBytes > maxOutput) hitCap = true;
    fs.writeSync(logFd, chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderrBytes += chunk.length;
    fs.writeSync(errFd, chunk);
  });

  if (p.background === true) {
    await sleep(80);
    if (spawnErrRef.value) {
      return { ok: false, tool: "ultra_sh", reason: "启动失败：" + spawnErrRef.value, shell, available: Object.keys(availableShells()) };
    }
    child.unref();
    return {
      ok: true, tool: "ultra_sh", action, background: true, id, pid: child.pid, shell,
      logFile, stderrFile: path.join(dir, id + ".err.log"), scriptPath,
      hint: "用 action:logs + jobId 增量取日志；action:wait 阻塞到退出；action:kill 终止进程树",
    };
  }

  const startedAt = Date.now();
  const outcome = await new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(async () => {
      if (done) return;
      done = true;
      const res = await killTree(child.pid);
      resolve({ timedOut: true, exitCode: null, killReason: res.reason || null });
    }, timeoutMs);
    child.on("error", (e) => { if (done) return; done = true; clearTimeout(timer); resolve({ spawnError: String((e && e.message) || e) }); });
    child.on("close", (code, signal) => { if (done) return; done = true; clearTimeout(timer); resolve({ exitCode: code, signal: signal || null }); });
  });
  const durationMs = Date.now() - startedAt;
  try { fs.closeSync(logFd); } catch { /* 已关 */ }
  try { fs.closeSync(errFd); } catch { /* 已关 */ }

  const fullOut = safeRead(logFile);
  const fullErr = safeRead(path.join(dir, id + ".err.log"));
  const finalOut = fullOut.length > maxOutput ? headTail(fullOut, Math.floor(maxOutput * 0.6), Math.floor(maxOutput * 0.4)) : { text: fullOut, truncated: false };
  const finalErr = fullErr.length > maxOutput ? headTail(fullErr, Math.floor(maxOutput * 0.6), Math.floor(maxOutput * 0.4)) : { text: fullErr, truncated: false };
  const spillOut = (hitCap || finalOut.truncated) ? logFile : null;

  const doneMeta = { ...meta, exitCode: outcome.exitCode ?? null, timedOut: outcome.timedOut === true, finishedAt: new Date().toISOString(), durationMs, stdoutBytes, stderrBytes, spillFile: spillOut };
  try { fs.writeFileSync(metaFile(base, id), JSON.stringify(doneMeta, null, 2)); } catch { /* 结果优先 */ }

  const result = {
    ok: outcome.spawnError ? false : (outcome.exitCode === 0 && !outcome.timedOut),
    tool: "ultra_sh",
    action,
    id,
    shell,
    cwd: base,
    exitCode: outcome.exitCode ?? null,
    signal: outcome.signal || null,
    timedOut: outcome.timedOut === true,
    durationMs,
    stdoutBytes,
    stderrBytes,
    stdout: finalOut.text.slice(0, outLimit),
    stderr: finalErr.text.slice(0, outLimit),
    truncated: finalOut.truncated || finalErr.truncated || hitCap,
    spillFile: spillOut,
    stdoutSummary: summarize(fullOut, maxOutput),
  };
  if (outcome.spawnError) result.reason = "启动失败：" + outcome.spawnError;
  else if (outcome.timedOut) result.reason = "超时 " + timeoutMs + "ms，已终止进程树；长任务请用 background:true";
  else if (outcome.exitCode !== 0) result.reason = "退出码 " + outcome.exitCode;
  if (result.truncated) result.hint = "完整输出在 spillFile；需要更多请 action:logs + offset 增量读";
  return result;
}

function metaFile(base, id) {
  return path.join(runsDir(base), safeId(id) + ".json");
}

function readMeta(base, id) {
  try { return JSON.parse(fs.readFileSync(metaFile(base, id), "utf8")); } catch { return null; }
}

function readExit(base, id) {
  const m = readMeta(base, id);
  return m ? (m.exitCode ?? null) : null;
}

function safeRead(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function killTree(pid) {
  if (!pid) return Promise.resolve({ ok: false, reason: "无 pid" });
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      const proc = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
      let err = "";
      proc.stderr.on("data", (d) => { err += d.toString(); });
      proc.on("close", (code) => resolve({ ok: code === 0, reason: code === 0 ? null : (err.trim() || "taskkill 退出码 " + code) }));
      proc.on("error", (e) => resolve({ ok: false, reason: String((e && e.message) || e) }));
    });
  }
  try { process.kill(-pid, "SIGKILL"); return Promise.resolve({ ok: true }); } catch (e) {
    try { process.kill(pid, "SIGKILL"); return Promise.resolve({ ok: true }); } catch (e2) { return Promise.resolve({ ok: false, reason: String((e2 && e2.message) || e2) }); }
  }
}
