// 文件编码与行尾：Windows 上最常见的静默破坏源——CRLF 被改成 LF、UTF-8 被按 GBK 写回、
// 带 BOM 的 JSON 让解析器报「Unexpected token」。
//
// 设计取舍（写下来，避免以后重复讨论）：
// - inspect 只读文件头部 SAMPLE_BYTES：全库扫描时最坏 IO 从 GB 级降到百 MB 级。
//   EOL 与二进制判定在采样上做，返回值带 sampled 标记，说明这是采样结论而非全文结论。
// - convert 必须全文读入（要重写），单文件超 MAX_BYTES 直接拒绝。
// - 任何写操作前校验目标位于工作区根内；越界须显式 allowOutside:true。
// - 备份名带毫秒且避重，COPYFILE_EXCL 兜底：同一秒内二次转换不会覆盖上一次的备份。
// - UTF-16LE 输出一律写 BOM：没有 BOM 的 UTF-16 会被 Windows 工具和 TextDecoder 当成 UTF-8 误读。
import fs from "node:fs";
import path from "node:path";
import { currentBase, insideBase } from "../core/paths.js";

const MAX_BYTES = 4 * 1024 * 1024;   // convert 的单文件上限（要全文读写）
const SAMPLE_BYTES = 256 * 1024;     // inspect 的采样上限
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

/** 采样末尾可能把一个多字节字符切断：回退到最后一个完整序列的起点。 */
function trimIncompleteUtf8(body) {
  if (body.length === 0) return body;
  let i = body.length - 1;
  let cont = 0;
  while (i >= 0 && (body[i] & 0xc0) === 0x80 && cont < 3) { i -= 1; cont += 1; }
  if (i < 0) return body.subarray(0, body.length - cont);
  const lead = body[i];
  const need = lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
  return need > 1 + cont ? body.subarray(0, i) : body;
}

function labelOf(bom) {
  if (bom.encoding === "utf16le") return "utf-16le";
  if (bom.encoding === "utf16be") return "utf-16be";
  return "utf-8";
}

/** fatal 解码：非法序列直接失败，绝不用 U+FFFD 静默替换（否则会把替换符写回磁盘）。 */
function decodeBody(buf, bom, opts) {
  const sample = opts && opts.sample === true;
  let body = buf.subarray(bom.length);
  const utf16 = bom.encoding === "utf16le" || bom.encoding === "utf16be";
  if (sample) {
    if (utf16) body = body.subarray(0, body.length - (body.length % 2));
    else body = trimIncompleteUtf8(body);
  }
  try {
    const text = new TextDecoder(labelOf(bom), { fatal: true }).decode(body);
    return { text, encoding: bom.encoding !== "none" ? bom.encoding : "utf8", invalid: false };
  } catch {
    return { text: null, encoding: "non-utf8", invalid: true };
  }
}

function kindsToEol(crlf, lf, cr) {
  const kinds = [];
  if (crlf) kinds.push("crlf");
  if (lf) kinds.push("lf");
  if (cr) kinds.push("cr");
  const eol = kinds.length === 0 ? "none" : kinds.length === 1 ? kinds[0] : "mixed";
  return { eol, mixed: kinds.length > 1 };
}

/**
 * 换行统计。按编码分别处理：UTF-16 的 CRLF 是 0D 00 0A 00，
 * 直接按字节扫会把每个换行数成两个，并把 CRLF 文件误判成 mixed。
 */
function eolStats(buf, bom) {
  if (bom.encoding === "utf16le" || bom.encoding === "utf16be") {
    const bigEndian = bom.encoding === "utf16be";
    const body = buf.subarray(bom.length);
    const usable = body.length - (body.length % 2);
    const unit = (i) => (bigEndian ? (body[i] << 8) | body[i + 1] : body[i] | (body[i + 1] << 8));
    let crlf16 = 0;
    let lf16 = 0;
    let cr16 = 0;
    for (let i = 0; i < usable; i += 2) {
      const u = unit(i);
      if (u === 0x0d) {
        if (i + 2 < usable && unit(i + 2) === 0x0a) { crlf16 += 1; i += 2; } else cr16 += 1;
      } else if (u === 0x0a) lf16 += 1;
    }
    return { crlf: crlf16, lf: lf16, cr: cr16, ...kindsToEol(crlf16, lf16, cr16) };
  }
  const body = buf.subarray(bom.length);
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < body.length; i += 1) {
    const b = body[i];
    if (b === 0x0d) {
      if (body[i + 1] === 0x0a) { crlf += 1; i += 1; } else cr += 1;
    } else if (b === 0x0a) lf += 1;
  }
  return { crlf, lf, cr, ...kindsToEol(crlf, lf, cr) };
}

/** 二进制信号：NUL 与 C0 控制符占比。真实压缩数据的控制符比例远超文本。 */
function binarySignals(buf, bom) {
  const body = buf.subarray(bom.length);
  const cap = Math.min(body.length, 65536);
  if (cap === 0) return { nul: 0, ctrl: 0, cap: 0 };
  let nul = 0;
  let ctrl = 0;
  for (let i = 0; i < cap; i += 1) {
    const b = body[i];
    if (b === 0x00) nul += 1;
    else if (b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f) ctrl += 1;
  }
  return { nul, ctrl, cap };
}

function countLines(text) {
  if (text === null || text === "") return 0;
  const parts = text.split(/\r\n|\r|\n/);
  return parts.length - (parts[parts.length - 1] === "" ? 1 : 0);
}

function dominantEol(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const cr = (text.match(/\r(?!\n)/g) || []).length;
  const lf = (text.match(/(^|[^\r])\n/g) || []).length;
  if (crlf === 0 && lf === 0 && cr === 0) return "none";
  if (crlf >= lf && crlf >= cr) return "crlf";
  if (lf >= cr) return "lf";
  return "cr";
}

function readHead(file, size) {
  if (size <= SAMPLE_BYTES) return { buf: fs.readFileSync(file), sampled: false };
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(SAMPLE_BYTES);
    const n = fs.readSync(fd, buf, 0, SAMPLE_BYTES, 0);
    return { buf: buf.subarray(0, n), sampled: true };
  } finally {
    fs.closeSync(fd);
  }
}

function inspectFile(file) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return { file, error: String((e && e.code) || e) }; }
  if (!st.isFile()) return { file, error: "不是普通文件" };
  let head;
  try { head = readHead(file, st.size); } catch (e) { return { file, bytes: st.size, error: String((e && e.code) || e) }; }
  let buf = head.buf;
  // 采样若正好停在 CR 上，会少算一个 CRLF 且多算一个 CR
  if (head.sampled && buf.length > 0 && buf[buf.length - 1] === 0x0d) buf = buf.subarray(0, buf.length - 1);
  const bom = bomOf(buf);
  const dec = decodeBody(buf, bom, { sample: head.sampled });
  const eol = eolStats(buf, bom);
  let encoding = bom.encoding !== "none" ? bom.encoding : dec.invalid ? "non-utf8" : "utf8";
  let binary = false;
  if (encoding === "non-utf8") {
    const sig = binarySignals(buf, bom);
    const ratio = sig.cap ? (sig.nul + sig.ctrl) / sig.cap : 0;
    if (ratio > 0.05) { binary = true; encoding = "binary"; }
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
    lines: countLines(dec.text),
    sampled: head.sampled,
    sampleBytes: head.sampled ? buf.length : null,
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
  let sampled = 0;
  let failed = 0;
  for (const f of files) {
    if (f.error) { failed += 1; continue; }
    if (f.sampled) sampled += 1;
    tally.encoding[f.encoding] = (tally.encoding[f.encoding] || 0) + 1;
    if (f.bom) bom += 1;
    // 二进制文件不参与换行统计：PNG 签名里就有 0D 0A 1A 0A
    if (f.binary) { binary += 1; continue; }
    tally.eol[f.eol] = (tally.eol[f.eol] || 0) + 1;
    if (f.mixed) mixed += 1;
    if (f.encoding === "non-utf8") nonUtf8 += 1;
    if (f.eol === "crlf") crlfOnly += 1;
    if (f.eol === "lf") lfOnly += 1;
  }
  return { byEncoding: tally.encoding, byEol: tally.eol, mixed, bom, binary, nonUtf8, crlfOnly, lfOnly, sampled, failed };
}

/** 备份名精确到毫秒并避重：精确到秒时同一秒的二次转换会覆盖上一次备份，原始内容就没了。 */
function backupPath(file) {
  const iso = new Date().toISOString().replace(/[-:.TZ]/g, "");
  let candidate = file + ".ops-ultra.bak-" + iso;
  let n = 2;
  while (fs.existsSync(candidate) && n <= 99) {
    candidate = file + ".ops-ultra.bak-" + iso + "-" + n;
    n += 1;
  }
  return candidate;
}

let tmpSeq = 0;
function writeAtomic(file, buf) {
  tmpSeq += 1;
  const tmp = file + ".ops-ultra.tmp-" + process.pid + "-" + Date.now() + "-" + tmpSeq;
  fs.writeFileSync(tmp, buf);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清不掉也不掩盖真正的错误 */ }
    throw e;
  }
}

function convertFile(file, opts) {
  const toEol = opts.to === "crlf" || opts.to === "lf" ? opts.to : null;
  const toEnc = opts.encoding === "utf8" || opts.encoding === "utf16le" ? opts.encoding : null;
  if (!toEol && !toEnc) return { ok: false, file, reason: "to 只能是 lf / crlf；encoding 只能是 utf8 / utf16le" };

  const abs = path.resolve(currentBase(), file);
  if (opts.allowOutside !== true && !insideBase(abs)) {
    return { ok: false, file: abs, reason: "路径在工作区外：" + abs + "；确需改写请显式传 allowOutside:true" };
  }

  const info = inspectFile(abs);
  if (info.error) return { ok: false, file: abs, reason: "读取失败：" + info.error };
  if (info.bytes > MAX_BYTES) return { ok: false, file: abs, reason: "文件 " + info.bytes + " 字节，超过 4MB 改写上限" };
  if (info.binary) return { ok: false, file: abs, reason: "判定为二进制文件，拒绝改写" };

  let buf;
  try { buf = fs.readFileSync(abs); } catch (e) { return { ok: false, file: abs, reason: "读取失败：" + String((e && e.code) || e) }; }
  const bom = bomOf(buf);
  const dec = decodeBody(buf, bom);
  if (dec.text === null) return { ok: false, file: abs, reason: "不是合法 UTF-8 / UTF-16，拒绝改写（避免按错误编码落盘）" };
  let text = dec.text;

  const targetEnc = toEnc || (bom.encoding === "utf16le" || bom.encoding === "utf16be" ? "utf16le" : "utf8");
  const currentEol = dominantEol(text);
  // 采样判定为 mixed / none 时不可信，用全文重新推主导风格
  const targetEol = toEol || (info.eol === "mixed" || info.eol === "none" || info.sampled ? currentEol : info.eol);

  if (targetEol === "lf") text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  else if (targetEol === "crlf") text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");

  const keepBom = bom.encoding === "utf8" && targetEnc === "utf8";
  const outBom = targetEnc === "utf16le" ? "utf16le" : keepBom ? "utf8" : null;
  let out;
  if (targetEnc === "utf16le") {
    out = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  } else {
    out = Buffer.concat([keepBom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(text, "utf8")]);
  }

  const changed = !out.equals(buf);
  const plan = {
    ok: true,
    file: abs,
    from: { encoding: info.encoding, eol: currentEol, bom: info.bom, bytes: info.bytes },
    to: { encoding: targetEnc, eol: targetEol, bom: outBom },
    bytesAfter: out.length,
    changed,
    applied: false,
    backup: null,
  };
  if (!changed) return plan;
  if (opts.confirm !== true) return { ...plan, note: "预览模式：传 confirm:true 才写盘" };

  let backup = null;
  if (opts.backup !== false) {
    backup = backupPath(abs);
    try {
      fs.copyFileSync(abs, backup, fs.constants.COPYFILE_EXCL);
    } catch (e) {
      return { ok: false, file: abs, reason: "备份失败，未改写：" + String((e && e.code) || e), backup: null };
    }
  }
  try {
    writeAtomic(abs, out);
  } catch (e) {
    return { ok: false, file: abs, reason: "写入失败：" + String((e && e.code) || e), backup };
  }
  return { ...plan, applied: true, backup };
}

export function encodingAction(params) {
  const p = params || {};
  const action = String(p.action || "inspect");
  const started = Date.now();
  const rootBase = p.cwd ? baseDir(p.cwd) : currentBase();
  const target = path.resolve(rootBase, String(p.path || "."));

  if (action === "convert") {
    if (!p.path) return { ok: false, action, reason: "缺少 path" };
    let st;
    try { st = fs.statSync(target); } catch { return { ok: false, action, reason: "路径不存在：" + target }; }
    if (!st.isFile()) return { ok: false, action, reason: "convert 只接单个文件；目录请先 inspect 再逐个确认" };
    return {
      action,
      allowOutside: p.allowOutside === true,
      ...convertFile(target, {
        to: p.to,
        encoding: p.encoding,
        confirm: p.confirm === true,
        backup: p.backup,
        allowOutside: p.allowOutside === true,
      }),
      elapsedMs: Date.now() - started,
    };
  }

  if (action !== "inspect") return { ok: false, action, reason: "action 只能是 inspect / convert" };
  if (!p.path) return { ok: false, action, reason: "缺少 path" };

  const maxFiles = Math.min(5000, Math.max(1, Math.trunc(Number(p.limit) || MAX_FILES)));
  const { files, error, truncated } = collect(target, maxFiles);
  if (error) return { ok: false, action, reason: error };

  const inspected = files.map(inspectFile);
  const filtered = p.mixedOnly === true ? inspected.filter((f) => f.mixed === true) : inspected;
  const show = Math.min(500, Math.max(1, Math.trunc(Number(p.show) || 50)));
  return {
    ok: true,
    action,
    root: target,
    baseDir: currentBase(),
    scanned: inspected.length,
    returned: filtered.length,
    truncated,
    summary: summarize(inspected),
    issues: {
      mixedEol: inspected.filter((f) => f.mixed === true && f.binary !== true).map((f) => f.file).slice(0, 30),
      nonUtf8: inspected.filter((f) => f.encoding === "non-utf8").map((f) => f.file).slice(0, 30),
      withBom: inspected.filter((f) => typeof f.bom === "string").map((f) => f.file).slice(0, 30),
      errors: inspected.filter((f) => f.error).map((f) => f.file).slice(0, 30),
    },
    files: filtered.slice(0, show),
    elapsedMs: Date.now() - started,
  };
}
