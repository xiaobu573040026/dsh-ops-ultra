// glob 与 grep：OPS 的 ops_glob / ops_grep 是「一次问清一批文件」的工具，
// 这里补齐它们的输出模式（paths/details、files_with_matches/content/count/summary/definitions）、
// 分页（offset/limit + exactTotal 下界语义），并额外给 grep 加前后文（OPS 明确不支持 context）。
import fs from "node:fs";
import path from "node:path";
import { currentBase } from "../core/paths.js";
import { collectFiles, collectDirs, readTextStrict } from "../core/scan.js";

const MAX_ROWS = 10000;
const DEFAULT_GREP_FILE_BYTES = 8 * 1024 * 1024;
const MAX_GREP_FILE_BYTES = 64 * 1024 * 1024;

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function normGlobs(glob) {
  if (glob === undefined || glob === null || glob === "") return [];
  if (Array.isArray(glob)) return glob;
  return [glob];
}

function safeMtime(abs) {
  try { return Math.floor(fs.statSync(abs).mtimeMs); } catch { return null; }
}

export function globAction(params = {}) {
  const p = params || {};
  const root = baseDir(p.cwd);
  const pattern = p.pattern === undefined || p.pattern === null ? [] : (Array.isArray(p.pattern) ? p.pattern : [p.pattern]);
  if (!pattern.length) return { ok: false, reason: "缺少 pattern（数组，可含 ! 排除项）", matches: [] };
  const outputMode = String(p.outputMode || "paths").toLowerCase();
  if (!["paths", "details", "both"].includes(outputMode)) return { ok: false, reason: "未知 outputMode：" + outputMode + "（paths/details/both）", matches: [] };
  const sort = String(p.sort || "path").toLowerCase();
  if (!["path", "modified", "size"].includes(sort)) return { ok: false, reason: "未知 sort：" + sort + "（path/modified/size）", matches: [] };
  const offset = clampInt(p.offset, 1, 1, MAX_ROWS) - 1;
  const limit = clampInt(p.limit, 200, 1, MAX_ROWS);

  // kind：OPS 的 glob 能列举目录（含空目录）。默认 file，不改旧行为。
  const kindRaw = String(p.kind || "file").toLowerCase();
  if (!["file", "directory", "all"].includes(kindRaw)) return { ok: false, reason: "未知 kind：" + kindRaw + "（file/directory/all）", matches: [] };
  const kind = kindRaw;
  const scanOpts = {
    root,
    ...(p.path ? { targets: [String(p.path)] } : {}),
    globs: pattern,
    includeHidden: p.includeHidden === true,
    includeIgnored: p.includeIgnored === true,
    followSymlinks: p.followSymlinks === true,
  };
  // 只跑需要的那一半：查目录没必要先遍历一遍文件
  const scan = kind === "directory" ? null : collectFiles({ ...scanOpts, maxFiles: 200000 });
  const all = [];
  if (scan) for (const f of scan.files) all.push({ path: f.rel, abs: f.abs, bytes: f.bytes, modifiedMs: safeMtime(f.abs), kind: "file" });
  let scanDirs = null;
  if (kind !== "file") {
    scanDirs = collectDirs({ ...scanOpts, maxDirs: 200000 });
    for (const d of scanDirs.dirs) all.push({ path: d.rel, abs: d.abs, bytes: null, modifiedMs: safeMtime(d.abs), kind: "directory" });
  }
  if (sort === "modified") all.sort((a, b) => (b.modifiedMs || 0) - (a.modifiedMs || 0) || a.path.localeCompare(b.path));
  else if (sort === "size") all.sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || a.path.localeCompare(b.path));
  else all.sort((a, b) => a.path.localeCompare(b.path));

  const page = all.slice(offset, offset + limit);
  const matches = page.map((f) => {
    if (outputMode === "paths") return { path: f.path };
    const row = { path: f.path, bytes: f.bytes, modifiedMs: f.modifiedMs };
    if (kind !== "file") row.kind = f.kind;
    return row;
  });

  return {
    ok: true,
    tool: "ultra_glob",
    root,
    pattern,
    outputMode,
    sort,
    kind,
    total: all.length,
    returned: matches.length,
    offset: offset + 1,
    nextOffset: offset + matches.length < all.length ? offset + matches.length + 1 : null,
    truncated: offset + matches.length < all.length,
    dirsVisited: (scan ? scan.dirsVisited : 0) + (scanDirs ? scanDirs.dirsVisited : 0),
    startDir: (scan && scan.startDir) || (scanDirs && scanDirs.startDir) || ".",
    skipped: {
      dirs: (scan ? scan.skipped.dirs : 0) + (scanDirs ? scanDirs.skipped.dirs : 0),
      links: (scan ? scan.skipped.links : 0) + (scanDirs ? scanDirs.skipped.links : 0),
      unreadable: (scan ? scan.skipped.unreadable : 0) + (scanDirs ? scanDirs.skipped.unreadable : 0),
    },
    matches,
  };
}

const DEF_RE = /^\s*(?:(?:export|default|public|private|protected|abstract|static|final|async|unsafe|extern|inline|pub)\s+)*(?:(?:function|class|interface|type|enum|struct|impl|trait|protocol|def|fn|func|const|let|var|module|namespace|record|union|mod)\b|(?:[A-Z][A-Za-z0-9_]*\s*=\s*(?:function|\(|class\b)))/;

function defKind(line) {
  const m = line.match(/\b(function|class|interface|type|enum|struct|impl|trait|protocol|def|fn|func|const|let|var|module|namespace|record|union|mod)\b/);
  if (m) return m[1];
  if (/=\s*function/.test(line)) return "function-expr";
  if (/=\s*\(/.test(line)) return "arrow-fn";
  if (/=\s*class/.test(line)) return "class-expr";
  return "declaration";
}

export function grepAction(params = {}) {
  const p = params || {};
  const pattern = p.pattern === undefined || p.pattern === null ? "" : String(p.pattern);
  if (!pattern) return { ok: false, reason: "缺少 pattern（正则）", matches: [] };
  let re;
  try {
    re = new RegExp(pattern, p.regexFlags === undefined ? "" : String(p.regexFlags));
  } catch (e) {
    return {
      ok: false,
      reason: "正则非法：" + String((e && e.message) || e),
      matches: [],
      note: "此处用 JS RegExp；与 Rust regex 的差异：命名组为 (?<name>...)，\u0070{Script=} 需 u 标志，不支持重复命名组",
    };
  }
  const root = baseDir(p.cwd);
  const outputMode = String(p.outputMode || "content").toLowerCase();
  const modes = ["files_with_matches", "content", "count", "summary", "definitions"];
  if (!modes.includes(outputMode)) return { ok: false, reason: "未知 outputMode：" + outputMode + "（" + modes.join("/") + "）", matches: [] };
  const exactTotal = p.exactTotal !== false;
  const offset = clampInt(p.offset, 1, 1, MAX_ROWS) - 1;
  const limit = clampInt(p.limit, 200, 1, MAX_ROWS);
  const maxFileBytes = clampInt(p.maxFileBytes, DEFAULT_GREP_FILE_BYTES, 1024, MAX_GREP_FILE_BYTES);
  const before = clampInt(p.contextBefore, 0, 0, 50);
  const after = clampInt(p.contextAfter, 0, 0, 50);
  const lineMode = outputMode === "content" || outputMode === "definitions";

  const scan = collectFiles({
    root,
    ...(p.path ? { targets: [String(p.path)] } : {}),
    globs: normGlobs(p.glob),
    maxFiles: clampInt(p.maxFiles, 20000, 1, 200000),
    includeHidden: p.includeHidden === true,
    includeIgnored: p.includeIgnored === true,
    followSymlinks: false,
  });

  const skippedFiles = { binary: 0, tooLarge: 0, notUtf8: 0, unreadable: 0 };
  const fileRows = [];
  const lineRows = [];
  let scanned = 0;
  let observed = 0;
  let truncatedBy = null;
  const need = exactTotal ? Infinity : offset + limit;

  outer: for (const f of scan.files) {
    if (!exactTotal && (lineMode ? lineRows.length : fileRows.length) >= need) { truncatedBy = truncatedBy || "row-limit"; break; }
    if (f.bytes !== null && f.bytes > maxFileBytes) { skippedFiles.tooLarge++; continue; }
    const rd = readTextStrict(f.abs, maxFileBytes);
    if (!rd.ok) {
      if (/二进制/.test(rd.reason)) skippedFiles.binary++;
      else if (/上限/.test(rd.reason)) skippedFiles.tooLarge++;
      else if (/UTF-8/.test(rd.reason)) skippedFiles.notUtf8++;
      else skippedFiles.unreadable++;
      continue;
    }
    scanned++;
    const lines = rd.text.split(/\r\n|\r|\n/);
    let fileCount = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (re.global) re.lastIndex = 0; // 带 g 的正则 test 会推进 lastIndex，不重置就会跳行
      const m = re.exec(line);
      if (!m) continue;
      fileCount++;
      observed++;
      if (outputMode === "definitions") {
        if (!DEF_RE.test(line)) continue;
      }
      if (!lineMode) continue;
      if (observed <= offset) continue;
      if (lineRows.length >= limit) { truncatedBy = truncatedBy || "row-limit"; if (!exactTotal) break outer; continue; }
      if (outputMode === "definitions") {
        lineRows.push({ path: f.rel, line: i + 1, kind: defKind(line), text: line.trim().slice(0, 300) });
      } else {
        const entry = { path: f.rel, line: i + 1, column: m.index + 1, text: line.length > 500 ? line.slice(0, 500) + "…" : line };
        if (before || after) {
          entry.contextBefore = before ? lines.slice(Math.max(0, i - before), i).map((s) => s.slice(0, 300)) : [];
          entry.contextAfter = after ? lines.slice(i + 1, i + 1 + after).map((s) => s.slice(0, 300)) : [];
        }
        lineRows.push(entry);
      }
    }
    if (fileCount > 0) {
      fileRows.push({ path: f.rel, count: fileCount });
      if (!exactTotal && fileRows.length >= need) {
        truncatedBy = truncatedBy || "row-limit";
        if (!lineMode) break;
      }
    }
  }

  let matches;
  let totalHits;
  if (lineMode) {
    matches = lineRows.slice(0, limit);
    totalHits = fileRows.reduce((s, x) => s + x.count, 0);
  } else {
    const page = fileRows.slice(offset, offset + limit);
    matches = outputMode === "summary"
      ? page.map((r) => ({ path: r.path, count: r.count }))
      : outputMode === "count"
        ? page.map((r) => ({ path: r.path, count: r.count }))
        : page.map((r) => ({ path: r.path }));
    totalHits = fileRows.length;
  }

  const result = {
    ok: true,
    tool: "ultra_grep",
    root,
    pattern,
    regexFlags: p.regexFlags || "",
    outputMode,
    exactTotal,
    filesScanned: scanned,
    filesMatched: fileRows.length,
    matchedObserved: exactTotal ? totalHits : null,
    matchedLowerBound: exactTotal ? null : observed,
    scanComplete: !truncatedBy,
    truncatedBy: truncatedBy || null,
    skippedFiles,
    skippedDirs: scan.skipped.dirs,
    startDir: scan.startDir,
    returned: matches.length,
    offset: offset + 1,
    matches,
  };
  if (!exactTotal) result.note = "exactTotal:false —— matchedLowerBound 是已观察到的下界，不是总数；scanComplete:false 表示没扫完";
  return result;
}
