// 数据类能力：SQLite 直连（node:sqlite，零依赖）、归档安全解压、哈希。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { run, clip } from "../core/exec.js";

let sqliteMod = null;
async function sqlite() {
  if (sqliteMod !== null) return sqliteMod;
  try { sqliteMod = await import("node:sqlite"); } catch { sqliteMod = false; }
  return sqliteMod;
}

const READ_ONLY_SQL = /^\s*(select|with|pragma|explain)\b/i;

export async function dbAction(params = {}) {
  const action = String(params.action || "query");
  const file = path.resolve(params.db || params.path || "");
  if (!file) return { ok: false, reason: "缺少 db 路径" };
  if (!fs.existsSync(file) && action !== "exec") return { ok: false, reason: "数据库不存在：" + file + "（用 action=exec 可新建）" };
  const mod = await sqlite();
  if (!mod) return { ok: false, backend: "none", reason: "当前 Node 没有 node:sqlite（需 >= 22.5）且本机没有 sqlite3 CLI。" };
  const readOnly = action === "query" || action === "tables" || action === "schema";
  let db;
  try { db = new mod.DatabaseSync(file, { readOnly }); } catch (e) { return { ok: false, reason: String(e.message || e) }; }
  try {
    if (action === "tables") {
      const rows = db.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").all();
      return { ok: true, backend: "node:sqlite", db: file, count: rows.length, tables: rows };
    }
    if (action === "schema") {
      const name = String(params.table || "");
      if (!name) return { ok: false, reason: "schema 需要 table 名" };
      const rows = db.prepare("PRAGMA table_info(" + JSON.stringify(name) + ")").all();
      return { ok: true, backend: "node:sqlite", db: file, table: name, columns: rows };
    }
    const sql = String(params.sql || "").trim();
    if (!sql) return { ok: false, reason: "缺少 sql" };
    if (action === "query") {
      if (!READ_ONLY_SQL.test(sql) && params.allowWrite !== true) {
        return { ok: false, reason: "query 只接受 SELECT/WITH/PRAGMA/EXPLAIN；写入请用 action=exec 且 confirm=true。" };
      }
      if (READ_ONLY_SQL.test(sql)) {
        const rows = db.prepare(sql).all();
        const limit = Math.max(1, Math.min(Number(params.limit) || 200, 2000));
        const sliced = rows.slice(0, limit);
        return { ok: true, backend: "node:sqlite", db: file, rowCount: rows.length, truncated: rows.length > limit, rows: sliced };
      }
    }
    if (action === "exec") {
      if (params.confirm !== true) return { ok: false, reason: "exec 会修改数据库，需 confirm:true。", sql };
      db.exec(sql);
      const statements = sql.split(";").filter((s) => s.trim().length > 0).length;
      const info = db.prepare("SELECT changes() AS c, last_insert_rowid() AS r").get();
      return { ok: true, backend: "node:sqlite", db: file, executed: true, statements, changes: Number(info.c), lastInsertRowid: String(info.r) };
    }
    return { ok: false, reason: "未知 action：" + action + "（可选 query/tables/schema/exec）" };
  } catch (e) {
    return { ok: false, backend: "node:sqlite", db: file, reason: String(e.message || e) };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

export function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export async function archiveAction(params = {}) {
  const action = String(params.action || "list");
  const file = path.resolve(params.file || params.path || "");
  if (!fs.existsSync(file)) return { ok: false, reason: "归档不存在：" + file };
  if (action === "list") {
    const r = await run("tar", ["-t", "-f", file], { cwd: path.dirname(file) });
    if (!r.ok) return { ok: false, command: r.command, exitCode: r.exitCode, reason: clip(r.stderr || r.stdout) };
    const names = r.stdout.split(/\r?\n/).filter(Boolean);
    const limit = Math.max(1, Math.min(Number(params.limit) || 200, 5000));
    return { ok: true, file, count: names.length, truncated: names.length > limit, entries: names.slice(0, limit) };
  }
  if (action === "extract") {
    const dest = path.resolve(params.dest || params.to || "");
    if (!dest) return { ok: false, reason: "extract 需要 dest 目标目录" };
    const listing = await run("tar", ["-t", "-f", file], { cwd: path.dirname(file) });
    if (!listing.ok) return { ok: false, reason: clip(listing.stderr || listing.stdout) };
    const names = listing.stdout.split(/\r?\n/).filter(Boolean);
    const evil = names.filter((n) => path.isAbsolute(n) || !isInside(path.resolve(dest, n), dest));
    if (evil.length && params.allowTraversal !== true) {
      return { ok: false, state: "blocked", reason: "归档含越界路径（zip-slip），已拒绝解压。", offenders: evil.slice(0, 20), hint: "确认可信后传 allowTraversal:true。" };
    }
    fs.mkdirSync(dest, { recursive: true });
    const r = await run("tar", ["-x", "-f", file, "-C", dest], { cwd: path.dirname(file), timeoutMs: 120000 });
    return { ok: r.ok, state: r.ok ? "extracted" : "failed", file, dest, entryCount: names.length, exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr || r.stdout) };
  }
  if (action === "create") {
    const out = path.resolve(params.out || params.dest || "");
    const from = path.resolve(params.from || params.dir || "");
    if (!out || !from) return { ok: false, reason: "create 需要 from（打包根目录）与 out（输出归档）" };
    if (!fs.existsSync(from)) return { ok: false, reason: "打包根不存在：" + from };
    if (params.confirm !== true) return { ok: false, reason: "create 会写文件，需 confirm:true。", from, out };
    const r = await run("tar", ["-a", "-c", "-f", out, "-C", from, "."], { timeoutMs: 300000 });
    return { ok: r.ok, state: r.ok ? "created" : "failed", out, from, bytes: r.ok ? fs.statSync(out).size : null, exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr || r.stdout) };
  }
  return { ok: false, reason: "未知 action：" + action + "（可选 list/extract/create）" };
}

export async function hashAction(params = {}) {
  const algo = String(params.algo || "sha256").toLowerCase();
  const allowed = ["md5", "sha1", "sha256", "sha512"];
  if (!allowed.includes(algo)) return { ok: false, reason: "algo 只支持 " + allowed.join("/") };
  const text = params.text;
  if (typeof text === "string") {
    return { ok: true, algo, bytes: Buffer.byteLength(text, "utf8"), digest: crypto.createHash(algo).update(text, "utf8").digest("hex") };
  }
  const file = path.resolve(params.file || params.path || "");
  if (!fs.existsSync(file)) return { ok: false, reason: "文件不存在：" + file };
  const size = fs.statSync(file).size;
  const h = crypto.createHash(algo);
  await new Promise((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", resolve);
  });
  return { ok: true, algo, file, bytes: size, digest: h.digest("hex") };
}