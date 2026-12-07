// 文件编码与行尾：Windows 上最常见的静默破坏源——CRLF 被改成 LF、UTF-8 被按 GBK 写回、
// 带 BOM 的 JSON 让解析器报「Unexpected token」。
//
// 设计取舍（写下来，避免以后重复讨论）：
// - inspect 只读文件头部 SAMPLE_BYTES：全库扫描时最坏 IO 从 GB 级降到百 MB 级。
//   EOL 与二进制判定在采样上做，返回值带 sampled 标记，说明这是采样结论而非全文结论。
// - convert 全文只读一次：同一份 buf 既做判定又做改写，避免两读之间文件被外部改动（TOCTOU）。
// - 任何写操作前校验目标位于工作区根内；越界须显式 allowOutside:true。
// - 备份名带毫秒且避重，COPYFILE_EXCL 兜底：同一秒内二次转换不会覆盖上一次的备份。
// - UTF-16 输出一律写 BOM：没有 BOM 的 UTF-16 会被 Windows 工具和 TextDecoder 当成 UTF-8 误读。
//   只改行尾时保留源字节序——不能把 BE 文件悄悄转成 LE。
import fs from "node:fs";
import path from "node:path";
import { currentBase, insideBase } from "../core/paths.js";

const MAX_BYTES = 4 * 1024 * 1024;   // convert 的单文件上限（要全文读写）
const SAMPLE_BYTES = 256 * 1024;     // inspect 的采样上限
const MAX_FILES = 2000;
// 只有文件上限时，几十万个空目录的树永远到不了 maxFiles，同步遍历照样把插件线程占满
const MAX_DIRS = 5000;
const DIR_COUNT_CAP = 5000;          // 单个目录最多数这么多条目，避免 System32 级目录拖死

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "target", ".next", ".nuxt", ".cache",
  "coverage", ".venv", "venv", "__pycache__", ".ops-ultra", ".idea", ".gradle",
  ".terraform", ".svn", ".hg", "vendor", "obj",
]);
// 点目录里确实常放源码的少数几个，其余点目录一律跳过（与依赖图工具的策略靠拢）
const DOT_ALLOW = new Set([".github", ".storybook", ".config"]);

// 常见二进制魔数：靠 NUL 比例判不出 PNG/JPEG（真实占比约 0.4%），魔数最可靠。
const MAGIC = [
  [0x89, 0x50, 0x4e, 0x47],             // PNG
  [0xff, 0xd8, 0xff],                   // JPEG
  [0x47, 0x49, 0x46, 0x38],             // GIF
  [0x50, 0x4b, 0x03, 0x04],             // zip / docx / jar
  [0x50, 0x4b, 0x05, 0x06],             // 空 zip
  [0x25, 0x50, 0x44, 0x46],             // PDF
  [0x7f, 0x45, 0x4c, 0x46],             // ELF
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0x1f, 0x8b],                         // gzip
  [0x42, 0x5a, 0x68],                   // bzip2
  [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], // xz
];

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function shouldSkipDir(name) {
  if (SKIP_DIRS.has(name)) return true;
  return name.startsWith(".") && !DOT_ALLOW.has(name);
}

/** 广度优先收集：深度优先会让「前 2000 个文件」全落在最深的一条链上，样本严重偏置。 */
function collect(target, maxFiles) {
  const out = [];
  const skipped = [];
  let st;
  try { st = fs.statSync(target); } catch { return { files: out, error: "路径不存在：" + target, truncated: false, truncatedBy: null, dirsVisited: 0, skipped }; }
  if (st.isFile()) return { files: [target], error: null, truncated: false, truncatedBy: null, dirsVisited: 1, skipped };
  if (!st.isDirectory()) return { files: out, error: "不是文件也不是目录：" + target, truncated: false, truncatedBy: null, dirsVisited: 0, skipped };
  const queue = [target];
  let head = 0;
  let truncatedBy = null;
  let dirsVisited = 0;
  while (head < queue.length) {
    if (dirsVisited >= MAX_DIRS) { truncatedBy = truncatedBy || "dirs"; break; }
    const dir = queue[head];
    head += 1;
    dirsVisited += 1;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      // 权限拒绝 / 长路径 / 目录被删：不能静默吞掉，否则「已全量扫描」是假的
      skipped.push({ dir, code: String((e && e.code) || e) });
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!shouldSkipDir(e.name)) queue.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (out.length >= maxFiles) { truncatedBy = "files"; break; }
      out.push(full);
    }
    if (truncatedBy !== null) break;
  }
  return { files: out, error: null, truncated: truncatedBy !== null, truncatedBy, dirsVisited, skipped };
}

function bomOf(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { encoding: "utf8", length: 3 };
  // UTF-32 的 BOM 以 FF FE 开头，必须先于 UTF-16 判定，否则会被当成 utf16le 解出 U+0000 前缀
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xfe && buf[2] === 0x00 && buf[3] === 0x00) return { encoding: "utf32le", length: 4 };
  if (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0xfe && buf[3] === 0xff) return { encoding: "utf32be", length: 4 };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { encoding: "utf16le", length: 2 };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { encoding: "utf16be", length: 2 };
  return { encoding: "none", length: 0 };
}

function isWide(encoding) {
  return encoding === "utf16le" || encoding === "utf16be" || encoding === "utf32le" || encoding === "utf32be";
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
  if (bom.encoding === "utf32le" || bom.encoding === "utf32be") {
    // 不提供 UTF-32 编解码：识别出来只为了让调用方拒绝改写，而不是当成 UTF-16 破坏掉
    return { text: null, encoding: bom.encoding, invalid: true };
  }
  const sample = opts && opts.sample === true;
  let body = buf.subarray(bom.length);
  if (sample) {
    if (isWide(bom.encoding)) body = body.subarray(0, body.length - (body.length % 2));
    else body = trimIncompleteUtf8(body);
  }
  try {
    const text = new TextDecoder(labelOf(bom), { fatal: true }).decode(body);
    return { text, encoding: bom.encoding !== "none" ? bom.encoding : "utf8", invalid: false };
  } catch {
    return { text: null, encoding: "non-utf8", invalid: true };
  }
}

function magicOf(buf, bom) {
  const body = buf.subarray(bom.length);
  for (const sig of MAGIC) {
    if (body.length < sig.length) continue;
    let hit = true;
    for (let i = 0; i < sig.length; i += 1) {
      if (body[i] !== sig[i]) { hit = false; break; }
    }
    if (hit) return sig;
  }
  return null;
}

/**
 * 二进制判定（三路，任一命中即二进制）：
 * ① 魔数表；② NUL 占比 > 2%（合法文本不含 NUL）；③ NUL + C0 控制符占比 > 5%。
 * UTF-16 / UTF-32 跳过 ②③：这些编码里 0x00 是正常的高位字节，按字节算会全判成二进制。
 */
function looksBinary(buf, bom) {
  if (magicOf(buf, bom) !== null) return true;
  if (isWide(bom.encoding)) return false;
  const body = buf.subarray(bom.length);
  const cap = Math.min(body.length, 65536);
  if (cap === 0) return false;
  let nul = 0;
  let ctrl = 0;
  for (let i = 0; i < cap; i += 1) {
    const b = body[i];
    if (b === 0x00) nul += 1;
    else if (b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f) ctrl += 1;
  }
  if (nul > 0 && nul / cap > 0.02) return true;
  return (nul + ctrl) / cap > 0.05;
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
  if (bom.encoding === "utf32le" || bom.encoding === "utf32be") {
    // UTF-32 每码元 4 字节：按单字节扫会把 0D 00 00 00 0A 00 00 00 拆成 cr+1、lf+1 → 误判 mixed
    const bigEndian = bom.encoding === "utf32be";
    const body = buf.subarray(bom.length);
    const usable = body.length - (body.length % 4);
    const unit = (i) => (bigEndian
      ? ((body[i] << 24) | (body[i + 1] << 16) | (body[i + 2] << 8) | body[i + 3])
      : ((body[i + 3] << 24) | (body[i + 2] << 16) | (body[i + 1] << 8) | body[i])) >>> 0;
    let crlf32 = 0;
    let lf32 = 0;
    let cr32 = 0;
    for (let i = 0; i < usable; i += 4) {
      const u = unit(i);
      if (u === 0x0d) {
        if (i + 4 < usable && unit(i + 4) === 0x0a) { crlf32 += 1; i += 4; } else cr32 += 1;
      } else if (u === 0x0a) lf32 += 1;
    }
    return { crlf: crlf32, lf: lf32, cr: cr32, ...kindsToEol(crlf32, lf32, cr32) };
  }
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

function countLines(text) {
  if (text === null || text === "") return 0;
  const parts = text.split(/\r\n|\r|\n/);
  return parts.length - (parts[parts.length - 1] === "" ? 1 : 0);
}

function readHead(file, size) {
  // 永不整文件读入：stat 与读取之间文件可能被别的进程写大，readFileSync 会把整个
  // 文件塞进内存 —— 而 >4MB 的文件本来就该走采样。固定只读 min(size, SAMPLE_BYTES)。
  const want = Number(size) || 0;
  const take = Math.min(Math.max(0, want), SAMPLE_BYTES);
  if (take === 0) return { buf: Buffer.alloc(0), sampled: false };
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(take);
    const n = fs.readSync(fd, buf, 0, take, 0);
    return { buf: buf.subarray(0, n), sampled: want > SAMPLE_BYTES };
  } finally {
    fs.closeSync(fd);
  }
}

/** 目录条目计数带上限：System32 级的目录有几千项，数完只为一行统计不值得。 */
function cappedCount(entries) {
  if (entries.length >= DIR_COUNT_CAP) return { count: DIR_COUNT_CAP, capped: true };
  return { count: entries.length, capped: false };
}

function inspectBuffer(buf, opts) {
  const bom = bomOf(buf);
  const dec = decodeBody(buf, bom, { sample: opts?.sample === true });
  const eol = eolStats(buf, bom);
  const binary = looksBinary(buf, bom);
  let encoding = bom.encoding !== "none" ? bom.encoding : dec.invalid ? "non-utf8" : "utf8";
  if (binary) encoding = "binary";
  return {
    bom: bom.encoding === "none" ? null : bom.encoding,
    bomBytes: bom.length,
    encoding,
    binary,
    decodable: dec.text !== null,
    text: dec.text,
    eol: eol.eol,
    crlf: eol.crlf,
    lf: eol.lf,
    cr: eol.cr,
    mixed: eol.mixed,
    lines: countLines(dec.text),
  };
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
  const info = inspectBuffer(buf, { sample: head.sampled });
  return {
    file,
    bytes: st.size,
    bom: info.bom,
    bomBytes: info.bomBytes,
    encoding: info.encoding,
    binary: info.binary,
    decodable: info.decodable,
    eol: info.eol,
    crlf: info.crlf,
    lf: info.lf,
    cr: info.cr,
    mixed: info.mixed,
    lines: info.lines,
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
  // 先 fsync 再 rename：只 rename 不落盘，掉电后可能留下空文件或半截内容
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清不掉也不掩盖真正的错误 */ }
    throw e;
  }
}

function encodeUtf16(text, endian) {
  const b = Buffer.from(text, "utf16le");
  if (endian === "utf16be" || endian === "be") b.swap16();
  return b;
}

function convertFile(file, opts) {
  const toEol = opts.to === "crlf" || opts.to === "lf" ? opts.to : null;
  const toEnc = opts.encoding === "utf8" || opts.encoding === "utf16le" ? opts.encoding : null;
  if (!toEol && !toEnc) return { ok: false, file, reason: "to 只能是 lf / crlf；encoding 只能是 utf8 / utf16le" };

  const abs = path.resolve(currentBase(), file);
  if (opts.allowOutside !== true && !insideBase(abs)) {
    return { ok: false, file: abs, reason: "路径在工作区外：" + abs + "；确需改写请显式传 allowOutside:true" };
  }

  // 符号链接先拒绝：写回走 rename，会把链接本身换成普通文件，真实目标反而不动
  try {
    if (fs.lstatSync(abs).isSymbolicLink()) {
      return { ok: false, file: abs, reason: "目标是符号链接：改写会用普通文件替换链接本身，请先确认真实路径" };
    }
  } catch (e) {
    return { ok: false, file: abs, reason: "读取文件状态失败：" + String((e && e.code) || e) };
  }

  // 只读一次：判定与改写用同一份字节，避免两读之间文件被编辑器改掉
  let buf;
  try { buf = fs.readFileSync(abs); } catch (e) { return { ok: false, file: abs, reason: "读取失败：" + String((e && e.code) || e) }; }
  if (buf.length > MAX_BYTES) return { ok: false, file: abs, reason: "文件 " + buf.length + " 字节，超过 4MB 改写上限（先用其它工具切分）" };

  const bom = bomOf(buf);
  if (bom.encoding === "utf32le" || bom.encoding === "utf32be") {
    return { ok: false, file: abs, reason: "UTF-32 文件，本工具不支持改写（强行按 UTF-16 写会破坏字节序）" };
  }
  if (looksBinary(buf, bom)) return { ok: false, file: abs, reason: "判定为二进制文件，拒绝改写" };

  const dec = decodeBody(buf, bom);
  if (dec.text === null) return { ok: false, file: abs, reason: "不是合法 UTF-8 / UTF-16，拒绝改写（避免按错误编码落盘）" };
  let text = dec.text;

  const srcEnc = bom.encoding === "utf16le" ? "utf16le" : bom.encoding === "utf16be" ? "utf16be" : "utf8";
  // 只改行尾时保留源编码与 BOM：不能把 BE 文件悄悄改成 LE
  const targetEnc = toEnc || (srcEnc === "utf8" ? "utf8" : srcEnc);
  // 与 inspect 同一份判定：mixed 就报 mixed，不拿「多数风格」冒充已有归一化结果
  const currentEol = inspectBuffer(buf, { sample: false }).eol;
  const targetEol = toEol || currentEol;

  if (toEol === "lf") text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  else if (toEol === "crlf") text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");

  const keepBom = bom.encoding === "utf8" && targetEnc === "utf8";
  const outBom = targetEnc === "utf16le" ? "utf16le" : targetEnc === "utf16be" ? "utf16be" : keepBom ? "utf8" : null;
  let out;
  if (targetEnc === "utf16le") {
    out = Buffer.concat([Buffer.from([0xff, 0xfe]), encodeUtf16(text, "le")]);
  } else if (targetEnc === "utf16be") {
    out = Buffer.concat([Buffer.from([0xfe, 0xff]), encodeUtf16(text, "be")]);
  } else {
    out = Buffer.concat([keepBom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(text, "utf8")]);
  }

  const changed = !out.equals(buf);
  const plan = {
    ok: true,
    file: abs,
    from: { encoding: srcEnc, eol: currentEol, bom: bom.encoding === "none" ? null : bom.encoding, bytes: buf.length },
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
    return { ok: false, file: abs, reason: "写入失败：" + String((e && e.code) || e) + "（目标可能被编辑器占用或只读）", backup };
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

  // limit:0 不能当「没给」：原来的 Number(p.limit) || MAX_FILES 会把 0 静默放大成全库扫描
  const limRaw = p.limit === undefined || p.limit === null || p.limit === "" ? NaN : Number(p.limit);
  const maxFiles = Number.isFinite(limRaw) ? Math.min(5000, Math.max(1, Math.trunc(limRaw))) : MAX_FILES;
  const { files, error, truncated, truncatedBy, dirsVisited, skipped } = collect(target, maxFiles);
  if (error) return { ok: false, action, reason: error };

  const inspected = files.map(inspectFile);
  const filtered = p.mixedOnly === true ? inspected.filter((f) => f.mixed === true) : inspected;
  const showRaw = p.show === undefined || p.show === null || p.show === "" ? NaN : Number(p.show);
  const show = Number.isFinite(showRaw) ? Math.min(500, Math.max(1, Math.trunc(showRaw))) : 50;
  const notes = [];
  if (truncatedBy === "files") notes.push("文件数达到 limit(" + maxFiles + ")，统计仅覆盖已扫描的前 " + files.length + " 个文件（广度优先），不是全库结论");
  if (truncatedBy === "dirs") notes.push("目录数达到上限(" + MAX_DIRS + ")，遍历提前终止：只进入过 " + dirsVisited + " 个目录，不是全库结论");
  if (skipped.length) notes.push("有 " + skipped.length + " 个目录无法读取（" + skipped[0].code + "），统计不完整");
  return {
    ok: true,
    action,
    root: target,
    baseDir: currentBase(),
    scanned: inspected.length,
    returned: filtered.length,
    truncated,
    truncatedBy,
    dirsVisited,
    skippedDirs: skipped.length,
    skippedSample: skipped.slice(0, 5),
    note: notes.length ? notes.join("；") : null,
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
