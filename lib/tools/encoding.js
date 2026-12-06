// 文件编码与行尾：Windows 上最常见的静默破坏源——CRLF 被改成 LF、UTF-8 被按 GBK 写回、
// 带 BOM 的 JSON 让解析器报「Unexpected token」。
import fs from "node:fs";
import path from "node:path";
import { currentBase } from "../core/paths.js";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 2000;
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "target", ".next", ".nuxt", ".cache",
  "coverage", ".venv", "venv", "__pycache__", ".ops-ultra", ".idea", ".gradle",
  ".terraform", ".svn", ".hg", "vendor", "obj",
]);

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function collect(target, maxFiles) {
  const out = [];
  let st;
  try { st = fs.statSync(target); } catch { return { files: out, error: "路径不存在：" + target, truncated: false }; }
  if (st.isFile()) return { files: [target], error: null, truncated: false };
  if (!st.isDirectory()) return { files: out, error: "不是文件也不是目录：" + target, truncated: false };
  const stack = [target];
  let truncated = false;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (out.length >= maxFiles) { truncated = true; break; }
      out.push(full);
    }
    if (truncated) break;
  }
  return { files: out, error: null, truncated };
}

function bomOf(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { encoding: "utf8", length: 3 };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { encoding: "utf16le", length: 2 };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { encoding: "utf16be", length: 2 };
  return { encoding: "none", length: 0 };
}

function decodeBody(buf, bom) {
  const body = buf.subarray(bom.length);
  if (bom.encoding === "utf16le") {
    try { return { text: new TextDecoder("utf-16le").decode(body), encoding: "utf16le" }; } catch { return { text: null, encoding: "non-utf8" }; }
  }
  if (bom.encoding === "utf16be") {
    try { return { text: new TextDecoder("utf-16be").decode(body), encoding: "utf16be" }; } catch { return { text: null, encoding: "non-utf8" }; }
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(body), encoding: "utf8" };
  } catch {
    return { text: null, encoding: "non-utf8" };
  }
}

function eolStats(buf) {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const b = buf[i];
    if (b === 0x0d) {
      if (buf[i + 1] === 0x0a) { crlf += 1; i += 1; } else cr += 1;
    } else if (b === 0x0a) lf += 1;
  }
  const kinds = [];
  if (crlf) kinds.push("crlf");
  if (lf) kinds.push("lf");
  if (cr) kinds.push("cr");
  const eol = kinds.length === 0 ? "none" : kinds.length === 1 ? kinds[0] : "mixed";
  return { crlf, lf, cr, eol, mixed: kinds.length > 1 };
}

function nullRatio(buf) {
  const cap = Math.min(buf.length, 65536);
  if (cap === 0) return 0;
  let n = 0;
  for (let i = 0; i < cap; i += 1) if (buf[i] === 0) n += 1;
  return n / cap;
}

function inspectFile(file) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return { file, error: String((e && e.code) || e) }; }
  if (st.size > MAX_BYTES) return { file, bytes: st.size, skipped: true, reason: "文件超过 4MB，未采样" };
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { return { file, bytes: st.size, error: String((e && e.code) || e) }; }
  const bom = bomOf(buf);
  const dec = decodeBody(buf, bom);
  const eol = eolStats(buf);
  const ratio = nullRatio(buf);
  let encoding = bom.encoding !== "none" ? bom.encoding : dec.encoding;
  let binary = false;
  if (encoding === "non-utf8") {
    if (ratio > 0.1) { binary = true; encoding = "binary"; } else encoding = "non-utf8";
  }
  return {
    file,
    bytes: st.size,
    bom: bom.encoding === "none" ? null : bom.encoding,
    bomBytes: bom.length,
    encoding,
    binary,
    decodable: dec.text !== null,
    eol: eol.eol,
    crlf: eol.crlf,
    lf: eol.lf,
    cr: eol.cr,
    mixed: eol.mixed,
    lines: eol.crlf + eol.lf + eol.cr,
  };
}

function summarize(files) {
  const tally = { encoding: {}, eol: {} };
  let mixed = 0;
  let bom = 0;
  let binary = 0;
  let nonUtf8 = 0;
  let crlfOnly = 0;
  let lfOnly = 0;
  for (const f of files) {
    if (f.skipped || f.error) continue;
    tally.encoding[f.encoding] = (tally.encoding[f.encoding] || 0) + 1;
    if (f.bom) bom += 1;
    // 二进制文件不参与换行统计：PNG 签名里就有 0D 0A 1A 0A，算进来会误报 mixed
    if (f.binary) { binary += 1; continue; }
    tally.eol[f.eol] = (tally.eol[f.eol] || 0) + 1;
    if (f.mixed) mixed += 1;
    if (f.encoding === "non-utf8") nonUtf8 += 1;
    if (f.eol === "crlf") crlfOnly += 1;
    if (f.eol === "lf") lfOnly += 1;
  }
  return { byEncoding: tally.encoding, byEol: tally.eol, mixed, bom, binary, nonUtf8, crlfOnly, lfOnly };
}

function backupPath(file) {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return file + ".ops-ultra.bak-" + ts;
}

function writeAtomic(file, buf) {
  const tmp = file + ".ops-ultra.tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

function convertFile(file, opts) {
  const toEol = opts.to === "crlf" || opts.to === "lf" ? opts.to : null;
  const toEnc = opts.encoding === "utf8" || opts.encoding === "utf16le" ? opts.encoding : null;
  if (!toEol && !toEnc) return { ok: false, file, reason: "to 只能是 lf / crlf；encoding 只能是 utf8 / utf16le" };

  const info = inspectFile(file);
  if (info.error) return { ok: false, file, reason: "读取失败：" + info.error };
  if (info.skipped) return { ok: false, file, reason: info.reason };
  if (!info.decodable) return { ok: false, file, reason: "不是合法 UTF-8，拒绝改写（避免按错误编码落盘）" };
  if (info.binary) return { ok: false, file, reason: "判定为二进制文件，拒绝改写" };

  const buf = fs.readFileSync(file);
  const bom = bomOf(buf);
  let text = decodeBody(buf, bom).text;
  const targetEnc = toEnc || (bom.encoding === "utf16le" || bom.encoding === "utf16be" ? "utf16le" : "utf8");
  const targetEol = toEol || info.eol;

  if (targetEol === "lf") text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  else if (targetEol === "crlf") text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");

  const keepBom = bom.encoding === "utf8" && targetEnc === "utf8" || bom.encoding === "utf16le" && targetEnc === "utf16le";
  let out;
  if (targetEnc === "utf16le") {
    const head = keepBom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0);
    out = Buffer.concat([head, Buffer.from(text, "utf16le")]);
  } else {
    const head = keepBom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0);
    out = Buffer.concat([head, Buffer.from(text, "utf8")]);
  }

  const changed = !out.equals(buf);
  const plan = {
    ok: true,
    file,
    from: { encoding: info.encoding, eol: info.eol, bom: info.bom, bytes: info.bytes },
    to: { encoding: targetEnc, eol: targetEol, bom: keepBom },
    bytesAfter: out.length,
    changed,
    applied: false,
    backup: null,
  };
  if (!changed) return plan;
  if (opts.confirm !== true) return { ...plan, note: "预览模式：传 confirm:true 才写盘" };

  let backup = null;
  if (opts.backup !== false) {
    backup = backupPath(file);
    try { fs.copyFileSync(file, backup); } catch (e) { return { ok: false, file, reason: "备份失败，未改写：" + String((e && e.code) || e) }; }
  }
  try {
    writeAtomic(file, out);
  } catch (e) {
    return { ok: false, file, reason: "写入失败：" + String((e && e.code) || e), backup };
  }
  return { ...plan, applied: true, backup };
}

export function encodingAction(params) {
  const p = params || {};
  const action = String(p.action || "inspect");
  const rootBase = p.cwd ? baseDir(p.cwd) : currentBase();
  const target = path.resolve(rootBase, String(p.path || "."));

  if (action === "convert") {
    if (!target) return { ok: false, action, reason: "缺少 path" };
    let st;
    try { st = fs.statSync(target); } catch { return { ok: false, action, reason: "路径不存在：" + target }; }
    if (!st.isFile()) return { ok: false, action, reason: "convert 只接单个文件；目录请先 inspect 再逐个确认" };
    return { action, ...convertFile(target, { to: p.to, encoding: p.encoding, confirm: p.confirm === true, backup: p.backup }) };
  }

  if (action !== "inspect") return { ok: false, action, reason: "action 只能是 inspect / convert" };
  if (!target) return { ok: false, action, reason: "缺少 path" };

  const maxFiles = Math.min(5000, Math.max(1, Math.trunc(Number(p.limit) || MAX_FILES)));
  const { files, error, truncated } = collect(target, maxFiles);
  if (error) return { ok: false, action, reason: error };

  const inspected = files.map(inspectFile);
  const filtered = p.mixedOnly === true ? inspected.filter((f) => f.mixed === true) : inspected;
  const summary = summarize(inspected);
  return {
    ok: true,
    action,
    root: target,
    scanned: inspected.length,
    returned: filtered.length,
    truncated,
    summary,
    issues: {
      mixedEol: inspected.filter((f) => f.mixed === true && f.binary !== true).map((f) => f.file).slice(0, 30),
      nonUtf8: inspected.filter((f) => f.encoding === "non-utf8").map((f) => f.file).slice(0, 30),
      withBom: inspected.filter((f) => typeof f.bom === "string" && f.bom !== null).map((f) => f.file).slice(0, 30),
    },
    files: filtered.slice(0, Math.min(500, Math.max(1, Math.trunc(Number(p.show) || 50)))),
  };
}
