// 文本编解码：base64 / base64url / url / hex / uuid。
//
// 为什么单开一个工具而不是塞进 ultra_encoding：ultra_encoding 处理的是「文件字节级编码」
// （BOM / UTF-16 / GBK / 行尾），这里的输入输出都是内存字符串，参数与失败语义完全不同。
// 混在一起会让 inspect 的参数表在「你要不要看文件」和「你要不要转字符串」之间摇摆。
//
// 设计取舍：
// - 全部零依赖、纯函数；不读文件、不写文件、不联网。
// - decode 严格校验：base64 用 Node 的解码器但先做字符集预检（Node 会静默丢弃非法字符），
//   hex 要求偶数长度且只含 0-9a-f；url 用 decodeURIComponent 并捕获 URIError。
// - uuid 不需要 input；其余 format 缺 input 直接报错，而不是把 undefined 编码成 "undefined"。
// - 大输入有上限：编码结果可能膨胀 4/3 或 2 倍，超过 8 MiB 的输入拒绝，避免一次调用把句柄堆满。
import crypto from "node:crypto";

const MAX_INPUT = 8 * 1024 * 1024;

const FORMATS = new Set(["base64", "base64url", "url", "hex", "uuid"]);

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]*={0,2}$/;
const HEX_RE = /^[0-9a-fA-F]*$/;

function fail(message) {
  return { ok: false, error: message };
}

/** 严格 base64 预检：长度需为 4 的倍数、填充符只在末尾。Node 的 Buffer 会静默跳过非法字符。 */
function assertBase64(text, urlSafe) {
  const body = text.replace(/\s+/g, "");
  const re = urlSafe ? BASE64URL_RE : BASE64_RE;
  if (!re.test(body)) return "不是合法的 " + (urlSafe ? "base64url" : "base64") + " 文本";
  if (body.length % 4 === 1) return "长度不是 4 的倍数（尾部不完整）";
  return null;
}

export function codec({ action, format, input } = {}) {
  const fmt = String(format || "").trim();
  if (!FORMATS.has(fmt)) return fail("format 须为 " + [...FORMATS].join(" / "));
  const text = input === undefined || input === null ? "" : String(input);
  if (text.length > MAX_INPUT) return fail("输入超过 " + MAX_INPUT + " 字节上限");

  if (action === "encode") {
    if (fmt === "uuid") {
      if (text) return fail("uuid 不需要 input（每次调用生成一个新的 v4 UUID）");
      return { ok: true, format: "uuid", result: crypto.randomUUID(), bytes: 16 };
    }
    if (!text) return fail("encode 需要 input");
    if (fmt === "base64") {
      const out = Buffer.from(text, "utf8").toString("base64");
      return { ok: true, format: fmt, result: out, bytes: Buffer.byteLength(text, "utf8"), outBytes: out.length };
    }
    if (fmt === "base64url") {
      const out = Buffer.from(text, "utf8").toString("base64url");
      return { ok: true, format: fmt, result: out, bytes: Buffer.byteLength(text, "utf8"), outBytes: out.length };
    }
    if (fmt === "hex") {
      const out = Buffer.from(text, "utf8").toString("hex");
      return { ok: true, format: fmt, result: out, bytes: Buffer.byteLength(text, "utf8"), outBytes: out.length };
    }
    const out = encodeURIComponent(text);
    return { ok: true, format: fmt, result: out, bytes: Buffer.byteLength(text, "utf8"), outBytes: out.length };
  }

  if (action === "decode") {
    if (fmt === "uuid") return fail("uuid 只能 encode（生成），不能 decode");
    // 空串是合法输入（空 base64 / 空 hex 解码成空串），只有 undefined/null 才算缺失。
    if (input === undefined || input === null) return fail("decode 需要 input");
    const body = text.trim();
    if (fmt === "base64" || fmt === "base64url") {
      const problem = assertBase64(body, fmt === "base64url");
      if (problem) return fail(problem);
      if (body.length === 0) return { ok: true, format: fmt, result: "", bytes: 0 };
      const buf = Buffer.from(body, fmt === "base64url" ? "base64url" : "base64");
      return { ok: true, format: fmt, result: buf.toString("utf8"), bytes: buf.length, lossless: Buffer.from(buf.toString("utf8"), "utf8").equals(buf) };
    }
    if (fmt === "hex") {
      if (!HEX_RE.test(body)) return fail("不是合法的 hex（只允许 0-9a-fA-F）");
      if (body.length % 2 !== 0) return fail("hex 长度必须是偶数");
      if (body.length === 0) return { ok: true, format: fmt, result: "", bytes: 0 };
      const buf = Buffer.from(body, "hex");
      return { ok: true, format: fmt, result: buf.toString("utf8"), bytes: buf.length, lossless: Buffer.from(buf.toString("utf8"), "utf8").equals(buf) };
    }
    try {
      return { ok: true, format: fmt, result: decodeURIComponent(body), bytes: Buffer.byteLength(body, "utf8") };
    } catch {
      return fail("不是合法的 url 编码（百分号序列不完整）");
    }
  }

  return fail("action 须为 encode / decode");
}
