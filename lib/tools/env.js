// 环境与 PATH 诊断：回答「为什么这个进程找不到某条命令」。
// 本机实测过宿主进程与 shell 的 PATH 不同：同一条 rg 在 shell 里可见、在插件进程里 missing。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentBase } from "../core/paths.js";

const WIN = process.platform === "win32";
const EXTS = WIN ? ["", ".exe", ".cmd", ".bat", ".com", ".ps1"] : [""];
const PATH_KEYS = WIN ? ["PATH", "Path", "path"] : ["PATH"];
const KEY_ENV = [
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "COMSPEC", "SHELL",
  "TERM", "LANG", "LC_ALL", "NODE_ENV", "PATHEXT", "PWD", "MSYSTEM",
];

function readEnvPath() {
  for (const k of PATH_KEYS) {
    const v = process.env[k];
    if (typeof v === "string" && v.trim() !== "") return { key: k, value: v };
  }
  return { key: null, value: "" };
}

function splitPath(value) {
  // Windows 的 PATH 只有分号，但目录名里可能有冒号（C:），所以不能复用 path.delimiter 的猜测
  const sep = WIN ? ";" : ":";
  return String(value || "").split(sep).map((s) => s.trim().replace(/^"|"$/g, "")).filter((s) => s !== "");
}

function dirInfo(dir) {
  let exists = false;
  let count = 0;
  let error = null;
  let isDirectory = false;
  try {
    const st = fs.statSync(dir);
    isDirectory = st.isDirectory();
    if (!isDirectory) return { dir, exists: false, isDirectory: false, count: 0, error: "不是目录" };
    exists = true;
    const entries = fs.readdirSync(dir);
    if (WIN) {
      for (const e of entries) {
        const lower = e.toLowerCase();
        if (lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat") || lower.endsWith(".com")) count += 1;
      }
    } else {
      count = entries.length;
    }
  } catch (e) {
    error = String((e && e.code) || e);
  }
  return { dir, exists, isDirectory, count, error };
}

function findCommand(name, dirs, limit) {
  const want = String(name || "").trim();
  if (want === "") return { name: want, found: [], scanned: 0 };
  const stem = want.replace(/\.(exe|cmd|bat|com|ps1)$/i, "");
  const found = [];
  const seen = new Set();
  const scan = (dir) => {
    for (const ext of EXTS) {
      const cand = path.join(dir, stem + ext);
      const key = cand.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const st = fs.statSync(cand);
        if (st.isFile() && found.length < limit) found.push({ path: cand, dir, bytes: st.size });
      } catch { /* 不存在就跳过 */ }
    }
  };
  // 自身进程所在目录也算候选：命令跑起来时它的目录不必然出现在 PATH 里
  scan(path.dirname(process.execPath));
  for (const dir of dirs) scan(dir);
  return { name: want, found, scanned: dirs.length + 1 };
}

function diskOf(dir) {
  try {
    const st = fs.statfsSync(dir);
    const block = Number(st.bsize) || 0;
    const total = block * Number(st.blocks || 0);
    const free = block * Number(st.bavail || 0);
    return {
      ok: true,
      totalBytes: total,
      freeBytes: free,
      usedPercent: total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : null,
    };
  } catch (e) {
    return { ok: false, reason: String((e && e.code) || e) };
  }
}

export function envAction(params) {
  const p = params || {};
  const limit = Math.min(200, Math.max(4, Math.trunc(Number(p.limit) || 80)));
  const base = currentBase();
  const { key, value } = readEnvPath();
  const dirs = splitPath(value);
  const pathDirs = dirs.slice(0, limit).map(dirInfo);

  const names = Array.isArray(p.probe) && p.probe.length ? p.probe.map(String) : ["node", "git", "rg"];
  const probes = names.slice(0, 20).map((n) => findCommand(n, dirs, 4));

  const envs = {};
  for (const k of KEY_ENV) {
    const v = process.env[k];
    if (typeof v === "string" && v !== "") envs[k] = v;
  }

  return {
    ok: true,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    pid: process.pid,
    cwd: process.cwd(),
    baseDir: base,
    pathKey: key,
    pathSep: WIN ? ";" : ":",
    pathEntries: dirs.length,
    pathDirsReturned: pathDirs.length,
    pathDirs,
    probes,
    envs,
    homedir: os.homedir(),
    tmpdir: os.tmpdir(),
    disk: diskOf(base),
    warning: dirs.length === 0 ? "PATH 为空：所有命令都只能靠绝对路径调用" : null,
  };
}
