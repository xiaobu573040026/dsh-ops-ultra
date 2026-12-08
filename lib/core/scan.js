// 目录遍历与 glob 匹配：replace / glob / grep 共用一套，避免三个工具对「哪些文件算命中」给出三种答案。
// 默认不跟随符号链接（防环也防越界），默认剪掉点目录与构建产物目录 —— 剪枝发生在匹配之前，这是 OPS 也承认的必要行为。
import fs from "node:fs";
import path from "node:path";

export const SKIP_DIRS = new Set([
  ".git", "node_modules", ".pnpm", "dist", "build", "out", ".next", ".nuxt", ".cache",
  "coverage", "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache", ".idea", ".vs",
  ".gradle", "target", "obj", ".terraform", "$RECYCLE.BIN", "System Volume Information",
]);

const MAX_DEPTH = 32;

export function toPosix(p) {
  return p.split(path.sep).join("/");
}

/** glob → RegExp。支持 **、*、?、[abc]、{a,b}（单层），其余字符按字面量转义。 */
export function globToRegExp(glob) {
  const src = String(glob).replace(/\\/g, "/");
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "*") {
      if (src[i + 1] === "*") {
        // **/ 吞掉任意层目录（含零层），** 单独出现则吞任意字符
        if (src[i + 2] === "/") { out += "(?:.*/)?"; i += 3; continue; }
        out += ".*"; i += 2; continue;
      }
      out += "[^/]*"; i += 1; continue;
    }
    if (c === "?") { out += "[^/]"; i += 1; continue; }
    if (c === "[") {
      const close = src.indexOf("]", i + 1);
      if (close > i) { out += "[" + src.slice(i + 1, close).replace(/^!/, "^") + "]"; i = close + 1; continue; }
    }
    if (c === "{") {
      const close = src.indexOf("}", i + 1);
      if (close > i) {
        const alts = src.slice(i + 1, close).split(",").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        out += "(?:" + alts.join("|") + ")"; i = close + 1; continue;
      }
    }
    out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    i += 1;
  }
  return new RegExp("^" + out + "$", process.platform === "win32" ? "i" : "");
}

/**
 * 编译 glob 列表：include 命中任一 + 不被任何 exclude 命中 = 通过。
 * 不含 / 的 pattern 按 basename 匹配任意层级（比 OPS 的「必须数组且无 include」宽松，但更符合直觉）。
 */
export function compileGlobs(globs) {
  const inc = [];
  const exc = [];
  const list = Array.isArray(globs) ? globs : (globs ? [globs] : []);
  for (const raw of list) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    let g = raw.trim();
    let bucket = inc;
    if (g.startsWith("!")) { bucket = exc; g = g.slice(1); }
    if (!g) continue;
    bucket.push({ source: g, re: globToRegExp(g), basenameOnly: !g.includes("/") && !g.includes("\\") });
  }
  const test = (one, relPosix, base) => {
    if (!one.basenameOnly) return one.re.test(relPosix);
    return one.re.test(base) || one.re.test(relPosix);
  };
  return {
    empty: inc.length === 0 && exc.length === 0,
    globs: list,
    match(relPosix) {
      const base = relPosix.includes("/") ? relPosix.slice(relPosix.lastIndexOf("/") + 1) : relPosix;
      if (exc.some((g) => test(g, relPosix, base))) return false;
      if (inc.length === 0) return true;
      return inc.some((g) => test(g, relPosix, base));
    },
  };
}

/**
 * 从 include glob 里取出「不含通配符的公共目录前缀」。
 * 目的：搜 `projects/x/lib/**\/*.js` 时不该先把整个工作区（这台机器上 3800+ 目录）走一遍。
 * 只有全部 include 模式共享的前缀才算数；排除模式（!）不参与，否则会把该搜的范围裁掉。
 */
function staticPrefix(patterns) {
  const lists = [];
  for (const raw of patterns) {
    if (typeof raw !== "string") continue;
    const g = raw.trim();
    if (!g || g.startsWith("!")) continue;
    const segs = g.replace(/\\/g, "/").split("/");
    const fixed = [];
    for (const s of segs) {
      if (/[*?[{]/.test(s)) break;
      fixed.push(s);
    }
    lists.push(fixed);
  }
  if (!lists.length) return "";
  let common = lists[0].slice();
  for (const l of lists.slice(1)) {
    let i = 0;
    while (i < common.length && i < l.length && common[i] === l[i]) i++;
    common = common.slice(0, i);
  }
  return common.join("/");
}

/**
 * 遍历收集文件。targets 可以是文件或目录（相对 root）。
 * 返回 { files:[{abs,rel,bytes}], dirsVisited, skipped:{dirs,links,unreadable}, truncatedBy }
 */
export function collectFiles(opts = {}) {
  const root = path.resolve(String(opts.root || "."));
  const targets = Array.isArray(opts.targets) && opts.targets.length ? opts.targets.map(String) : ["."];
  const globs = compileGlobs(opts.globs || []);
  const maxFiles = Number.isFinite(Number(opts.maxFiles)) ? Math.trunc(Number(opts.maxFiles)) : 20000;
  const maxDepth = Number.isFinite(Number(opts.maxDepth)) ? Math.trunc(Number(opts.maxDepth)) : MAX_DEPTH;
  const includeHidden = opts.includeHidden === true;
  const includeIgnored = opts.includeIgnored === true;
  const followSymlinks = opts.followSymlinks === true;
  const files = [];
  const skipped = { dirs: 0, links: 0, unreadable: 0 };
  let dirsVisited = 0;
  let truncatedBy = null;

  // 没显式给 targets 时，用 glob 的固定前缀当遍历起点；prefix 本身不是目录就逐级回退
  let startRel = "";
  if (!(Array.isArray(opts.targets) && opts.targets.length)) {
    let cur = staticPrefix(globs.globs || []);
    while (cur) {
      const abs = path.resolve(root, cur);
      try {
        if (fs.statSync(abs).isDirectory()) { startRel = cur; break; }
      } catch { /* 不存在就回退到上一层 */ }
      const cut = cur.lastIndexOf("/");
      cur = cut > 0 ? cur.slice(0, cut) : "";
    }
  }
  const effTargets = startRel ? [startRel] : targets;

  const accept = (abs, rel) => {
    const posix = toPosix(rel);
    if (globs.empty || globs.match(posix)) files.push({ abs, rel: posix, bytes: null });
  };

  const walk = (dir, relBase, depth, seen) => {
    if (truncatedBy) return;
    if (depth > maxDepth) { truncatedBy = "max-depth"; return; }
    dirsVisited++;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { skipped.unreadable++; return; }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = relBase ? path.join(relBase, ent.name) : ent.name;
      if (ent.isSymbolicLink()) {
        skipped.links++;
        if (!followSymlinks) continue;
        let real;
        try { real = fs.realpathSync(abs); } catch { continue; }
        // 跟随链接时用 realpath 防自环：同一真实目录只进一次
        if (seen.has(real)) continue;
        let st;
        try { st = fs.statSync(abs); } catch { skipped.unreadable++; continue; }
        if (st.isDirectory()) { walk(abs, rel, depth + 1, new Set([...seen, real])); continue; }
        accept(abs, rel);
        continue;
      }
      if (ent.isDirectory()) {
        const hidden = ent.name.startsWith(".");
        if (!includeHidden && hidden) { skipped.dirs++; continue; }
        if (!includeIgnored && SKIP_DIRS.has(ent.name)) { skipped.dirs++; continue; }
        walk(abs, rel, depth + 1, seen);
        if (truncatedBy) return;
        continue;
      }
      if (!ent.isFile()) continue;
      if (!includeHidden && ent.name.startsWith(".")) continue;
      accept(abs, rel);
      if (files.length >= maxFiles) { truncatedBy = "max-files"; return; }
    }
  };

  for (const t of effTargets) {
    if (truncatedBy) break;
    const abs = path.resolve(root, t);
    let st;
    try { st = fs.lstatSync(abs); } catch { skipped.unreadable++; continue; }
    if (st.isSymbolicLink() && !followSymlinks) { skipped.links++; continue; }
    if (st.isDirectory()) walk(abs, path.relative(root, abs), 0, new Set([abs]));
    else accept(abs, path.relative(root, abs));
    if (files.length >= maxFiles) { truncatedBy = "max-files"; break; }
  }

  for (const f of files) {
    try { f.bytes = fs.statSync(f.abs).size; } catch { f.bytes = null; }
  }
  return { root, files, dirsVisited, skipped, truncatedBy, startDir: startRel || "." };
}

/**
 * 遍历收集目录（glob 的 kind:"directory" 用）。跳过规则与 collectFiles 一致：
 * 隐藏目录、SKIP_DIRS、符号链接（除非 followSymlinks）。
 * 为什么必须真走一遍目录：空目录里没有任何文件，只靠文件索引推不出来它在。
 */
export function collectDirs(opts = {}) {
  const root = path.resolve(String(opts.root || "."));
  const targets = Array.isArray(opts.targets) && opts.targets.length ? opts.targets.map(String) : ["."];
  const globs = compileGlobs(opts.globs || []);
  const maxDirs = Number.isFinite(Number(opts.maxDirs)) ? Math.trunc(Number(opts.maxDirs)) : 20000;
  const maxDepth = Number.isFinite(Number(opts.maxDepth)) ? Math.trunc(Number(opts.maxDepth)) : MAX_DEPTH;
  const includeHidden = opts.includeHidden === true;
  const includeIgnored = opts.includeIgnored === true;
  const followSymlinks = opts.followSymlinks === true;
  const dirs = [];
  const skipped = { dirs: 0, links: 0, unreadable: 0 };
  let dirsVisited = 0;
  let truncatedBy = null;

  let startRel = "";
  if (!(Array.isArray(opts.targets) && opts.targets.length)) {
    let cur = staticPrefix(globs.globs || []);
    while (cur) {
      const abs = path.resolve(root, cur);
      try {
        if (fs.statSync(abs).isDirectory()) { startRel = cur; break; }
      } catch { /* 不存在就回退到上一层 */ }
      const cut = cur.lastIndexOf("/");
      cur = cut > 0 ? cur.slice(0, cut) : "";
    }
  }
  const effTargets = startRel ? [startRel] : targets;

  const accept = (rel) => {
    const posix = toPosix(rel);
    if (!posix) return;
    if (globs.empty || globs.match(posix)) dirs.push({ abs: path.resolve(root, posix), rel: posix });
  };

  const walk = (dir, relBase, depth, seen) => {
    if (truncatedBy) return;
    if (depth > maxDepth) { truncatedBy = "max-depth"; return; }
    dirsVisited++;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { skipped.unreadable++; return; }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = relBase ? path.join(relBase, ent.name) : ent.name;
      if (ent.isSymbolicLink()) {
        skipped.links++;
        if (!followSymlinks) continue;
        let real;
        try { real = fs.realpathSync(abs); } catch { continue; }
        if (seen.has(real)) continue;
        let st;
        try { st = fs.statSync(abs); } catch { skipped.unreadable++; continue; }
        if (st.isDirectory()) { accept(rel); walk(abs, rel, depth + 1, new Set([...seen, real])); }
        continue;
      }
      if (!ent.isDirectory()) continue;
      if (!includeHidden && ent.name.startsWith(".")) { skipped.dirs++; continue; }
      if (!includeIgnored && SKIP_DIRS.has(ent.name)) { skipped.dirs++; continue; }
      accept(rel);
      walk(abs, rel, depth + 1, seen);
      if (truncatedBy) return;
      if (dirs.length >= maxDirs) { truncatedBy = "max-dirs"; return; }
    }
  };

  for (const t of effTargets) {
    if (truncatedBy) break;
    const abs = path.resolve(root, t);
    let st;
    try { st = fs.lstatSync(abs); } catch { skipped.unreadable++; continue; }
    if (st.isSymbolicLink() && !followSymlinks) { skipped.links++; continue; }
    if (st.isDirectory()) walk(abs, path.relative(root, abs), 0, new Set([abs]));
    if (dirs.length >= maxDirs) { truncatedBy = "max-dirs"; break; }
  }

  return { root, dirs, dirsVisited, skipped, truncatedBy, startDir: startRel || "." };
}

/** 严格 UTF-8 读文本；失败返回 {ok:false, reason}。 */
export function readTextStrict(abs, maxBytes) {
  let buf;
  try { buf = fs.readFileSync(abs); } catch (e) { return { ok: false, reason: "读取失败：" + String((e && e.message) || e) }; }
  if (maxBytes && buf.length > maxBytes) return { ok: false, reason: "超过单文件上限 " + maxBytes + " 字节（实际 " + buf.length + "）", bytes: buf.length };
  if (buf.subarray(0, 8192).includes(0)) return { ok: false, reason: "疑似二进制（含 NUL 字节）", bytes: buf.length };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return { ok: true, text, bytes: buf.length };
  } catch {
    return { ok: false, reason: "不是严格 UTF-8", bytes: buf.length };
  }
}

/** 原子写：临时文件 + rename。同目录 rename 在 NTFS 上是原子的，不会留下半截文件。 */
export function atomicWrite(abs, data) {
  const tmp = abs + ".ops-ultra-tmp-" + process.pid + "-" + Date.now().toString(36);
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, abs);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不影响主错误 */ }
    throw e;
  }
}
