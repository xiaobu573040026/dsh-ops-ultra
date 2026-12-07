// 环境与 PATH 诊断：回答「为什么这个进程找不到某条命令」。
// 本机实测过宿主进程与 shell 的 PATH 不同：同一条 rg 在 shell 里可见、在插件进程里 missing。
//
// 性能取舍：20 个 probe × 200 条 PATH × 6 个扩展名 = 24000 次 stat，单次调用要数秒。
// 改为「每个目录 readdir 一次建共享索引」，probe 只在索引里查名字，命中后才 stat 取大小。
// 目录条目计数用 opendir 流式读到上限即停，不把 System32 的几千项全读进内存。
//
// 索引覆盖全部 PATH 段，与 limit 无关：limit 只裁 pathDirs 的输出条数。
// 索引若跟着 limit 一起被裁，被裁掉那几段里的命令就会被报成 missing ——
// 调用方会据此得出「没装这个命令」的错误结论，这是本工具最危险的失败模式。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { currentBase } from "../core/paths.js";

const WIN = process.platform === "win32";
const DIR_COUNT_CAP = 2000;
// 同名候选上限：8 个足以区分多套工具链的第一顺位，又能避免 /usr/bin 这类目录把内存吃满。
// 到上限之后必须把 truncated 上报：静默丢弃会让排在第 9 位的真实命令变成「不存在」。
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

// 大小写：只有 Windows 的文件系统不区分大小写。POSIX 上把 Node 与 node 合成一个键，
// 会让「只装了 Node、没装 node」的机器把 probe:["node"] 报成 found，随后执行必然 ENOENT。
const CASE_INSENSITIVE = WIN;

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
  const out = String(s).replace(/%([^%]+)%/g, (m, name) => {
    const v = process.env[name];
    return typeof v === "string" ? v : m;
  });
  // $VAR 是 POSIX shell 的语义。Windows 的 PATH 段里 $ 是字面字符
  // （C:\$Recycle.Bin、C:\Windows\$PatchCache$），照 shell 展开会把这些目录
  // 改成一个不存在的路径，于是「这个目录不存在」这种结论就是错的。
  if (WIN) return out;
  return out.replace(EXPAND_RE, (m, a, b) => {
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

/** 索引键：Windows 上折叠大小写，POSIX 上原名精确匹配（见 CASE_INSENSITIVE 的注释）。 */
function indexKey(name) {
  const s = String(name);
  return CASE_INSENSITIVE ? s.toLowerCase() : s;
}

/**
 * 以 \\ 或 // 开头的路径一律当网络路径（Windows UNC、POSIX //host）。
 * 判据必须在 resolve 之前用：path.resolve 会规范化前导双斜杠，
 * 等解析完再判就已经认不出来了。
 */
function isNetworkPath(p) {
  return /^[\\/]{2}/.test(String(p || ""));
}

/**
 * PATH 段归一化。相对段（"."、"bin"、".\bin"）必须以 currentBase() 为基准解析：
 * 原实现直接 path.join 出相对路径，statSync 会按插件进程的 cwd 解析 ——
 * 那个 cwd 是 DSH profile 目录，不是用户工作区，结果既找不到命令、
 * 返回的 found[].path 还是无法复制的相对路径。
 * 网络段不 resolve 也不访问：断开的 SMB 上任何同步 stat/readdir 都会把事件循环
 * 卡到协议超时（数秒到数十秒），整条工具链一起失去响应。
 */
function normalizeDir(dir, base) {
  const s = String(dir || "");
  if (s === "") return null;
  if (isNetworkPath(s)) return { dir: s, network: true };
  return { dir: path.resolve(base, s), network: false };
}

/** 目录是否存在 + 里面有多少可执行文件；条目数到上限即停。 */
function dirInfo(entry) {
  const dir = entry.dir;
  // 网络路径连 stat 都不做：这里返回「跳过」比返回「不存在」诚实，也保证调用不阻塞。
  if (entry.network) {
    return { dir, exists: false, isDirectory: false, count: 0, capped: false, error: "unc-network", skipped: true };
  }
  let exists = false;
  let count = 0;
  let capped = false;
  let error = null;
  let isDirectory = false;
  try {
    const st = fs.statSync(dir);
    isDirectory = st.isDirectory();
    if (!isDirectory) return { dir, exists: false, isDirectory: false, count: 0, capped: false, error: "不是目录", skipped: false };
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
  return { dir, exists, isDirectory, count, capped, error, skipped: false };
}

/**
 * 每个目录 readdir 一次建共享索引：索引键 → 候选绝对路径。
 * 返回体带三样东西，因为「索引本身不全」必须能被调用方看见：
 * - index：查询用；
 * - skipped：没参与建索引的目录（网络路径、读不了的目录）；
 * - truncated：同名候选撞到 INDEX_HITS_PER_NAME 上限的键。
 */
function buildIndex(entries) {
  const index = new Map();
  const skipped = [];
  const truncated = new Set();
  const indexed = [];
  const seenDirs = new Set();
  for (const entry of entries) {
    const dir = entry.dir;
    if (entry.network) {
      skipped.push({ dir, reason: "unc-network" });
      continue;
    }
    // PATH 里重复段很常见（多套环境叠加），重复读一次既浪费，又会让 8 个候选名额被同一批文件占满。
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      // 记录而不是 continue：目录读不了意味着这一段完全没进索引，
      // 只体现在 pathDirs[].error 里会让 probe 的空结果看起来像「没装」。
      skipped.push({ dir, reason: String((e && e.code) || e) });
      continue;
    }
    indexed.push(dir);
    for (const name of names) {
      const key = indexKey(name);
      let arr = index.get(key);
      if (!arr) { arr = []; index.set(key, arr); }
      if (arr.length < INDEX_HITS_PER_NAME) arr.push({ dir, path: path.join(dir, name) });
      else truncated.add(key);
    }
  }
  return { index, skipped, truncated, indexed };
}

/**
 * 单个候选文件能否当命令用。
 * POSIX 上「存在」不等于「可执行」：0644 的脚本 stat 成功但 execve 直接 EACCES，
 * 报进 found 就是谎报，调用方会以为命令可用。
 */
function fileCandidate(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return { ok: false, reason: "not-file" };
    if (!WIN && (st.mode & 0o111) === 0) return { ok: false, reason: "not-executable" };
    return { ok: true, bytes: st.size };
  } catch (e) {
    return { ok: false, reason: String((e && e.code) || e) };
  }
}

function findCommand(name, built, scanned) {
  const want = String(name || "").trim();
  if (want === "") return { name: want, found: [], scanned: 0, truncated: false, skipped: [], reason: null };
  // 传绝对路径时不要拼 PATH：拼出来的怪路径会让存在的命令被报 missing
  if (path.isAbsolute(want)) {
    const base = { name: want, found: [], scanned: 0, absolute: true, truncated: false, skipped: [], reason: null };
    // 绝对路径也可能是 UNC：同样不访问，只说明跳过原因
    if (isNetworkPath(want)) {
      base.skipped.push({ path: want, reason: "unc-network" });
      base.reason = "unc-network";
      return base;
    }
    const cand = fileCandidate(want);
    if (cand.ok) base.found.push({ path: want, dir: path.dirname(want), bytes: cand.bytes });
    else {
      base.skipped.push({ path: want, reason: cand.reason });
      base.reason = cand.reason;
    }
    return base;
  }
  const stem = want.replace(/\.(exe|cmd|bat|com|ps1)$/i, "");
  const found = [];
  const skipped = [];
  const seen = new Set();
  let truncated = false;
  for (const ext of EXTS) {
    const key = indexKey(stem + ext);
    // 该名字的候选多于上限时只能查前 8 个，必须让调用方知道结果可能不全
    if (built.truncated.has(key)) truncated = true;
    const hits = built.index.get(key);
    if (!hits) continue;
    for (const hit of hits) {
      if (seen.has(hit.path)) continue;
      seen.add(hit.path);
      const cand = fileCandidate(hit.path);
      if (cand.ok) found.push({ path: hit.path, dir: hit.dir, bytes: cand.bytes });
      else skipped.push({ path: hit.path, reason: cand.reason });
    }
  }
  // found 为空时给一个单值原因，省得调用方为了「为什么没找到」再翻一遍 skipped
  const reason = found.length === 0 && skipped.length ? skipped[0].reason : null;
  return { name: want, found, scanned, truncated, skipped, reason };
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
  const entries = splitPath(value).map((d) => normalizeDir(d, base)).filter((e) => e !== null);
  // limit 只影响「返回多少条 PATH 目录」；索引用完整 entries（见文件头注释）
  const pathDirs = entries.slice(0, limit).map(dirInfo);

  const names = Array.isArray(p.probe) && p.probe.length ? p.probe.map(String) : ["node", "git", "rg"];
  // 自身进程所在目录也算候选：命令跑起来时它的目录不必然出现在 PATH 里
  const execDir = path.dirname(process.execPath);
  const candidates = [normalizeDir(execDir, base), ...entries].filter((e) => e !== null);
  const built = buildIndex(candidates);
  const probes = names.slice(0, 20).map((n) => findCommand(n, built, built.indexed.length));

  // 未参与建索引的目录清单；空数组才代表「全部 PATH 段都进了索引」。
  // 单独给一份是因为 indexSkipped 带原因、用它做「有没有漏」的布尔判断太啰嗦。
  const notIndexedDirs = [...new Set(built.skipped.map((s) => s.dir))];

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
    pathEntries: entries.length,
    pathDirsReturned: pathDirs.length,
    pathIndexed: built.indexed.length,
    notIndexedDirs,
    indexSkipped: built.skipped,
    // 索引里候选超过上限的名字（Windows 上是小写形式）；空数组表示没有任何名字被截断
    truncatedNames: [...built.truncated].sort(),
    pathDirs,
    probes,
    envs,
    envPaths,
    homedir: os.homedir(),
    tmpdir: os.tmpdir(),
    disk: diskOf(base),
    warning: entries.length === 0 ? "PATH 为空：所有命令都只能靠绝对路径调用" : null,
  };
}
