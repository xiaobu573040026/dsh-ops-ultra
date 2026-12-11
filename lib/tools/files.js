// 文件读取与比较：批量多文件读、元数据、文本 diff。
// 这三件事 OPS 有（ops_read_files / ops_stat / ops_diff），但 OPS 只认 UTF-8；
// 中文环境里 GBK/GB18030 与无 BOM 的 UTF-16 才是常态，所以这里统一做编码探测并把结果如实报出来。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { currentBase } from "../core/paths.js";
import { atomicWrite } from "../core/scan.js";
import { record } from "../core/audit.js";

const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 10000;
const DEFAULT_TOTAL_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 32;
const MAX_HEX_BYTES = 64 * 1024;

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

/** 单个值的短哈希：用于 revision（内容变了它一定变）。 */
function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * 同步分块 SHA-256：内存恒定，不把整个文件读进堆。
 * OPS 的 stat/copy/move/remove 对大文件就是流式哈希；这里对齐 —— 在 Electron 主进程里
 * 整读一个几百 MB 的文件是直接把调用者顶到堆上限。
 */
export function sha256FileSync(abs, chunkBytes = 1 << 20) {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(abs, "r");
  try {
    const buf = Buffer.allocUnsafe(chunkBytes);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, chunkBytes, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    try { fs.closeSync(fd); } catch { /* 关闭失败不影响摘要 */ }
  }
  return h.digest("hex");
}

function looksUtf16le(buf) {
  // 无 BOM 的 UTF-16LE：ASCII 高位为 0，偶数位大量 0x00；中文则是成对的高字节非 0
  const n = Math.min(buf.length - (buf.length % 2), 4096);
  if (n < 4) return false;
  let zeroHigh = 0;
  for (let i = 1; i < n; i += 2) if (buf[i] === 0) zeroHigh++;
  return zeroHigh / (n / 2) > 0.6;
}

/**
 * 解码字节：BOM → 严格 UTF-8 → GB18030 →（无 BOM 的）UTF-16LE。
 * 顺序不能反：GBK 的字节序列几乎总能被 UTF-16 解成一堆汉字，先试 UTF-16 会把 UTF-8 文件解坏。
 */
export function decodeBytes(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { ok: true, text: buf.subarray(3).toString("utf8"), encoding: "utf8", bom: true, note: "UTF-8 BOM 已剥离" };
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { ok: true, text: buf.subarray(2).toString("utf16le"), encoding: "utf16le", bom: true, note: null };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = Buffer.from(buf.subarray(2));
    body.swap16();
    return { ok: true, text: body.toString("utf16le"), encoding: "utf16be", bom: true, note: null };
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "utf8", bom: false, note: null };
  } catch { /* 不是 UTF-8，继续试 */ }
  if (buf.subarray(0, 8192).includes(0)) {
    if (looksUtf16le(buf)) {
      return { ok: true, text: buf.subarray(0, buf.length - (buf.length % 2)).toString("utf16le"), encoding: "utf16le", bom: false, note: "无 BOM 的 UTF-16LE（按高位零字节比例推断）" };
    }
    return { ok: false, text: null, encoding: "binary", bom: false, note: "疑似二进制（前 8KB 含 NUL 字节且不像 UTF-16）" };
  }
  try {
    return { ok: true, text: new TextDecoder("gb18030").decode(buf), encoding: "gb18030", bom: false, note: "不是合法 UTF-8，按 GB18030 解码；写回前请先确认编码" };
  } catch {
    return { ok: false, text: null, encoding: "unknown", bom: false, note: "既不是 UTF-8 也不是 GB18030，无法安全解码" };
  }
}

function splitLines(text) {
  // \r\n / \n / \r 都算换行；返回值不带行尾符，行尾统计另给
  const raw = String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = raw.split("\n");
  // 末尾换行会多出一个空串：它不是一行内容，但需要记住文件是否以换行结尾
  const endsWithNewline = raw.endsWith("\n");
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

function eolOf(text) {
  const s = String(text ?? "");
  const crlf = (s.match(/\r\n/g) || []).length;
  const lf = (s.match(/(?<!\r)\n/g) || []).length;
  const cr = (s.match(/\r(?!\n)/g) || []).length;
  if (crlf && !lf && !cr) return "crlf";
  if (lf && !crlf && !cr) return "lf";
  if (cr && !crlf && !lf) return "cr";
  if (!crlf && !lf && !cr) return "none";
  return "mixed";
}

function hexView(buf, offsetBytes, maxBytes) {
  const start = Math.max(0, offsetBytes);
  const end = Math.min(buf.length, start + maxBytes);
  const rows = [];
  for (let i = start; i < end; i += 16) {
    const chunk = buf.subarray(i, Math.min(i + 16, end));
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(chunk, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
    rows.push(String(i).padStart(8, "0") + "  " + hex.padEnd(47, " ") + "  |" + ascii + "|");
  }
  return { rows, start, end, total: buf.length, truncated: end < buf.length };
}

function readOne(entry, root, budget) {
  const spec = typeof entry === "string" ? { path: entry } : (entry || {});
  const rel = String(spec.path || spec.file || "");
  if (!rel) return { ok: false, path: "", reason: "缺少 path" };
  const abs = path.resolve(root, rel);
  let st;
  try { st = fs.statSync(abs); } catch (e) {
    return { ok: false, path: rel, abs, reason: e && e.code === "ENOENT" ? "文件不存在" : String((e && e.message) || e) };
  }
  if (st.isDirectory()) return { ok: false, path: rel, abs, reason: "是目录；目录请用 ultra_glob 列文件" };
  if (!st.isFile()) return { ok: false, path: rel, abs, reason: "不是普通文件" };
  let buf;
  try { buf = fs.readFileSync(abs); } catch (e) {
    return { ok: false, path: rel, abs, reason: "读取失败：" + String((e && e.message) || e) };
  }
  const revision = sha256(buf).slice(0, 16);
  const view = String(spec.view || "text").toLowerCase();
  if (view === "hex") {
    const off = clampInt(spec.offset, 0, 0, buf.length);
    // limit 语义与文本视图一致：读多少「行」。hex 视图下 1 行 = 16 字节。
    const rowsWanted = clampInt(spec.limit, 16, 1, Math.floor(MAX_HEX_BYTES / 16));
    const h = hexView(buf, off, rowsWanted * 16);
    return {
      ok: true, path: rel, abs, bytes: buf.length, encoding: "raw", revision,
      view: "hex", offset: h.start, returned: h.rows.length,
      nextOffset: h.truncated ? h.end : null,
      truncated: h.truncated, lines: h.rows,
    };
  }
  const dec = decodeBytes(buf);
  if (!dec.ok) return { ok: false, path: rel, abs, bytes: buf.length, encoding: dec.encoding, revision, reason: dec.note };
  const { lines, endsWithNewline } = splitLines(dec.text);
  const offset = clampInt(spec.offset, 1, 1, Math.max(1, lines.length));
  const limit = clampInt(spec.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const from = offset - 1;
  const picked = [];
  let used = 0;
  let stoppedByBudget = false;
  for (let i = from; i < Math.min(lines.length, from + limit); i++) {
    const line = lines[i];
    const cost = line.length + 12;
    if (budget.left > 0 && used + cost > budget.left) { stoppedByBudget = true; break; }
    used += cost;
    picked.push(String(i + 1).padStart(6, " ") + "→ " + line);
  }
  budget.left -= used;
  const nextOffset = from + picked.length < lines.length ? from + picked.length + 1 : null;
  return {
    ok: true, path: rel, abs, bytes: buf.length, encoding: dec.encoding, bom: dec.bom,
    revision, eol: eolOf(dec.text), totalLines: lines.length, endsWithNewline,
    offset, returned: picked.length, nextOffset,
    truncated: nextOffset !== null,
    truncatedBy: stoppedByBudget ? "total-budget" : (nextOffset !== null ? "limit" : null),
    lines: picked,
    note: dec.note,
  };
}

/** ultra_files：1-32 个文件一次读回，每个文件独立 offset/limit，带总字节预算。 */
export function filesAction(params = {}) {
  const p = params || {};
  const root = baseDir(p.cwd);
  const list = Array.isArray(p.files) ? p.files : (p.path ? [p.path] : []);
  if (!list.length) return { ok: false, reason: "缺少 files（数组，1-32 项）或 path", files: [] };
  if (list.length > MAX_FILES) return { ok: false, reason: "一次最多读 " + MAX_FILES + " 个文件，收到 " + list.length + " 个；请分批", files: [] };
  const totalBytes = clampInt(p.maxTotalBytes, DEFAULT_TOTAL_BYTES, 1024, MAX_TOTAL_BYTES);
  const budget = { left: totalBytes };
  const results = [];
  let okCount = 0;
  let bytes = 0;
  for (const entry of list) {
    if (budget.left <= 0) {
      const rel = typeof entry === "string" ? entry : String((entry && (entry.path || entry.file)) || "");
      results.push({ ok: false, path: rel, reason: "总输出预算（" + totalBytes + " 字符）已用完，本文件未读；缩小 limit 或分批" });
      continue;
    }
    const r = readOne(entry, root, budget);
    if (r.ok) { okCount++; bytes += r.bytes || 0; }
    results.push(r);
  }
  return {
    ok: okCount > 0,
    root,
    requested: list.length,
    read: okCount,
    failed: results.length - okCount,
    totalBytes: bytes,
    budgetChars: totalBytes,
    budgetLeft: Math.max(0, budget.left),
    files: results,
    hint: okCount < list.length ? "逐项看 files[].reason；单个失败不会影响其他文件" : null,
  };
}

function modeString(mode) {
  const m = Number(mode) || 0;
  const rwx = (shift) => {
    const bits = (m >> shift) & 7;
    return (bits & 4 ? "r" : "-") + (bits & 2 ? "w" : "-") + (bits & 1 ? "x" : "-");
  };
  return rwx(6) + rwx(3) + rwx(0);
}

/** ultra_stat：批量元数据，符号链接报出真实目标，不跟随（lstat 语义）。 */
export function statAction(params = {}) {
  const p = params || {};
  const root = baseDir(p.cwd);
  const list = Array.isArray(p.paths) ? p.paths : (p.path ? [p.path] : []);
  if (!list.length) return { ok: false, reason: "缺少 paths（数组）或 path", entries: [] };
  if (list.length > 64) return { ok: false, reason: "一次最多 64 个路径", entries: [] };
  const wantHash = p.hash === true;
  const entries = [];
  for (const item of list) {
    const rel = String(item || "");
    const abs = path.resolve(root, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch (e) {
      entries.push({ path: rel, abs, ok: false, exists: false, reason: e && e.code === "ENOENT" ? "不存在" : String((e && e.message) || e) });
      continue;
    }
    const row = {
      path: rel, abs, ok: true, exists: true,
      type: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : st.isFIFO() ? "fifo" : st.isSocket() ? "socket" : "other",
      bytes: st.size,
      modifiedMs: Math.trunc(st.mtimeMs),
      changedMs: Math.trunc(st.ctimeMs),
      mode: modeString(st.mode),
      modeOctal: "0" + (st.mode & 0o777).toString(8),
      readOnly: (st.mode & 0o200) === 0,
      isLink: st.isSymbolicLink(),
    };
    if (st.isSymbolicLink()) {
      try { row.linkTarget = fs.readlinkSync(abs); } catch { row.linkTarget = null; }
      try {
        const real = fs.statSync(abs);
        row.targetType = real.isDirectory() ? "dir" : real.isFile() ? "file" : "other";
        row.targetBytes = real.size;
      } catch { row.brokenLink = true; }
    }
    if (wantHash && st.isFile()) {
      try {
        row.sha256 = sha256FileSync(abs);
        row.hash = row.sha256;
      } catch (e) { row.hashError = String((e && e.message) || e); }
    }
    entries.push(row);
  }
  return { ok: entries.some((e) => e.ok), root, count: entries.length, found: entries.filter((e) => e.ok).length, entries };
}

function normalLine(line, opts) {
  let s = String(line);
  if (opts.ignoreCR) s = s.replace(/\r$/, "");
  if (opts.ignoreWhitespace) s = s.replace(/\s+/g, " ").trim();
  if (opts.ignoreCase) s = s.toLowerCase();
  return s;
}

/**
 * 行级 LCS。为了不让 5 万行文件把内存吃穿：
 * 先裁掉公共前后缀，中间段小于 4M 单元才做完整 DP，否则退化为逐行比较并标 approximate。
 */
function diffLines(a, b, opts) {
  const na = a.map((x) => normalLine(x, opts));
  const nb = b.map((x) => normalLine(x, opts));
  let pre = 0;
  while (pre < na.length && pre < nb.length && na[pre] === nb[pre]) pre++;
  let suf = 0;
  while (suf < na.length - pre && suf < nb.length - pre && na[na.length - 1 - suf] === nb[nb.length - 1 - suf]) suf++;
  const midA = na.slice(pre, na.length - suf);
  const midB = nb.slice(pre, nb.length - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ t: "=", a: i, b: i, text: a[i] });
  if (midA.length * midB.length > 4000000) {
    const n = Math.max(midA.length, midB.length);
    for (let i = 0; i < n; i++) {
      const hasA = i < midA.length;
      const hasB = i < midB.length;
      if (hasA && hasB && midA[i] === midB[i]) ops.push({ t: "=", a: pre + i, b: pre + i, text: a[pre + i] });
      else {
        if (hasA) ops.push({ t: "-", a: pre + i, b: null, text: a[pre + i] });
        if (hasB) ops.push({ t: "+", a: null, b: pre + i, text: b[pre + i] });
      }
    }
    for (let i = 0; i < suf; i++) ops.push({ t: "=", a: na.length - suf + i, b: nb.length - suf + i, text: a[na.length - suf + i] });
    return { ops, approximate: true };
  }
  const n = midA.length;
  const m = midB.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = midA[i] === midB[j]
        ? dp[(i + 1) * width + (j + 1)] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) { ops.push({ t: "=", a: pre + i, b: pre + j, text: a[pre + i] }); i++; j++; continue; }
    if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) { ops.push({ t: "-", a: pre + i, b: null, text: a[pre + i] }); i++; }
    else { ops.push({ t: "+", a: null, b: pre + j, text: b[pre + j] }); j++; }
  }
  while (i < n) { ops.push({ t: "-", a: pre + i, b: null, text: a[pre + i] }); i++; }
  while (j < m) { ops.push({ t: "+", a: null, b: pre + j, text: b[pre + j] }); j++; }
  for (let k = 0; k < suf; k++) ops.push({ t: "=", a: na.length - suf + k, b: nb.length - suf + k, text: a[na.length - suf + k] });
  return { ops, approximate: false };
}

function toHunks(ops, context) {
  const keep = new Set();
  ops.forEach((op, idx) => {
    if (op.t === "=") return;
    for (let k = Math.max(0, idx - context); k <= Math.min(ops.length - 1, idx + context); k++) keep.add(k);
  });
  const idxs = [...keep].sort((x, y) => x - y);
  const hunks = [];
  let cur = null;
  for (const idx of idxs) {
    if (cur && idx === cur.last + 1) { cur.lines.push(ops[idx]); cur.last = idx; continue; }
    cur = { start: idx, last: idx, lines: [ops[idx]] };
    hunks.push(cur);
  }
  return hunks.map((h) => {
    const oldLines = h.lines.filter((x) => x.t !== "+").length;
    const newLines = h.lines.filter((x) => x.t !== "-").length;
    const firstOld = h.lines.find((x) => x.a !== null);
    const firstNew = h.lines.find((x) => x.b !== null);
    return {
      oldStart: firstOld ? firstOld.a + 1 : 0,
      oldLines,
      newStart: firstNew ? firstNew.b + 1 : 0,
      newLines,
      // aStart/bStart 是 OPS 的字段名，oldStart/newStart 是 unified diff 的规范名；两个都给
      aStart: firstOld ? firstOld.a + 1 : 0,
      bStart: firstNew ? firstNew.b + 1 : 0,
      lines: h.lines.map((x) => (x.t === "=" ? " " : x.t) + x.text),
    };
  });
}

/** ultra_diff：文件或文本的行级比较，输出统一 diff 与统计。 */
export function diffAction(params = {}) {
  const p = params || {};
  const root = baseDir(p.cwd);
  const opts = {
    ignoreWhitespace: p.ignoreWhitespace === true,
    ignoreCase: p.ignoreCase === true,
    ignoreCR: p.ignoreCR !== false,
  };
  const readSide = (fileKey, textKey, label) => {
    if (typeof p[textKey] === "string") return { ok: true, text: p[textKey], source: "text", path: null, encoding: "utf8" };
    const file = p[fileKey];
    if (!file) return { ok: false, reason: "缺少 " + fileKey + " 或 " + textKey };
    const abs = path.resolve(root, String(file));
    let buf;
    try { buf = fs.readFileSync(abs); } catch (e) {
      return { ok: false, reason: label + " 读取失败：" + (e && e.code === "ENOENT" ? "文件不存在 " + abs : String((e && e.message) || e)) };
    }
    const dec = decodeBytes(buf);
    if (!dec.ok) return { ok: false, reason: label + " 无法解码：" + dec.note };
    return { ok: true, text: dec.text, source: "file", path: String(file), abs, encoding: dec.encoding, bytes: buf.length, revision: sha256(buf).slice(0, 16) };
  };
  const left = readSide("fileA", "textA", "A 侧");
  if (!left.ok) return { ok: false, reason: left.reason };
  const right = readSide("fileB", "textB", "B 侧");
  if (!right.ok) return { ok: false, reason: right.reason };

  const a = splitLines(left.text).lines;
  const b = splitLines(right.text).lines;
  const context = clampInt(p.context, 3, 0, 32);
  const { ops, approximate } = diffLines(a, b, opts);
  const added = ops.filter((o) => o.t === "+").length;
  const removed = ops.filter((o) => o.t === "-").length;
  const same = ops.filter((o) => o.t === "=").length;
  const hunks = toHunks(ops, context);
  const maxHunks = clampInt(p.maxHunks, 200, 1, 2000);
  const shown = hunks.slice(0, maxHunks);
  const unified = shown.map((h) => "@@ -" + h.oldStart + "," + h.oldLines + " +" + h.newStart + "," + h.newLines + " @@\n" + h.lines.join("\n")).join("\n");
  return {
    ok: true,
    identical: added === 0 && removed === 0,
    a: { source: left.source, path: left.path, encoding: left.encoding, lines: a.length, bytes: left.bytes ?? null, revision: left.revision ?? null },
    b: { source: right.source, path: right.path, encoding: right.encoding, lines: b.length, bytes: right.bytes ?? null, revision: right.revision ?? null },
    stat: { added, removed, same, hunks: hunks.length },
    approximate,
    approximateReason: approximate ? "两侧中间段超过 4,000,000 单元，退化为逐行比较；结果不是最小编辑距离" : null,
    truncated: hunks.length > shown.length,
    hunks: shown,
    unified,
    options: opts,
    note: approximate ? "大文件请改用 git diff 取精确结果" : null,
  };
}

// ---------- ultra_write：整文件写 / 精确编辑 / 防覆盖校验 ----------
// OPS 用 ops_write_file + ops_edit_file 两个工具干这件事，这里合成一个，并补两件它没有的事：
//   1. files 数组：一次写多个文件，逐项独立成败（不再一个失败全废）；
//   2. expectedRevision：写前校验磁盘内容哈希前缀，不匹配直接拒写 —— 这是防「读完 → 别人改过 → 我覆盖」的唯一硬办法。
// 没有它的时候，防覆盖只能靠写者锁，而锁拦不住不查锁的写入方。
const MAX_WRITE_BYTES = 16 * 1024 * 1024;

function revOf(buf) { return sha256(buf).slice(0, 16); }

function readRaw(abs) {
  try { return { exists: true, buf: fs.readFileSync(abs) }; }
  catch { return { exists: false, buf: null }; }
}

/**
 * 精确编辑：对每处 { find, replace, all? } 依次作用。
 * 任一处的 find 不存在、或在 all!==true 时命中多次 → 整体失败（不改半截）。
 */
function applyEdits(text, edits) {
  let out = text;
  const applied = [];
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i] || {};
    const find = String(e.find ?? e.oldText ?? "");
    if (!find) return { ok: false, reason: "第 " + (i + 1) + " 处编辑缺少 find" };
    const repl = String(e.replace ?? e.newText ?? "");
    const parts = out.split(find);
    const hits = parts.length - 1;
    if (hits === 0) return { ok: false, reason: "第 " + (i + 1) + " 处编辑的 find 不存在：" + JSON.stringify(find.slice(0, 80)) };
    const once = e.all !== true;
    if (once && hits > 1) return { ok: false, reason: "第 " + (i + 1) + " 处编辑命中 " + hits + " 次，不唯一；写得再具体些，或传 all:true 全替换" };
    if (once) {
      const at = out.indexOf(find);
      out = out.slice(0, at) + repl + out.slice(at + find.length);
    } else {
      out = out.split(find).join(repl);
    }
    applied.push({ index: i + 1, hits: once ? 1 : hits });
  }
  return { ok: true, text: out, applied };
}

export function writeAction(params = {}) {
  const p = params || {};
  const started = Date.now();
  const root = baseDir(p.cwd);
  const dryRun = p.dryRun === true;
  const createDirs = p.createDirs !== false;
  const expected = p.expectedRevision == null ? null : String(p.expectedRevision);
  // backup：写盘前把原文件复制到 <root>/.ops-ultra/backups/。
  // expectedRevision 只能阻止「覆盖别人改过的内容」，阻止不了「我自己改坏了想回滚」；
  // 两者互补：冲突检测管并发，快照管回滚。
  const wantBackup = p.backup === true;

  let items;
  if (Array.isArray(p.files) && p.files.length) {
    items = p.files.slice(0, MAX_FILES).map((f) => ({
      path: String((f && f.path) ?? ""),
      content: f && f.content,
      edits: f && f.edits,
      expectedRevision: f && f.expectedRevision,
    }));
  } else if (p.path) {
    items = [{ path: String(p.path), content: p.content, edits: p.edits, expectedRevision: expected }];
  } else {
    return { ok: false, tool: "ultra_write", reason: "需要 path（或 files 数组）" };
  }

  const results = [];
  let wrote = 0;
  let failed = 0;
  let bytesWritten = 0;

  for (const it of items) {
    if (!it.path) { results.push({ ok: false, reason: "缺少 path" }); failed++; continue; }
    const abs = path.resolve(root, it.path);
    const rel = toPosixRel(root, abs);
    const old = readRaw(abs);
    const revBefore = old.buf ? revOf(old.buf) : null;
    const exp = it.expectedRevision == null ? expected : String(it.expectedRevision);

    if (exp && exp !== "absent" && revBefore !== exp) {
      results.push({ ok: false, path: rel, abs, revisionBefore: revBefore, reason: "revision 不匹配：期望 " + exp + "，磁盘上是 " + (revBefore || "（文件不存在）") });
      failed++; continue;
    }
    if (exp === "absent" && old.exists) {
      results.push({ ok: false, path: rel, abs, revisionBefore: revBefore, reason: "要求目标文件不存在，但它已经存在" });
      failed++; continue;
    }

    let next;
    let editInfo = null;
    if (Array.isArray(it.edits) && it.edits.length) {
      const dec = old.exists ? decodeBytes(old.buf) : { ok: true, text: "" };
      if (!old.exists) { results.push({ ok: false, path: rel, abs, reason: "edits 模式要求文件已存在；新建请用 content" }); failed++; continue; }
      if (dec.ok === false) {
        results.push({ ok: false, path: rel, abs, reason: "旧内容无法按文本解码（" + dec.encoding + "），精确编辑会写坏它；请用 content 模式整体覆盖" });
        failed++; continue;
      }
      const ap = applyEdits(dec.text, it.edits);
      if (!ap.ok) { results.push({ ok: false, path: rel, abs, reason: ap.reason }); failed++; continue; }
      editInfo = ap.applied;
      next = Buffer.from(ap.text, "utf8");
    } else {
      next = Buffer.from(it.content == null ? "" : String(it.content), "utf8");
    }

    if (next.length > MAX_WRITE_BYTES) {
      results.push({ ok: false, path: rel, abs, reason: "内容 " + next.length + " 字节，超过上限 16MiB" });
      failed++; continue;
    }

    if (dryRun) {
      results.push({ ok: true, dryRun: true, path: rel, abs, created: !old.exists, revisionBefore: revBefore, revisionAfter: revOf(next), bytes: next.length, edits: editInfo, effect: old.exists ? (revOf(next) === revBefore ? "no-change" : "modify") : "create" });
      continue;
    }

    let backupPath = null;
    try {
      if (createDirs) fs.mkdirSync(path.dirname(abs), { recursive: true });
      if (wantBackup && old.exists) {
        const bdir = path.join(root, ".ops-ultra", "backups");
        fs.mkdirSync(bdir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        backupPath = path.join(bdir, path.basename(abs) + "." + stamp + ".bak");
        fs.copyFileSync(abs, backupPath);
      }
      atomicWrite(abs, next);
      wrote++;
      bytesWritten += next.length;
      results.push({ ok: true, path: rel, abs, created: !old.exists, revisionBefore: revBefore, revisionAfter: revOf(next), bytes: next.length, edits: editInfo, backupPath: backupPath ? toPosixRel(root, backupPath) : null });
    } catch (e) {
      failed++;
      results.push({ ok: false, path: rel, abs, reason: String((e && e.message) || e) });
    }
  }

  if (!dryRun && wrote) {
    record({ tool: "ultra_write", action: Array.isArray(p.edits) ? "edits" : "content", path: results.filter((r) => r.ok).map((r) => r.path).join(","), ok: failed === 0, ms: Date.now() - started });
  }

  return { ok: failed === 0, tool: "ultra_write", dryRun, wrote, failed, bytesWritten, durationMs: Date.now() - started, files: results };
}

function toPosixRel(root, abs) {
  const r = path.relative(root, abs);
  return (r || ".").split(path.sep).join("/");
}
