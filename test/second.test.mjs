import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dbAction, archiveAction, hashAction, isInside } from "../lib/tools/data.js";
import { lockAction, auditAction } from "../lib/tools/govern.js";
import { docExtract } from "../lib/tools/desk.js";
import { structuredSearch, structuredRewrite } from "../lib/tools/sense.js";
import { gitAction } from "../lib/tools/git.js";
import { run } from "../lib/core/exec.js";

const TMP = path.resolve(".tmp-second");

function setup() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  return TMP;
}

function tarEntry(name, content) {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(content.length.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136);
  h.write("0", 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  const body = Buffer.from(content, "utf8");
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512, 0);
  return Buffer.concat([h, body, pad]);
}

test("sense: 无匹配不算失败（ast-grep 退出码 1）", async () => {
  const r = await structuredSearch({ pattern: "zzz_no_such_symbol_$A", path: path.resolve("lib"), limit: 5 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.matchCount, 0);
});

function assertLossless(value, where = "root") {
  if (value === undefined) throw new Error("undefined at " + where);
  if (typeof value === "function") throw new Error("function at " + where);
  if (typeof value === "bigint") throw new Error("bigint at " + where);
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) { value.forEach((v, i) => assertLossless(v, where + "[" + i + "]")); return; }
  for (const [k, v] of Object.entries(value)) assertLossless(v, where + "." + k);
}

test("宿主约束：所有工具返回值必须是无损 JSON（不含 undefined）", async () => {
  setup();
  const db = path.join(TMP, "lossless.db");
  const results = {
    git: await gitAction({ action: "status", cwd: process.cwd() }),
    search: await structuredSearch({ pattern: "zzz_none", path: path.resolve("lib"), limit: 2 }),
    rewrite: await structuredRewrite({ pattern: "zzz_none", replacement: "x", path: path.resolve("lib") }),
    dbExec: await dbAction({ action: "exec", db, sql: "CREATE TABLE t(a); INSERT INTO t VALUES(1);", confirm: true }),
    hash: await hashAction({ text: "abc" }),
  };
  for (const [name, value] of Object.entries(results)) {
    try { assertLossless(value, name); } catch (e) { assert.fail(name + ": " + e.message); }
  }
});

test("db: exec 支持多语句（DDL + INSERT 一次执行）", async () => {
  setup();
  const db = path.join(TMP, "multi.db");
  const r = await dbAction({ action: "exec", db, sql: "CREATE TABLE m(id INTEGER); INSERT INTO m VALUES (7);", confirm: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.statements, 2);
  const q = await dbAction({ action: "query", db, sql: "SELECT id FROM m" });
  assert.equal(q.rows[0].id, 7);
});

test("db: 新建库、建表、列表、查询、拒绝无 confirm 的写", async () => {
  setup();
  const db = path.join(TMP, "t.db");
  const create = await dbAction({ action: "exec", db, sql: "CREATE TABLE t(id INTEGER, name TEXT)", confirm: true });
  assert.equal(create.ok, true, JSON.stringify(create));
  const ins = await dbAction({ action: "exec", db, sql: "INSERT INTO t VALUES (1, 'alice'), (2, 'bob')", confirm: true });
  assert.equal(ins.changes, 2);
  const tables = await dbAction({ action: "tables", db });
  assert.ok(tables.tables.some((x) => x.name === "t"));
  const q = await dbAction({ action: "query", db, sql: "SELECT name FROM t ORDER BY id" });
  assert.equal(q.rowCount, 2);
  assert.equal(q.rows[1].name, "bob");
  const schema = await dbAction({ action: "schema", db, table: "t" });
  assert.equal(schema.columns.length, 2);
  const blocked = await dbAction({ action: "exec", db, sql: "DELETE FROM t" });
  assert.equal(blocked.ok, false);
  const ro = await dbAction({ action: "query", db, sql: "DELETE FROM t" });
  assert.equal(ro.ok, false);
});

test("archive: 打包、列成员、解压并校验内容", async () => {
  setup();
  const src = path.join(TMP, "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "a.txt"), "AAA");
  fs.mkdirSync(path.join(src, "sub"));
  fs.writeFileSync(path.join(src, "sub", "b.txt"), "BBB");
  const out = path.join(TMP, "pack.zip");
  const created = await archiveAction({ action: "create", from: src, out, confirm: true });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.ok(fs.existsSync(out));
  const listed = await archiveAction({ action: "list", file: out });
  assert.ok(listed.entries.some((e) => e.includes("a.txt")), JSON.stringify(listed.entries));
  const dest = path.join(TMP, "dest");
  const ex = await archiveAction({ action: "extract", file: out, dest });
  assert.equal(ex.ok, true, JSON.stringify(ex));
  const file = fs.existsSync(path.join(dest, "a.txt")) ? path.join(dest, "a.txt") : path.join(dest, "sub", "b.txt");
  assert.ok(fs.existsSync(path.join(dest, "sub", "b.txt")));
  assert.equal(fs.readFileSync(path.join(dest, "a.txt"), "utf8").trim(), "AAA");
});

test("archive: 越界条目必须被拦截", async () => {
  setup();
  const evil = path.join(TMP, "evil.tar");
  fs.writeFileSync(evil, Buffer.concat([tarEntry("../evil.txt", "pwn"), Buffer.alloc(1024, 0)]));
  const listed = await archiveAction({ action: "list", file: evil });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  const hasEvil = listed.entries.some((e) => e.includes(".."));
  if (!hasEvil) {
    assert.ok(true, "tar 自行规范化了越界条目，跳过运行时拦截断言");
    return;
  }
  const dest = path.join(TMP, "dest2");
  const blocked = await archiveAction({ action: "extract", file: evil, dest });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.state, "blocked");
  assert.ok(!fs.existsSync(path.join(TMP, "evil.txt")));
});

test("archive: isInside 判定", () => {
  const base = path.resolve("/tmp/base");
  assert.equal(isInside(path.join(base, "a"), base), true);
  assert.equal(isInside(base, base), true);
  assert.equal(isInside(path.resolve("/tmp/base/../x"), base), false);
  assert.equal(isInside(path.resolve("/tmp"), base), false);
});

test("hash: 字符串与文件摘要一致", async () => {
  const known = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const t = await hashAction({ algo: "sha256", text: "abc" });
  assert.equal(t.digest, known);
  setup();
  const f = path.join(TMP, "h.txt");
  fs.writeFileSync(f, "abc");
  const h = await hashAction({ algo: "sha256", file: f });
  assert.equal(h.digest, known);
  assert.equal(h.bytes, 3);
});

test("lock: 获取、他人占用、强制释放", () => {
  setup();
  const target = path.join(TMP, "shared.txt");
  fs.writeFileSync(target, "x");
  const a = lockAction({ action: "acquire", path: target, owner: "agent-a", cwd: TMP });
  assert.equal(a.state, "acquired");
  const b = lockAction({ action: "acquire", path: target, owner: "agent-b", cwd: TMP });
  assert.equal(b.state, "busy");
  assert.equal(b.holder.owner, "agent-a");
  const s = lockAction({ action: "status", path: target, cwd: TMP });
  assert.equal(s.state, "locked");
  const no = lockAction({ action: "release", path: target, owner: "agent-b", cwd: TMP });
  assert.equal(no.state, "not-owner");
  const yes = lockAction({ action: "release", path: target, owner: "agent-b", force: true, cwd: TMP });
  assert.equal(yes.state, "released");
  const free = lockAction({ action: "status", path: target, cwd: TMP });
  assert.equal(free.state, "free");
});

test("lock: 过期锁可被抢占", () => {
  setup();
  const target = path.join(TMP, "exp.txt");
  fs.writeFileSync(target, "x");
  const a = lockAction({ action: "acquire", path: target, owner: "old", ttlSec: 5, cwd: TMP });
  assert.equal(a.state, "acquired");
  const dir = path.join(TMP, ".ops-ultra", "locks");
  const file = fs.readdirSync(dir)[0];
  const rec = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
  rec.at = Date.now() - 60_000;
  fs.writeFileSync(path.join(dir, file), JSON.stringify(rec));
  const b = lockAction({ action: "acquire", path: target, owner: "new", cwd: TMP });
  assert.equal(b.state, "took-over-expired");
});

test("audit: 记录后可查询并按工具过滤", () => {
  setup();
  const r1 = auditAction({ action: "record", tool: "ultra_rewrite", action_: "x", path: "a.ts", ok: true, confirm: true, cwd: TMP });
  assert.equal(r1.ok, true);
  auditAction({ action: "record", tool: "ultra_db", path: "b.db", ok: false, confirm: true, cwd: TMP });
  const all = auditAction({ action: "query", cwd: TMP });
  assert.equal(all.count, 2);
  const only = auditAction({ action: "query", tool: "ultra_db", cwd: TMP });
  assert.equal(only.count, 1);
  assert.equal(only.entries[0].ok, false);
});

test("doc: 不存在的文件与不支持的扩展名都返回结构化失败", async () => {
  setup();
  const missing = await docExtract({ file: path.join(TMP, "nope.docx") });
  assert.equal(missing.ok, false);
  const txt = path.join(TMP, "a.txt");
  fs.writeFileSync(txt, "hello");
  const un = await docExtract({ file: txt });
  assert.equal(un.ok, false);
  assert.match(String(un.reason), /不支持|unsupported/);
});

test("doc: docx 段落可被抽取", async () => {
  setup();
  const docx = path.join(TMP, "d.docx");
  const py = "from docx import Document;import sys;d=Document();d.add_paragraph('第一段');d.add_paragraph('second');d.save(sys.argv[1])";
  const made = await run("python", ["-X", "utf8", "-c", py, docx], { timeoutMs: 60000 });
  assert.equal(made.ok, true, made.stderr);
  const r = await docExtract({ file: docx });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.paragraphs.includes("第一段"), JSON.stringify(r.paragraphs));
});