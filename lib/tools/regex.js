// 跨文件正则搜索与替换：比精确文本替换强，比 AST 重写轻。默认只预览，confirm 才落盘。
// 设计约束：返回值必须无损 JSON（不得出现 undefined / BigInt）；写盘走「临时文件 + rename」，
// 因为就地 open(w) 一旦抛错就是一次数据丢失（A-130）。
import fs from "node:fs";
import path from "node:path";
import { currentBase } from "../core/paths.js";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "target", ".next", ".nuxt", ".cache",
  "coverage", ".venv", "venv", "env", "__pycache__", ".ops-ultra", ".idea", ".gradle",
  ".terraform", ".svn", ".hg", "vendor", "obj", "bin",
]);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_MATCH_TEXT = 200;

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function buildRegex(pattern, flags) {
  // y（sticky）会让 exec 循环只在 lastIndex 处匹配，扫描结果会错乱；d 无意义。白名单只留 gimsu。
  const f = String(flags || "g").replace(/[^gimsu]/g, "");
  const withG = f.includes("g") ? f : f + "g";
  return new RegExp(String(pattern), withG);
}

/**
 * 灾难性回溯的形态预检。
 *
 * 本工具在主进程里跑 new RegExp + exec（regex.js:130 与 185），JS 没有正则执行超时，
 * 一旦用户写出 (a+)+$ 这类嵌套量词，整个 DSH 事件循环会被卡住。
 * 这里只做**形态提示**（回 risk 字段），不阻断 —— 阻断会误杀合法模式，而且最好的防线
 * 是文件大小上限（maxFileBytes）加提示。真正的隔离（worker + 硬超时）留给后续。
 */
function backtrackRisk(pattern) {
  const p = String(pattern);
  // (X+)+ / (X*)* / (X+){2,} / (?:X+)+ 这类「括号内含量词、括号外再接量词」
  if (/\((?:\?:)?(?:[^()]|\([^()]*\))*[*+][^()]*\)\s*[*+{]/.test(p)) return "nested-quantifier";
  // (a|aa)+ 这类分支内可重叠、整体再接量词
  if (/\([^()]*\|[^()]*\)\s*[*+]/.test(p)) return "overlapping-alternation";
  return null;
}

function globMatcher(glob) {
  if (!glob) return null;
  let s = String(glob).replace(/\\/g, "/");
  const useBasename = !s.includes("/");
  if (useBasename) s = "**/" + s;
  s = s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  s = s.replace(/\*\*/g, "\u0000");
  s = s.replace(/\*/g, "[^/]*");
  s = s.replace(/\?/g, "[^/]");
  s = s.replace(/\u0000/g, ".*");
  let re;
  try { re = new RegExp("^" + s + "$", "i"); } catch { return null; }
  return (relPath) => re.test(String(relPath).replace(/\\/g, "/"));
}

function collectFiles(root, target, glob, maxFiles) {
  const test = globMatcher(glob);
  const files = [];
  let skippedDirs = 0;
  const stack = [{ dir: target, depth: 0 }];
  while (stack.length && files.length < maxFiles) {
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (files.length >= maxFiles) break;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) { skippedDirs++; continue; }
        if (e.name.startsWith(".") && e.name !== ".github") { skippedDirs++; continue; }
        if (depth + 1 > 24) { skippedDirs++; continue; }
        stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile()) {
        if (test) {
          const rel = path.relative(root, full);
          if (!test(rel) && !test(e.name)) continue;
        }
        files.push(full);
      }
    }
  }
  return { files, skippedDirs, truncated: files.length >= maxFiles };
}

function lineStarts(text) {
  const arr = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) arr.push(i + 1);
  return arr;
}

function lineOf(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf.length > MAX_FILE_BYTES) return { text: null, bom: false, encoding: "too-large", reason: "文件超过 2MB，已跳过" };
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    return { text: null, bom: false, encoding: "utf16", reason: "文件是 UTF-16 编码；按 UTF-8 读写会破坏原始字节，已跳过（请先转成 UTF-8）" };
  }
  if (buf.subarray(0, 8192).includes(0)) return { text: null, bom: false, encoding: "binary", reason: "疑似二进制，已跳过" };
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  let text;
  try {
    // fatal:true 是关键：GBK/GB18030 中文解不出合法 UTF-8，
    // 旧实现静默解码成 U+FFFD 再写回，原字节永久丢失（P0-2）。
    text = new TextDecoder("utf-8", { fatal: true }).decode(bom ? buf.subarray(3) : buf);
  } catch {
    return { text: null, bom: false, encoding: "non-utf8", reason: "文件不是合法 UTF-8（常见为 GBK/GB18030）；替换会破坏原始字节，已跳过（请先转码为 UTF-8）" };
  }
  return { text, bom, encoding: "utf8", reason: null };
}

function atomicWrite(file, content, bom) {
  const tmp = file + ".ops-ultra." + process.pid + "." + Date.now() + ".tmp";
  // 原文件带 UTF-8 BOM 时必须写回去，否则替换会静默改掉文件编码约定
  fs.writeFileSync(tmp, (bom ? "\uFEFF" : "") + content, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

export function regexAction(params = {}) {
  const p = params || {};
  const pattern = String(p.pattern || "");
  if (!pattern) return { ok: false, reason: "pattern 不能为空", matches: [], filesScanned: 0 };
  const risk = backtrackRisk(pattern);
  let re;
  try { re = buildRegex(pattern, p.flags); } catch (e) {
    return { ok: false, reason: "正则无法编译：" + String((e && e.message) || e), matches: [], filesScanned: 0 };
  }
  const confirm = p.confirm === true;
  const doReplace = p.replacement !== undefined && p.replacement !== null;
  if (confirm && !doReplace) return { ok: false, reason: "confirm 只用于替换；纯搜索不需要它", matches: [] };
  if (doReplace && String(p.replacement).length === 0 && p.allowEmpty !== true) {
    return { ok: false, reason: "replacement 为空会删除匹配；确实要删请传 allowEmpty:true", matches: [] };
  }

  const root = baseDir(p.cwd);
  const target = path.resolve(root, String(p.path || ".").trim());
  const maxFiles = clampInt(p.maxFiles, 3000, 1, 20000);
  const maxMatches = clampInt(p.limit, 200, 1, 2000);

  let stat;
  try { stat = fs.statSync(target); } catch (e) {
    return { ok: false, reason: "路径不存在：" + target, matches: [] };
  }
  const collected = stat.isFile()
    ? { files: [target], skippedDirs: 0, truncated: false }
    : collectFiles(root, target, p.glob, maxFiles);

  const matches = [];
  const preview = [];
  const wrote = [];
  const failures = [];
  const skipped = [];
  let skippedCount = 0;
  let filesScanned = 0;
  let filesMatched = 0;
  let truncated = collected.truncated;

  for (const file of collected.files) {
    let text;
    let bom = false;
    try {
      const r = readText(file);
      if (r.text === null) {
        // 跳过不等于无事发生：必须让调用方看到哪些文件被编码/体积排除
        if (skipped.length < 50) skipped.push({ file: path.relative(root, file), encoding: r.encoding, reason: r.reason });
        skippedCount++;
        continue;
      }
      text = r.text;
      bom = r.bom;
    } catch (e) {
      failures.push({ file, reason: String((e && e.message) || e) });
      continue;
    }
    filesScanned++;
    const starts = lineStarts(text);
    const hits = [];
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      const isZero = m[0].length === 0;
      const idx = m.index;
      const line = lineOf(starts, idx);
      const lineStart = starts[line - 1];
      const rawLine = text.slice(lineStart, text.indexOf("\n", lineStart) === -1 ? text.length : text.indexOf("\n", lineStart));
      hits.push({
        file, line,
        column: idx - lineStart + 1,
        text: rawLine.length > MAX_MATCH_TEXT ? rawLine.slice(0, MAX_MATCH_TEXT) + "…" : rawLine,
      });
      if (matches.length + hits.length >= maxMatches) { truncated = true; break; }
      if (isZero) re.lastIndex = idx + 1;
    }
    if (!hits.length) continue;
    filesMatched++;
    for (const h of hits) if (matches.length < maxMatches) matches.push(h);

    if (doReplace) {
      let after;
      try { after = text.replace(re, String(p.replacement)); } catch (e) {
        failures.push({ file, reason: "替换失败：" + String((e && e.message) || e) });
        continue;
      }
      if (after === text) continue;
      const beforeLines = text.split(/\r?\n/);
      const afterLines = after.split(/\r?\n/);
      let firstDiff = -1;
      for (let i = 0; i < Math.max(beforeLines.length, afterLines.length); i++) {
        if (beforeLines[i] !== afterLines[i]) { firstDiff = i; break; }
      }
      // hits 只保留到 limit 条，replace 却作用于全文：两者数量不一致时必须显式标出来，
      // 否则「预览 5 处、实际改 300 处」这种事用户永远发现不了。
      const counter = new RegExp(re.source, re.flags);
      const totalHits = (text.match(counter) || []).length;
      if (preview.length < 20) {
        preview.push({
          file: path.relative(root, file),
          line: firstDiff + 1,
          before: String(beforeLines[firstDiff] || "").slice(0, MAX_MATCH_TEXT),
          after: String(afterLines[firstDiff] || "").slice(0, MAX_MATCH_TEXT),
          hits: hits.length,
          totalHits,
          hitsTruncated: totalHits > hits.length,
        });
      }
      if (confirm) {
        try {
          atomicWrite(file, after, bom);
          wrote.push({ file: path.relative(root, file), hits: hits.length });
        } catch (e) {
          failures.push({ file, reason: "写入失败：" + String((e && e.message) || e) });
        }
      }
    }
    if (truncated) break;
  }

  return {
    ok: failures.length === 0,
    mode: confirm ? "write" : "preview",
    pattern,
    risk,
    flags: String(p.flags || "g"),
    root,
    target,
    filesScanned,
    filesMatched,
    filesChanged: doReplace ? (confirm ? wrote.length : preview.length) : 0,
    matches: matches.slice(0, maxMatches),
    preview,
    wrote,
    failures,
    skippedDirs: collected.skippedDirs,
    skipped,
    skippedCount,
    truncated,
    partial: truncated && (confirm ? wrote.length : preview.length) > 0,
    previewNote: truncated && (confirm ? wrote.length : preview.length) > 0
      ? "已达文件数上限（" + maxFiles + "），只处理了前 " + filesScanned + " 个文件，结果不完整"
      : null,
    reason: failures.length ? failures.length + " 个文件处理失败" : null,
  };
}
