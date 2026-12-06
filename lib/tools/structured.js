// 结构化数据：JSON / YAML / CSV 的查询、路径取值、校验与格式互转。
// JSON 与 CSV 用原生实现；YAML 依赖本机 python 的 PyYAML，缺失时明确给出安装命令而不是假装支持。
import fs from "node:fs";
import path from "node:path";
import { run, hasCommand, clip } from "../core/exec.js";
import { currentBase } from "../core/paths.js";

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function readFileSafe(file, cwd) {
  const full = path.resolve(baseDir(cwd), String(file || ""));
  if (!file) throw new Error("file 不能为空");
  const text = fs.readFileSync(full, "utf8").replace(/^\uFEFF/, "");
  return { full, text };
}

function extOf(file) {
  const e = path.extname(String(file || "")).toLowerCase();
  if (e === ".yml" || e === ".yaml") return "yaml";
  if (e === ".json" || e === ".jsonc") return "json";
  if (e === ".csv" || e === ".tsv") return e === ".tsv" ? "tsv" : "csv";
  return "text";
}

// 路径语法：a.b[0].c / $[0].name / a.*.b
export function parsePointer(pointer) {
  const raw = String(pointer || "").trim().replace(/^\$/, "").replace(/^\./, "");
  if (!raw) return [];
  const parts = [];
  let buf = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === ".") { if (buf) { parts.push(buf); buf = ""; } continue; }
    if (ch === "[") {
      if (buf) { parts.push(buf); buf = ""; }
      const end = raw.indexOf("]", i);
      if (end === -1) throw new Error("路径里的 [ 没有闭合：" + pointer);
      const inner = raw.slice(i + 1, end).trim();
      if (inner !== "*") {
        // a[x] 这种非法索引若变成 NaN，取值会静默返回 null，排查代价极高
        const idx = Number(inner);
        if (!Number.isInteger(idx) || idx < 0) throw new Error("路径里的索引不是非负整数：[" + inner + "]");
        parts.push(idx);
      } else {
        parts.push("*");
      }
      i = end;
      continue;
    }
    buf += ch;
  }
  if (buf) parts.push(buf);
  return parts;
}

export function pointerGet(value, parts) {
  let cur = value;
  // 用下标循环而不是 for-of + parts.indexOf(part)：路径里出现两个以上 * 时，
  // indexOf 总是返回第一个 * 的位置，第二段通配符会拿错剩余路径。
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const rest = parts.slice(i + 1);
    if (part === "*") {
      if (Array.isArray(cur)) return cur.map((_, idx) => pointerGet(cur, [idx, ...rest]));
      if (cur && typeof cur === "object") return Object.fromEntries(Object.keys(cur).map((k) => [k, pointerGet(cur, [k, ...rest])]));
      return null;
    }
    if (cur === null || cur === undefined) return null;
    if (typeof part === "number") {
      if (!Array.isArray(cur)) return null;
      cur = cur[part];
    } else {
      if (typeof cur !== "object" || Array.isArray(cur)) return null;
      cur = cur[part];
    }
  }
  return cur === undefined ? null : cur;
}

export function pointerSet(rootObj, parts, value) {
  if (!parts.length) return value;
  // 原型链污染防护：写 __proto__/constructor/prototype 会改掉同进程所有对象的行为
  for (const p of parts) {
    if (typeof p === "string" && (p === "__proto__" || p === "constructor" || p === "prototype")) {
      throw new Error("路径里不允许出现 " + p + "（会污染原型链）");
    }
  }
  let cur = rootObj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    const next = parts[i + 1];
    const wantArr = typeof next === "number";
    if (key === "*") throw new Error("* 只能用于读取，不能用于写入");
    if (typeof key === "number") {
      if (!Array.isArray(cur)) throw new Error("路径第 " + (i + 1) + " 段是索引但当前节点不是数组");
      if (cur[key] === null || cur[key] === undefined) cur[key] = wantArr ? [] : {};
      cur = cur[key];
    } else {
      if (cur === null || typeof cur !== "object" || Array.isArray(cur)) throw new Error("路径第 " + (i + 1) + " 段要求对象");
      if (cur[key] === null || cur[key] === undefined) cur[key] = wantArr ? [] : {};
      cur = cur[key];
    }
  }
  const last = parts[parts.length - 1];
  if (typeof last === "number") {
    if (!Array.isArray(cur)) throw new Error("末段是索引但父节点不是数组");
    cur[last] = value;
  } else {
    if (cur === null || typeof cur !== "object") throw new Error("末段是键但父节点不是对象");
    cur[last] = value;
  }
  return rootObj;
}

export function parseCsv(text, delimiter = ",") {
  const delim = delimiter === "\t" ? "\t" : delimiter;
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; continue; }
    if (ch === delim) { row.push(field); field = ""; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    if (ch === "\r") continue;
    field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function toCsv(rows, delim = ",") {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return rows.map((r) => r.map(esc).join(delim)).join("\n") + "\n";
}

const PY_BRIDGE = String.raw`import sys, json, base64
mode = sys.argv[1]
raw = base64.b64decode(sys.stdin.buffer.read()).decode("utf-8")
try:
    import yaml
except Exception:
    sys.stderr.write("NO_PYYAML")
    sys.exit(3)
if mode == "load":
    data = yaml.safe_load(raw)
    sys.stdout.write(json.dumps(data, ensure_ascii=False))
elif mode == "dump":
    data = json.loads(raw)
    sys.stdout.write(yaml.safe_dump(data, allow_unicode=True, sort_keys=False, default_flow_style=False))
else:
    sys.stderr.write("bad mode")
    sys.exit(4)`;

async function yamlBridge(mode, text) {
  if (!hasCommand("python")) return { ok: false, reason: "本机没有 python，无法解析 YAML", install: "winget install Python.Python.3.12" };
  const payload = Buffer.from(text, "utf8").toString("base64");
  // 载荷必须走 stdin：作为命令行参数会撞 Windows 32K 上限，43KB 的 YAML 就 spawn ENAMETOOLONG（P0-3）
  // clip:false 必须给：写回路径会把 r.stdout 原样落盘，截断标记会直接损坏文件（P0-1）
  const r = await run("python", ["-X", "utf8", "-c", PY_BRIDGE, mode], { input: payload, timeoutMs: 60000, maxBuffer: 64 * 1024 * 1024, clip: false });
  if (r.ok) return { ok: true, text: String(r.stdout) };
  if (String(r.stderr || "").includes("NO_PYYAML")) {
    return { ok: false, reason: "python 缺少 PyYAML", install: "python -m pip install pyyaml" };
  }
  return { ok: false, reason: "python 处理 YAML 失败", detail: clip(String(r.stderr || r.error || ""), 1200) };
}

function parseByExt(text, kind) {
  if (kind === "json") return JSON.parse(text);
  if (kind === "csv" || kind === "tsv") {
    const rows = parseCsv(text, kind === "tsv" ? "\t" : ",");
    if (!rows.length) return [];
    const header = rows[0];
    return rows.slice(1).map((r) => {
      const o = {};
      header.forEach((h, i) => { o[h] = i < r.length ? r[i] : ""; });
      return o;
    });
  }
  throw new Error("该格式需要异步解析");
}

function stringifyByExt(value, kind) {
  if (kind === "json") return JSON.stringify(value, null, 2) + "\n";
  if (kind === "csv" || kind === "tsv") {
    const arr = Array.isArray(value) ? value : [value];
    const cols = [];
    for (const row of arr) {
      if (row && typeof row === "object" && !Array.isArray(row)) for (const k of Object.keys(row)) if (!cols.includes(k)) cols.push(k);
    }
    const rows = [cols];
    for (const row of arr) {
      if (row && typeof row === "object" && !Array.isArray(row)) rows.push(cols.map((c) => (row[c] === undefined ? "" : row[c])));
      else rows.push([Array.isArray(row) ? row.join(",") : row]);
    }
    return toCsv(rows, kind === "tsv" ? "\t" : ",");
  }
  throw new Error("无法序列化为 " + kind);
}

export async function structuredAction(params = {}) {
  const p = params || {};
  const action = String(p.action || "get");
  const cwd = p.cwd;

  if (action === "validate") {
    let full, text;
    try { ({ full, text } = readFileSafe(p.file, cwd)); } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
    const kind = extOf(full);
    if (kind === "json") {
      try { JSON.parse(text); return { ok: true, file: full, format: "json", valid: true }; }
      catch (e) {
        const msg = String((e && e.message) || e);
        const m = msg.match(/at position (\d+)/) || msg.match(/line (\d+)/);
        return { ok: false, file: full, format: "json", valid: false, reason: msg, position: m ? Number(m[1]) : null };
      }
    }
    if (kind === "yaml") {
      const r = await yamlBridge("load", text);
      return r.ok ? { ok: true, file: full, format: "yaml", valid: true } : { ok: false, file: full, format: "yaml", valid: false, reason: r.reason, detail: r.detail || null, install: r.install || null };
    }
    if (kind === "csv" || kind === "tsv") {
      const rows = parseCsv(text, kind === "tsv" ? "\t" : ",");
      const width = rows.length ? rows[0].length : 0;
      const ragged = rows.filter((r) => r.length !== width).length;
      return { ok: true, file: full, format: kind, valid: ragged === 0, rows: Math.max(0, rows.length - 1), columns: width, raggedRows: ragged };
    }
    return { ok: false, file: full, format: kind, reason: "不支持的格式（.json/.yaml/.csv/.tsv）" };
  }

  let full, text;
  try { ({ full, text } = readFileSafe(p.file, cwd)); } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
  const kind = extOf(full);

  let data;
  if (kind === "json") {
    try { data = JSON.parse(text); } catch (e) { return { ok: false, reason: "JSON 解析失败：" + String((e && e.message) || e) }; }
  } else if (kind === "csv" || kind === "tsv") {
    data = parseByExt(text, kind);
  } else if (kind === "yaml") {
    const r = await yamlBridge("load", text);
    if (!r.ok) return { ok: false, reason: r.reason, install: r.install || null, detail: r.detail || null };
    try { data = JSON.parse(r.text); } catch (e) { return { ok: false, reason: "YAML 转 JSON 失败：" + String((e && e.message) || e) }; }
  } else {
    return { ok: false, reason: "不支持的格式（.json/.yaml/.csv/.tsv）" };
  }

  if (action === "keys") {
    if (Array.isArray(data)) return { ok: true, file: full, format: kind, type: "array", length: data.length, sampleKeys: data[0] && typeof data[0] === "object" ? Object.keys(data[0]) : [] };
    if (data && typeof data === "object") return { ok: true, file: full, format: kind, type: "object", keys: Object.keys(data), count: Object.keys(data).length };
    return { ok: true, file: full, format: kind, type: typeof data, value: data };
  }

  if (action === "get") {
    let parts;
    try { parts = parsePointer(p.pointer || p.path || ""); } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
    const value = pointerGet(data, parts);
    const rendered = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return {
      ok: true, file: full, format: kind, pointer: p.pointer || p.path || "",
      type: Array.isArray(value) ? "array" : value === null ? "null" : typeof value,
      value: value === undefined ? null : value,
      rendered: rendered === undefined ? "null" : clip(rendered, 8000),
      truncated: String(rendered || "").length > 8000,
    };
  }

  if (action === "set") {
    if (p.confirm !== true) return { ok: false, reason: "set 会改文件，需要 confirm:true", file: full };
    let parts, value;
    try { parts = parsePointer(p.pointer || p.path || ""); } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
    try { value = typeof p.value === "string" ? JSON.parse(p.value) : p.value; } catch { value = p.value; }
    let updated;
    try { updated = pointerSet(data, parts, value); } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
    let out;
    if (kind === "yaml") {
      const r = await yamlBridge("dump", JSON.stringify(updated));
      if (!r.ok) return { ok: false, reason: r.reason, install: r.install || null };
      out = r.text;
    } else {
      out = stringifyByExt(updated, kind);
    }
    const tmp = full + ".ops-ultra." + process.pid + ".tmp";
    fs.writeFileSync(tmp, out, "utf8");
    fs.renameSync(tmp, full);
    return { ok: true, file: full, format: kind, pointer: p.pointer || p.path || "", wrote: true, bytes: Buffer.byteLength(out) };
  }

  if (action === "convert") {
    const to = String(p.to || "").toLowerCase();
    if (!["json", "yaml", "csv"].includes(to)) return { ok: false, reason: "to 只能是 json / yaml / csv" };
    let out;
    if (to === "yaml") {
      const r = await yamlBridge("dump", JSON.stringify(data));
      if (!r.ok) return { ok: false, reason: r.reason, install: r.install || null };
      out = r.text;
    } else if (to === "csv") {
      out = stringifyByExt(data, "csv");
    } else {
      out = stringifyByExt(data, "json");
    }
    if (p.out) {
      const dest = path.resolve(baseDir(cwd), String(p.out));
      const tmp = dest + ".ops-ultra." + process.pid + ".tmp";
      fs.writeFileSync(tmp, out, "utf8");
      fs.renameSync(tmp, dest);
      return { ok: true, from: kind, to, out: dest, bytes: Buffer.byteLength(out) };
    }
    return { ok: true, from: kind, to, bytes: Buffer.byteLength(out), rendered: clip(out, 8000), truncated: out.length > 8000 };
  }

  return { ok: false, reason: "未知 action：" + action + "（可选 get/keys/validate/set/convert）" };
}
