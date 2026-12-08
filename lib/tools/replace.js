// 批量替换：字面量与正则双模式，带编码保真与原子写。
// 与 ultra_regex 的分工：ultra_regex 是「正则搜索 + 正则替换」的老工具，这里补的是 OPS 那条路：
//   · 字面量模式（不用关心 . * ( ) 转义，路径里的反斜杠也能原样给）
//   · 单文件 32 MiB 上限 + 编码保真（UTF-8/UTF-16LE/BE 原编码回写，GB18030 默认拒写而不是悄悄改成 UTF-8）
//   · 默认 dryRun —— 批量替换最贵的错误是「改对了 29 个文件，第 30 个改错了还不知道」
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { currentBase } from "../core/paths.js";
import { collectFiles, atomicWrite, readTextStrict } from "../core/scan.js";
import { decodeBytes } from "./files.js";

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_REPLACEMENTS = 2000;
const HARD_MAX_REPLACEMENTS = 100000;
const PROFILE_DIR_RE = /[\\/]\.dsh[\\/]profiles[\\/]/i;

const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf]);

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function literalReplace(text, needle, repl, budget) {
  if (!needle) return { text, count: 0, truncated: false };
  let out = "";
  let i = 0;
  let count = 0;
  let truncated = false;
  while (true) {
    if (count >= budget) { out += text.slice(i); truncated = text.indexOf(needle, i) >= 0; break; }
    const at = text.indexOf(needle, i);
    if (at < 0) { out += text.slice(i); break; }
    out += text.slice(i, at) + repl;
    i = at + needle.length;
    count++;
  }
  return { text: out, count, truncated };
}

function regexReplace(text, pattern, flags, repl, budget) {
  let source = String(pattern);
  if (source.startsWith("/") && source.lastIndexOf("/") > 0) {
    // 允许 /re/flags 写法，顺手把 flags 合并进来（不合并的话 "g" 会被吃掉）
    const end = source.lastIndexOf("/");
    const inline = source.slice(end + 1);
    source = source.slice(1, end);
    flags = String(flags || "") + inline;
  }
  const f = flags.includes("g") ? flags : flags + "g";
  const re = new RegExp(source, f);
  let out = "";
  let last = 0;
  let count = 0;
  let truncated = false;
  const one = new RegExp(source, f.includes("g") ? f : f + "g");
  for (const m of text.matchAll(one)) {
    if (count >= budget) { truncated = true; break; }
    out += text.slice(last, m.index) + String(repl).replace(/\$(\$|&|\d{1,2})/g, (whole, g) => {
      if (g === "$") return "$";
      if (g === "&") return m[0];
      const idx = Number(g);
      return idx < m.length && m[idx] !== undefined ? m[idx] : whole;
    });
    last = m.index + m[0].length;
    count++;
  }
  out += text.slice(last);
  // 零宽匹配全部被跳过时 matchAll 仍会推进 lastIndex，这里只需保证不抛
  void re;
  return { text: out, count, truncated };
}

function encodeText(text, encoding, bom) {
  if (encoding === "utf16le") {
    const body = Buffer.from(text, "utf16le");
    return bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
  }
  if (encoding === "utf16be") {
    const body = Buffer.from(text, "utf16le");
    body.swap16();
    return bom ? Buffer.concat([Buffer.from([0xfe, 0xff]), body]) : body;
  }
  const body = Buffer.from(text, "utf8");
  return bom ? Buffer.concat([BOM_UTF8, body]) : body;
}

export function replaceAction(params = {}) {
  const p = params || {};
  const pattern = p.pattern === undefined || p.pattern === null ? "" : String(p.pattern);
  if (!pattern) return { ok: false, reason: "缺少 pattern（要替换的文本）", files: [] };
  const replacement = p.replacement === undefined || p.replacement === null ? "" : String(p.replacement);
  const useRegex = p.regex === true || p.regexLiteral === false;
  if (useRegex) {
    try { new RegExp(pattern); } catch (e) { return { ok: false, reason: "正则非法：" + String((e && e.message) || e), files: [] }; }
  }
  const root = baseDir(p.cwd);
  const dryRun = p.dryRun !== false; // 默认只预览
  const budget = clampInt(p.maxReplacements, DEFAULT_MAX_REPLACEMENTS, 1, HARD_MAX_REPLACEMENTS);
  const maxFiles = clampInt(p.maxFiles, 20000, 1, 200000);
  const allowReencode = p.allowReencode === true;

  const scan = collectFiles({
    root,
    ...(p.path ? { targets: [String(p.path)] } : {}),
    globs: p.glob,
    maxFiles,
    includeHidden: p.includeHidden === true,
    includeIgnored: p.includeIgnored === true,
    followSymlinks: false,
  });

  const files = [];
  const failures = [];
  let totalReplacements = 0;
  let truncatedAny = false;
  let wroteAny = false;

  for (const f of scan.files) {
    if (f.bytes !== null && f.bytes > MAX_FILE_BYTES) {
      failures.push({ path: f.rel, reason: "超过单文件上限 " + MAX_FILE_BYTES + " 字节（实际 " + f.bytes + "）" });
      continue;
    }
    if (PROFILE_DIR_RE.test(f.abs)) { failures.push({ path: f.rel, reason: "拒绝写插件 profile 目录" }); continue; }
    let buf;
    try { buf = fs.readFileSync(f.abs); } catch (e) { failures.push({ path: f.rel, reason: "读取失败：" + String((e && e.message) || e) }); continue; }
    const dec = decodeBytes(buf);
    if (!dec.ok) { failures.push({ path: f.rel, reason: "无法解码：" + (dec.reason || dec.encoding) }); continue; }
    const enc = dec.encoding;
    if (enc === "gb18030" && !allowReencode) {
      failures.push({ path: f.rel, reason: "GB18030 文件无法原编码回写（Node 无 GBK 编码器）；确需改写请传 allowReencode:true，文件将转为 UTF-8 并标注" });
      continue;
    }
    const out = useRegex
      ? regexReplace(dec.text, pattern, p.flags === undefined ? "g" : String(p.flags), replacement, budget - totalReplacements)
      : literalReplace(dec.text, pattern, replacement, budget - totalReplacements);
    if (out.count === 0) continue;
    totalReplacements += out.count;
    if (out.truncated) truncatedAny = true;
    const entry = {
      path: f.rel,
      encoding: enc,
      encodingChanged: enc === "gb18030" && allowReencode ? true : false,
      bom: dec.bom === true,
      replacements: out.count,
      bytesBefore: buf.length,
      written: false,
      revisionBefore: crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16),
    };
    if (dryRun) {
      // 预览给一小段上下文，够判断「命中得对不对」，又不至于把整文件塞进输出
      const probeIdx = useRegex ? dec.text.search(new RegExp(pattern, "m")) : dec.text.indexOf(pattern);
      const from = Math.max(0, probeIdx - 60);
      const to = Math.min(dec.text.length, probeIdx + pattern.length + 60);
      entry.preview = dec.text.slice(from, to).replace(/\r/g, "\\r");
      entry.totalLines = dec.text.split(/\r\n|\r|\n/).length;
    } else {
      const enc2 = enc === "gb18030" ? "utf8" : enc;
      const next = encodeText(out.text, enc2, dec.bom === true && enc === "utf8" ? true : dec.bom === true ? bomKept(enc2) : false);
      entry.bytesAfter = next.length;
      entry.revisionAfter = crypto.createHash("sha256").update(next).digest("hex").slice(0, 16);
      try {
        atomicWrite(f.abs, next);
        entry.written = true;
        wroteAny = true;
      } catch (e) {
        entry.reason = "写入失败：" + String((e && e.message) || e);
        failures.push({ path: f.rel, reason: entry.reason });
      }
    }
    files.push(entry);
  }

  return {
    ok: failures.length === 0,
    tool: "ultra_replace",
    mode: useRegex ? "regex" : "literal",
    dryRun,
    root,
    filesScanned: scan.files.length,
    filesMatched: files.length,
    replacements: totalReplacements,
    wrote: wroteAny,
    truncated: truncatedAny,
    truncatedBy: truncatedAny ? "max-replacements(" + budget + ")" : null,
    budget,
    skipped: scan.skipped,
    truncatedScan: scan.truncatedBy,
    files,
    failures,
    reason: failures.length ? failures.length + " 个文件未处理；逐条看 failures[].reason" : null,
    hint: dryRun ? "这是预览。确认无误后传 dryRun:false 才会写盘" : null,
  };
}

/** UTF-16 的 BOM 是编码本身的一部分（有无对读取者影响大），UTF-8 的 BOM 是可选装饰。 */
function bomKept(encoding) {
  return encoding === "utf16le" || encoding === "utf16be";
}

export { readTextStrict };
