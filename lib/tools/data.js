// 数据类能力：SQLite 直连（node:sqlite，零依赖）、归档安全解压、哈希。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { run, clip } from "../core/exec.js";
import { resolvePath } from "../core/paths.js";

let sqliteMod = null;
async function sqlite() {
  if (sqliteMod !== null) return sqliteMod;
  try { sqliteMod = await import("node:sqlite"); } catch { sqliteMod = false; }
  return sqliteMod;
}

const READ_ONLY_SQL = /^\s*(select|with|pragma|explain)\b/i;

export async function dbAction(params = {}) {
  const action = String(params.action || "query");
  const file = resolvePath(params.cwd, params.db || params.path || "");
  if (!params.db && !params.path) return { ok: false, reason: "缺少 db 路径" };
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
      // 表名不拼进 SQL：pragma_table_info() 支持参数绑定，避免引号/注入面
      const rows = db.prepare("SELECT name, type, \"notnull\" AS not_null, dflt_value, pk FROM pragma_table_info(?) ORDER BY cid").all(name);
      return { ok: true, backend: "node:sqlite", db: file, table: name, columns: rows };
    }
    const sql = String(params.sql || "").trim();
    if (!sql) return { ok: false, reason: "缺少 sql" };
    if (action === "query") {
      const isRead = READ_ONLY_SQL.test(sql);
      if (!isRead) {
        // 旧实现在这里掉进「未知 action」黑洞：allowWrite:true 绕过了上面的拦截，却落不到 exec 分支
        return { ok: false, reason: "query 只执行只读语句；写语句请用 action=exec 且 confirm:true。", sql };
      }
      const limit = Math.max(1, Math.min(Number(params.limit) || 200, 2000));
      const rows = [];
      let total = 0;
      const it = db.prepare(sql).iterate();
      try {
        for (const row of it) {
          total++;
          // 只物化前 limit 行：旧实现 all() 全量取回再 slice，20000 行表也整表进内存
          if (rows.length < limit) rows.push(row);
        }
      } finally {
        try { if (typeof it.return === "function") it.return(); } catch { /* ignore */ }
      }
      return { ok: true, backend: "node:sqlite", db: file, rowCount: total, truncated: total > limit, rows };
    }
    if (action === "exec") {
      if (params.confirm !== true) return { ok: false, reason: "exec 会修改数据库，需 confirm:true。", sql };
      const statements = sql.split(";").filter((s) => s.trim().length > 0).length;
      // 多语句必须原子：一条失败时前面的写入不能留在库里（旧实现部分生效且报 ok:false）
      const ownTx = !/\b(begin|commit|rollback)\b/i.test(sql);
      if (ownTx) db.exec("BEGIN");
      try {
        db.exec(sql);
        if (ownTx) db.exec("COMMIT");
      } catch (e) {
        if (ownTx) { try { db.exec("ROLLBACK"); } catch { /* ignore */ } }
        return { ok: false, backend: "node:sqlite", db: file, statements, rolledBack: ownTx, reason: String(e.message || e) };
      }
      const info = db.prepare("SELECT changes() AS c, last_insert_rowid() AS r").get();
      return { ok: true, backend: "node:sqlite", db: file, executed: true, statements, statementsApprox: true, changes: Number(info.c), lastInsertRowid: String(info.r) };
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
  // 只认 ".." 本身或 "../" 前缀：旧写法 startsWith("..") 会把同级的 "..foo" 误判成越界
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

export async function archiveAction(params = {}) {
  const action = String(params.action || "list");
  const file = resolvePath(params.cwd, params.file || params.path || "");
  if (!fs.existsSync(file)) return { ok: false, reason: "归档不存在：" + file };
  if (action === "list") {
    const r = await run("tar", ["-t", "-f", path.basename(file)], { cwd: path.dirname(file) });
    if (!r.ok) return { ok: false, command: r.command, exitCode: r.exitCode, reason: clip(r.stderr || r.stdout) };
    const names = r.stdout.split(/\r?\n/).filter(Boolean);
    const limit = Math.max(1, Math.min(Number(params.limit) || 200, 5000));
    return { ok: true, file, count: names.length, truncated: names.length > limit, entries: names.slice(0, limit) };
  }
  if (action === "extract") {
    const dest = resolvePath(params.cwd, params.dest || params.to || "");
    if (!params.dest && !params.to) return { ok: false, reason: "extract 需要 dest 目标目录" };
    const listing = await run("tar", ["-t", "-f", path.basename(file)], { cwd: path.dirname(file) });
    if (!listing.ok) return { ok: false, reason: clip(listing.stderr || listing.stdout) };
    const names = listing.stdout.split(/\r?\n/).filter(Boolean);
    const evil = names.filter((n) => path.isAbsolute(n) || !isInside(path.resolve(dest, n), dest));
    // 条目名干净不代表安全：符号链接的 linkname 可以把内容写到 dest 之外
    const verbose = await run("tar", ["-tvf", path.basename(file)], { cwd: path.dirname(file) });
    const evilLinks = [];
    for (const line of String(verbose.stdout || "").split(/\r?\n/)) {
      if (!line || line[0] !== "l") continue;
      const arrow = line.indexOf(" -> ");
      if (arrow === -1) continue;
      const target = line.slice(arrow + 4).trim();
      if (!target) continue;
      if (path.isAbsolute(target) || !isInside(path.resolve(dest, target), dest)) evilLinks.push(target);
    }
    if (evilLinks.length && params.allowTraversal !== true) {
      return { ok: false, state: "blocked", reason: "归档含指向归档外的符号链接（linkname 越界），已拒绝解压。", offenders: evilLinks.slice(0, 20), hint: "确认可信后传 allowTraversal:true。" };
    }
    if (evil.length && params.allowTraversal !== true) {
      return { ok: false, state: "blocked", reason: "归档含越界路径（zip-slip），已拒绝解压。", offenders: evil.slice(0, 20), hint: "确认可信后传 allowTraversal:true。" };
    }
    fs.mkdirSync(dest, { recursive: true });
    const r = await run("tar", ["-x", "-f", path.basename(file), "-C", dest], { cwd: path.dirname(file), timeoutMs: 120000 });
    return { ok: r.ok, state: r.ok ? "extracted" : "failed", file, dest, entryCount: names.length, exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr || r.stdout) };
  }
  if (action === "create") {
    const out = resolvePath(params.cwd, params.out || params.dest || "");
    const from = resolvePath(params.cwd, params.from || params.dir || "");
    if (!params.out && !params.dest && !params.from && !params.dir) return { ok: false, reason: "create 需要 from（打包根目录）与 out（输出归档）" };
    if (!fs.existsSync(from)) return { ok: false, reason: "打包根不存在：" + from };
    if (params.confirm !== true) return { ok: false, reason: "create 会写文件，需 confirm:true。", from, out };
    // 目标已存在时 tar 会直接覆盖：如实报成 replaced，否则调用方以为写的是新文件
    const existed = fs.existsSync(out);
    const r = await run("tar", ["-a", "-c", "-f", path.basename(out), "-C", from, "."], { cwd: path.dirname(out), timeoutMs: 300000 });
    return { ok: r.ok, state: r.ok ? (existed ? "replaced" : "created") : "failed", overwrote: Boolean(existed && r.ok), out, from, bytes: r.ok ? fs.statSync(out).size : null, exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr || r.stdout) };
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
  if (!params.file && !params.path) return { ok: false, reason: "hash 需要 text 或 file 之一" };
  const file = resolvePath(params.cwd, params.file || params.path || "");
  if (!fs.existsSync(file)) return { ok: false, reason: "文件不存在：" + file };
  const st = fs.statSync(file);
  if (!st.isFile()) return { ok: false, reason: "不是普通文件，无法计算摘要：" + file };
  const size = st.size;
  const h = crypto.createHash(algo);
  await new Promise((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", resolve);
  });
  return { ok: true, algo, file, bytes: size, digest: h.digest("hex") };
}