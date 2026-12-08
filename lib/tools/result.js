// 有界结果引用：把大结果存起来，按字节预算分页取回。
// 存在的理由很实际 —— 一次读 30 个文件或 4000 条 grep 命中，全塞进一次响应会挤爆上下文；
// 但它又不能只存在于一次调用里，否则用户想「看第 300 条」就得重跑一遍。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { currentBase } from "../core/paths.js";

const MAX_ITEMS = 10000;
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;
const RESULTS_DIR = ".ops-ultra/results";
const DEFAULT_TTL = 24 * 3600 * 1000;
const MAX_TTL = 7 * 24 * 3600 * 1000;

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function resultsDir(base) {
  return path.join(base, RESULTS_DIR);
}

function safeId(id) {
  return String(id || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
}

function fileOf(base, id) {
  return path.join(resultsDir(base), safeId(id) + ".json");
}

function readRef(base, id) {
  try { return JSON.parse(fs.readFileSync(fileOf(base, id), "utf8")); } catch { return null; }
}

function expired(ref) {
  if (!ref || !ref.expiresAt) return false;
  return Date.parse(ref.expiresAt) < Date.now();
}

export function resultAction(params = {}) {
  const p = params || {};
  const base = baseDir(p.cwd);
  const action = String(p.action || "page").toLowerCase();

  if (action === "put") {
    const items = p.items === undefined ? undefined : p.items;
    if (items === undefined) return { ok: false, tool: "ultra_result", reason: "put 需要 items（数组或对象）" };
    const arr = Array.isArray(items) ? items : [items];
    if (arr.length > MAX_ITEMS) return { ok: false, tool: "ultra_result", reason: "items 超过 " + MAX_ITEMS + " 项（收到 " + arr.length + "）" };
    const fields = Array.isArray(p.fields) ? p.fields.map(String).slice(0, 32) : null;
    const body = {
      id: "r-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex"),
      createdAt: new Date().toISOString(),
      count: arr.length,
      fields,
      items: fields ? arr.map((it) => pickFields(it, fields)) : arr,
    };
    const text = JSON.stringify(body);
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_SNAPSHOT_BYTES) {
      return { ok: false, tool: "ultra_result", reason: "快照 " + bytes + " 字节超过上限 " + MAX_SNAPSHOT_BYTES + "；请先用 fields 收窄，或分批 put" };
    }
    const ttlMs = clampInt(p.ttlMs, DEFAULT_TTL, 0, MAX_TTL);
    body.expiresAt = new Date(Date.now() + ttlMs).toISOString();
    try {
      fs.mkdirSync(resultsDir(base), { recursive: true });
      fs.writeFileSync(fileOf(base, body.id), JSON.stringify(body));
    } catch (e) {
      return { ok: false, tool: "ultra_result", reason: "写入失败：" + String((e && e.message) || e) };
    }
    return {
      ok: true, tool: "ultra_result", action, id: body.id, count: body.count, bytes, fields,
      expiresAt: body.expiresAt,
      hint: "取回：action=page, id=" + body.id + ", offset=1, limit=64",
    };
  }

  if (action === "page") {
    if (!p.id) return { ok: false, tool: "ultra_result", reason: "page 需要 id" };
    const ref = readRef(base, p.id);
    if (!ref) return { ok: false, tool: "ultra_result", reason: "找不到结果 " + p.id + "（可能已 release 或过期）" };
    if (expired(ref)) {
      try { fs.rmSync(fileOf(base, p.id), { force: true }); } catch { /* 过期清理失败不影响回答 */ }
      return { ok: false, tool: "ultra_result", reason: "结果 " + p.id + " 已于 " + ref.expiresAt + " 过期" };
    }
    const items = Array.isArray(ref.items) ? ref.items : [ref.items];
    const offset = clampInt(p.offset, 1, 1, MAX_ITEMS) - 1;
    const limit = clampInt(p.limit, 64, 1, 1000);
    const maxBytes = clampInt(p.maxBytes, 16384, 512, 65536);
    const fields = Array.isArray(p.fields) ? p.fields.map(String).slice(0, 32) : ref.fields;
    const out = [];
    let bytes = 2;
    let cut = false;
    for (let i = offset; i < items.length && out.length < limit; i++) {
      const item = fields ? pickFields(items[i], fields) : items[i];
      const enc = JSON.stringify(item);
      const size = Buffer.byteLength(enc, "utf8") + 1;
      if (bytes + size > maxBytes && out.length > 0) { cut = true; break; }
      out.push(item);
      bytes += size;
    }
    const nextOffset = offset + out.length < items.length ? offset + out.length + 1 : null;
    return {
      ok: true, tool: "ultra_result", action, id: ref.id, total: items.length,
      offset: offset + 1, returned: out.length, bytes, nextOffset,
      truncated: cut || nextOffset !== null,
      truncatedBy: cut ? "byte-budget(" + maxBytes + ")" : (nextOffset !== null ? "limit(" + limit + ")" : null),
      items: out,
    };
  }

  if (action === "release") {
    if (!p.id) return { ok: false, tool: "ultra_result", reason: "release 需要 id" };
    const exists = fs.existsSync(fileOf(base, p.id));
    try { fs.rmSync(fileOf(base, p.id), { force: true }); } catch (e) {
      return { ok: false, tool: "ultra_result", reason: "删除失败：" + String((e && e.message) || e) };
    }
    return { ok: true, tool: "ultra_result", action, id: p.id, released: exists };
  }

  if (action === "list") {
    let names = [];
    try { names = fs.readdirSync(resultsDir(base)).filter((n) => n.endsWith(".json")); } catch { return { ok: true, tool: "ultra_result", results: [] }; }
    const rows = [];
    for (const n of names) {
      const ref = readRef(base, n.replace(/\.json$/, ""));
      if (!ref) continue;
      rows.push({ id: ref.id, count: ref.count, createdAt: ref.createdAt, expiresAt: ref.expiresAt || null, expired: expired(ref), bytes: fs.statSync(fileOf(base, ref.id)).size });
    }
    rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return { ok: true, tool: "ultra_result", action, count: rows.length, results: rows };
  }

  if (action === "prune") {
    let names = [];
    try { names = fs.readdirSync(resultsDir(base)).filter((n) => n.endsWith(".json")); } catch { return { ok: true, tool: "ultra_result", pruned: 0 }; }
    let pruned = 0;
    for (const n of names) {
      const ref = readRef(base, n.replace(/\.json$/, ""));
      if (!ref || expired(ref)) {
        try { fs.rmSync(path.join(resultsDir(base), n), { force: true }); pruned++; } catch { /* 单个失败继续 */ }
      }
    }
    return { ok: true, tool: "ultra_result", action, pruned };
  }

  return { ok: false, tool: "ultra_result", reason: "未知 action：" + action + "（put/page/release/list/prune）" };
}

function pickFields(item, fields) {
  if (item === null || typeof item !== "object") return item;
  const o = {};
  for (const f of fields) o[f] = item[f] === undefined ? null : item[f];
  return o;
}
