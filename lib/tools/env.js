// 环境与 PATH 诊断：回答「为什么这个进程找不到某条命令」。
// 本机实测过宿主进程与 shell 的 PATH 不同：同一条 rg 在 shell 里可见、在插件进程里 missing。
//
// 性能取舍：20 个 probe × 200 条 PATH × 6 个扩展名 = 24000 次 stat，单次调用要数秒。
// 改为「每个目录 readdir 一次建共享索引」，probe 只在索引里查名字，命中后才 stat 取大小。
// 目录条目计数用 opendir 流式读到上限即停，不把 System32 的几千项全读进内存。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentBase } from "../core/paths.js";

const WIN = process.platform === "win32";
const DIR_COUNT_CAP = 2000;
const INDEX_HITS_PER_NAME = 8;
// 变量展开：支持 %NAME%（Windows）与 $NAME / 花括号形式（POSIX），PATH 里确实会出现。
const EXPAND_RE = new RegExp("\\$\\{([^}]+)\\}|\\$([A-Za-z_][A-Za-z0-9_]*)", "g");

// 用 PATHEXT 而不是硬编码：用户自定义扩展名也要能找到；.ps1 默认不在 PATHEXT 里，
// 把它当命令报「找到了」是误导（直接调用会失败）。
const PATHEXT = WIN
  ? String(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter((s) => s.trim() !== "").map((s) => s.trim().toLowerCase())
  : [];
const EXTS = WIN ? ["", ...PATHEXT] : [""];
const WIN_EXEC_EXT = new Set(PATHEXT.length ? PATHEXT : [".exe", ".cmd", ".bat", ".com"]);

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

function expandEnv(s) {
  return String(s).replace(/%([^%]+)%/g, (m, name) => {
    const v = process.env[name];
    return typeof v === "string" ? v : m;
  }).replace(EXPAND_RE, (m, a, b) => {
    const name = a || b;
    const v = process.env[name];
    return typeof v === "string" ? v : m;
  });
}

/**
 * 拆 PATH。带引号的段保留引号内的原文（含尾随空格），不带引号的才 trim：
 * 直接 trim 会破坏合法的 "C:\Program Files\x " 这类目录名。
 */
function splitPath(value) {
  const sep = WIN ? ";" : ":";
  const raw = String(value || "").split(sep);
  const out = [];
  for (const item of raw) {
    let s = item;
    const quoted = s.match(/^\s*"(.*)"\s*$/);
    if (quoted) s = quoted[1];
    else s = s.trim();
    if (s === "") continue;
    out.push(expandEnv(s));
  }
  return out;
}

function isExecName(name) {
  if (!WIN) return true;
  const ext = path.extname(name).toLowerCase();
  return WIN_EXEC_EXT.has(ext);
}

/** 目录是否存在 + 里面有多少可执行文件；条目数到上限即停。 */
function dirInfo(dir) {
  let exists = false;
  let count = 0;
  let capped = false;
  let error = null;
  let isDirectory = false;
  try {
    const st = fs.statSync(dir);
    isDirectory = st.isDirectory();
    if (!isDirectory) return { dir, exists: false, isDirectory: false, count: 0, capped: false, error: "不是目录" };
    exists = true;
    let dh;
    try {
      dh = fs.opendirSync(dir);
      let seen = 0;
      let ent;
      while ((ent = dh.readSync()) !== null) {
        seen += 1;
        if (isExecName(ent.name)) count += 1;
        if (seen >= DIR_COUNT_CAP) { capped = true; break; }
      }
    } finally {
      try { if (dh) dh.closeSync(); } catch { /* 已关闭 */ }
    }
  } catch (e) {
    error = String((e && e.code) || e);
  }
  return { dir, exists, isDirectory, count, capped, error };
}

/** 每个目录 readdir 一次建共享索引：小写文件名 → 候选绝对路径。 */
function buildIndex(dirs) {
  const map = new Map();
  for (const dir of dirs) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const name of entries) {
      const key = name.toLowerCase();
      let arr = map.get(key);
      if (!arr) { arr = []; map.set(key, arr); }
      if (arr.length < INDEX_HITS_PER_NAME) arr.push({ dir, path: path.join(dir, name) });
    }
  }
  return map;
}

function findCommand(name, index, scanned) {
  const want = String(name || "").trim();
  if (want === "") return { name: want, found: [], scanned: 0 };
  // 传绝对路径时不要拼 PATH：拼出来的怪路径会让存在的命令被报 missing
  if (path.isAbsolute(want)) {
    try {
      const st = fs.statSync(want);
      if (st.isFile()) return { name: want, found: [{ path: want, dir: path.dirname(want), bytes: st.size }], scanned: 0, absolute: true };
    } catch { /* 落到下面的按名查找 */ }
    return { name: want, found: [], scanned: 0, absolute: true };
  }
  const stem = want.replace(/\.(exe|cmd|bat|com|ps1)$/i, "");
  const found = [];
  const seen = new Set();
  for (const ext of EXTS) {
    const hits = index.get((stem + ext).toLowerCase());
    if (!hits) continue;
    for (const hit of hits) {
      if (seen.has(hit.path)) continue;
      seen.add(hit.path);
      try {
        const st = fs.statSync(hit.path);
        if (st.isFile()) found.push({ path: hit.path, dir: hit.dir, bytes: st.size });
      } catch { /* 索引后可能被删 */ }
    }
  }
  return { name: want, found, scanned };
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

/** 敏感路径默认只回「有没有设」，全路径要 verbose:true 才给。 */
function envSummary(verbose) {
  const out = {};
  const full = {};
  for (const k of KEY_ENV) {
    const v = process.env[k];
    if (typeof v !== "string" || v === "") continue;
    out[k] = { set: true, chars: v.length };
    full[k] = v;
  }
  return verbose ? { envs: out, envPaths: full } : { envs: out, envPaths: null };
}

export function envAction(params) {
  const p = params || {};
  const limit = Math.min(200, Math.max(4, Math.trunc(Number(p.limit) || 80)));
  const base = currentBase();
  const { key, value } = readEnvPath();
  const dirs = splitPath(value);
  const pathDirs = dirs.slice(0, limit).map(dirInfo);

  const names = Array.isArray(p.probe) && p.probe.length ? p.probe.map(String) : ["node", "git", "rg"];
  // 自身进程所在目录也算候选：命令跑起来时它的目录不必然出现在 PATH 里
  const indexed = [path.dirname(process.execPath), ...dirs.slice(0, limit)];
  const index = names.length ? buildIndex(indexed) : new Map();
  const probes = names.slice(0, 20).map((n) => findCommand(n, index, indexed.length));

  const { envs, envPaths } = envSummary(p.verbose === true);
  return {
    ok: true,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    pid: process.pid,
    // cwd 是插件进程自己的目录（通常是 DSH profile），不是用户工作区；两者并存极易看错，故双写
    processCwd: process.cwd(),
    cwd: process.cwd(),
    baseDir: base,
    pathKey: key,
    pathSep: WIN ? ";" : ":",
    pathEntries: dirs.length,
    pathDirsReturned: pathDirs.length,
    pathIndexed: indexed.length,
    pathDirs,
    probes,
    envs,
    envPaths,
    homedir: os.homedir(),
    tmpdir: os.tmpdir(),
    disk: diskOf(base),
    warning: dirs.length === 0 ? "PATH 为空：所有命令都只能靠绝对路径调用" : null,
  };
}
