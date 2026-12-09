// 表格直读：CSV / TSV / 分号 / 竖线分隔，RFC4180 引号与字段内换行，按列切片。
// OPS 的 ops_read_table 只回字符串单元格；这里额外做：分隔符自动探测、列名去重、列选择、值裁剪，
// 并且走同一套编码探测（GBK 导出的 CSV 在国内是常态，OPS 遇到会直接跳过）。
import fs from "node:fs";
import path from "node:path";
import { currentBase } from "../core/paths.js";
import { decodeBytes } from "./files.js";

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_LIMIT = 5000;
const DEFAULT_LIMIT = 200;

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** RFC4180 状态机解析：引号内可含分隔符与换行，"" 表示一个字面引号。 */
export function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === "") { inQuotes = true; i++; continue; }
    if (c === delim) { row.push(cell); cell = ""; i++; continue; }
    if (c === "\r") {
      // \r\n 与裸 \r 都当行尾；\r\n 只记一次
      if (text[i + 1] === "\n") i++;
      row.push(cell); cell = ""; rows.push(row); row = []; i++; continue;
    }
    if (c === "\n") { row.push(cell); cell = ""; rows.push(row); row = []; i++; continue; }
    cell += c; i++;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  // 末尾空行（文件以换行结束）不算一行数据
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows.pop();
  return rows;
}

function detectDelimiter(text) {
  const lines = text.split(/\r\n|\r|\n/).slice(0, 30).filter((l) => l.trim() !== "");
  if (!lines.length) return ",";
  const cands = [",", "\t", ";", "|"];
  let best = ",";
  let bestScore = -1;
  for (const d of cands) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const freq = new Map();
    for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    let mode = 0;
    let modeCount = 0;
    for (const [k, v] of freq) if (v > modeCount || (v === modeCount && k > mode)) { mode = k; modeCount = v; }
    if (mode === 0) continue;
    const consistent = modeCount / counts.length;
    const score = consistent * Math.min(mode, 24);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

function uniqueNames(names) {
  const seen = new Map();
  return names.map((raw, i) => {
    let name = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!name) name = "col" + (i + 1);
    const n = seen.get(name) || 0;
    seen.set(name, n + 1);
    return n === 0 ? name : name + "_" + (n + 1);
  });
}

export function tableAction(params = {}) {
  const p = params || {};
  const root = baseDir(p.cwd);
  let text;
  let source = null;
  if (p.text !== undefined && p.text !== null && String(p.text) !== "") {
    text = String(p.text);
    source = "inline";
  } else if (p.path) {
    const abs = path.resolve(root, String(p.path));
    let buf;
    try { buf = fs.readFileSync(abs); } catch (e) {
      return { ok: false, reason: "读取失败：" + String((e && e.message) || e), columns: [], rows: [] };
    }
    if (buf.length > MAX_BYTES) return { ok: false, reason: "超过表格上限 " + MAX_BYTES + " 字节（实际 " + buf.length + "）；请先切分文件", columns: [], rows: [] };
    const dec = decodeBytes(buf);
    if (!dec.ok) return { ok: false, reason: "无法解码：" + (dec.reason || dec.encoding), columns: [], rows: [] };
    text = dec.text;
    source = path.relative(root, abs).split(path.sep).join("/");
    if (dec.encoding !== "utf8") source += " [" + dec.encoding + "]";
  } else {
    return { ok: false, reason: "需要 path 或 text（二者之一）", columns: [], rows: [] };
  }

  const delimParam = p.delimiter === undefined || p.delimiter === null || p.delimiter === "auto" ? null : String(p.delimiter);
  const delimiter = delimParam && delimParam !== "custom" ? delimParam : detectDelimiter(text);
  const raw = parseDelimited(text, delimiter);
  if (!raw.length) return { ok: false, reason: "没有解析出任何行（空文件或分隔符不匹配）", delimiter, columns: [], rows: [] };

  const width = raw.reduce((m, r) => Math.max(m, r.length), 0);
  const headerMode = p.header === false ? false : true;
  let header = null;
  let dataRows = raw;
  if (headerMode) {
    // 首行不像表头（全是数字）时退回「无表头」，否则会把第一行数据吃掉
    const first = raw[0];
    const numeric = first.filter((v) => v !== "" && /^[-+]?[\d.,]+$/.test(v.trim())).length;
    const looksHeader = numeric < Math.max(1, Math.floor(first.length / 2));
    if (looksHeader) {
      header = uniqueNames(first);
      dataRows = raw.slice(1);
    }
  }
  // 表头可能比数据窄（尾部空列，或被某一行撑宽）：不补合成列名的话，多出来的列会被静默丢弃
  const base = header || [];
  const names = uniqueNames(Array.from({ length: width }, (_v, i) => (base[i] === undefined ? "" : base[i])));
  const columns = names.map((name, i) => ({ index: i, name }));

  let select = null;
  if (Array.isArray(p.columns) && p.columns.length) {
    select = p.columns.map((c) => {
      if (typeof c === "number" || /^\d+$/.test(String(c))) {
        const idx = Number(c);
        return idx >= 0 && idx < names.length ? idx : -1;
      }
      return names.indexOf(String(c));
    }).filter((i) => i >= 0);
    if (!select.length) return { ok: false, reason: "columns 一个都没匹配上（可用列名：" + names.join(", ") + "）", delimiter, columns, rows: [] };
  }

  const maxCell = clampInt(p.maxCellChars, 200, 4, 4000);
  const offset = clampInt(p.offset, 1, 1, 1e9) - 1;
  const limit = clampInt(p.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const page = dataRows.slice(offset, offset + limit);
  const rows = page.map((r) => {
    if (select) {
      const o = {};
      for (const i of select) o[names[i]] = clipCell(r[i], maxCell);
      return o;
    }
    const o = {};
    for (let i = 0; i < names.length; i++) o[names[i]] = clipCell(r[i], maxCell);
    return o;
  });

  return {
    ok: true,
    tool: "ultra_table",
    source,
    delimiter: delimiter === "\t" ? "\\t" : delimiter,
    delimiterChar: delimiter,
    hasHeader: headerMode && header !== null,
    columns,
    width,
    totalRows: dataRows.length,
    returned: rows.length,
    offset: offset + 1,
    nextOffset: offset + rows.length < dataRows.length ? offset + rows.length + 1 : null,
    truncated: offset + rows.length < dataRows.length,
    raggedRows: dataRows.filter((r) => r.length !== width).length,
    rows,
  };
}

function clipCell(v, max) {
  const s = v === undefined || v === null ? "" : String(v);
  return s.length > max ? s.slice(0, max) + "…" : s;
}
