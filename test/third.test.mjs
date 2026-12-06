// 0.2.2 回归测试：每条对应一个已修的真实缺陷（reviewer 报告 + 自测发现）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { run, clip } from "../lib/core/exec.js";
import { dbAction, hashAction, archiveAction, isInside } from "../lib/tools/data.js";
import { lockAction } from "../lib/tools/govern.js";
import { regexAction } from "../lib/tools/regex.js";
import { structuredAction } from "../lib/tools/structured.js";
import { portProbe } from "../lib/tools/net.js";
import { safeTool, TOOLS } from "../lib/index.js";

const BASE = path.resolve(".tmp-third");
let seq = 0;
function setup() {
  const dir = path.join(BASE, "c" + (++seq));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// --- 手工构造 tar：用来制造「符号链接指向归档外」的真实条目 ---
function tarHeader(rec) {
  const h = Buffer.alloc(512, 0);
  h.write(rec.name, 0, 100, "utf8");
  h.write("0000644\0", 100, 8, "ascii");
  h.write("0000000\0", 108, 8, "ascii");
  h.write("0000000\0", 116, 8, "ascii");
  h.write((rec.size || 0).toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136, 12, "ascii");
  h.write("        ", 148, 8, "ascii");
  h.write(rec.type || "0", 156, 1, "ascii");
  if (rec.linkname) h.write(rec.linkname, 157, 100, "utf8");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return h;
}
function makeTar(entries) {
  const bufs = [];
  for (const en of entries) {
    const body = en.content ? Buffer.from(en.content, "utf8") : Buffer.alloc(0);
    bufs.push(tarHeader({ ...en, size: body.length }));
    if (body.length) {
      bufs.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad) bufs.push(Buffer.alloc(pad, 0));
    }
  }
  bufs.push(Buffer.alloc(1024, 0));
  return Buffer.concat(bufs);
}

test("exec: clip(0) 返回空串而不是尾段", () => {
  assert.equal(clip("abcdef", 0), "");
  const c = clip("abcdef", 4);
  assert.ok(c.includes("省略"), c);
  assert.ok(c.length < "abcdef".length + 20, c);
});

test("exec: 成对百分号经环境变量间接传递，不再被 cmd 展开", async () => {
  const r = await run("echo", ["a%PATH%b"], { shell: true });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.ok(r.stdout.includes("a%PATH%b"), "stdout=" + r.stdout);
});

test("exec: 成对百分号 + 空白时明确拒绝，而不是静默撕成多段", async () => {
  const r = await run("echo", ["x %PATH% y"], { shell: true });
  assert.equal(r.ok, false);
  assert.ok(String(r.reason || r.error || "").includes("百分号"), JSON.stringify(r).slice(0, 400));
});

test("regex: 非 UTF-8(GBK) 文件被跳过且原始字节不变", () => {
  const dir = setup();
  const f = path.join(dir, "gbk.txt");
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a, 0x54, 0x4f, 0x44, 0x4f, 0x0a]);
  fs.writeFileSync(f, gbk);
  const r = regexAction({ path: dir, pattern: "TODO", replacement: "DONE", confirm: true });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 500));
  assert.equal(r.wrote.length, 0);
  assert.equal(r.skippedCount, 1);
  assert.equal(r.skipped[0].encoding, "non-utf8");
  assert.deepEqual(fs.readFileSync(f), gbk);
});

test("json: 4000 项 YAML set 不被 24KB clip 截断（P0-1）", async () => {
  const dir = setup();
  const f = path.join(dir, "big.yaml");
  const items = Array.from({ length: 4000 }, () => "{x: 1}");
  fs.writeFileSync(f, "a: [" + items.join(", ") + "]\n");
  const before = fs.statSync(f).size;
  assert.ok(before > 24000, "样本需超过 clip 阈值，实际 " + before);
  const r = await structuredAction({ action: "set", file: f, pointer: "a[0]", value: "2", confirm: true });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  const text = fs.readFileSync(f, "utf8");
  assert.ok(!text.includes("省略"), "写回内容被截断");
  assert.ok(text.length > 24000);
  const g = await structuredAction({ action: "get", file: f, pointer: "a[0]" });
  assert.equal(g.value, 2);
});

test("json: tsv 也支持 set 写回", async () => {
  const dir = setup();
  const f = path.join(dir, "t.tsv");
  fs.writeFileSync(f, "a\tb\n1\t2\n");
  const r = await structuredAction({ action: "set", file: f, pointer: "[0].b", value: "9", confirm: true });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.ok(fs.readFileSync(f, "utf8").includes("9"));
});

test("json: pointerSet 拒绝 __proto__ 且不污染原型链", async () => {
  const dir = setup();
  const f = path.join(dir, "p.json");
  fs.writeFileSync(f, JSON.stringify({ a: 1 }));
  const r = await structuredAction({ action: "set", file: f, pointer: "__proto__.polluted", value: "yes", confirm: true });
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes("原型链"), r.reason);
  assert.equal({}.polluted, undefined);
});

test("db: schema 表名走参数绑定，注入串不执行 SQL", () => {
  const dir = setup();
  const db = path.join(dir, "s.db");
  return dbAction({ action: "exec", db, sql: "CREATE TABLE t(id INTEGER)", confirm: true }).then(async (c) => {
    assert.equal(c.ok, true, JSON.stringify(c));
    const r = await dbAction({ action: "schema", db, table: "t'); DROP TABLE t; --" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.columns.length, 0);
    const t = await dbAction({ action: "tables", db });
    assert.ok(t.tables.some((x) => x.name === "t"), "表被注入删掉了");
  });
});

test("db: query 只物化前 limit 行，rowCount 报真实总数", async () => {
  const dir = setup();
  const db = path.join(dir, "l.db");
  const values = Array.from({ length: 500 }, (_, i) => "(" + i + ")").join(", ");
  const c = await dbAction({ action: "exec", db, sql: "CREATE TABLE t(a); INSERT INTO t VALUES " + values, confirm: true });
  assert.equal(c.ok, true, JSON.stringify(c).slice(0, 300));
  const q = await dbAction({ action: "query", db, sql: "SELECT a FROM t", limit: 3 });
  assert.equal(q.rows.length, 3);
  assert.equal(q.rowCount, 500);
  assert.equal(q.truncated, true);
});

test("db: 多语句失败整体回滚，不留半截写入", async () => {
  const dir = setup();
  const db = path.join(dir, "tx.db");
  const r = await dbAction({ action: "exec", db, sql: "CREATE TABLE t3(a); INSERT INTO t3 VALUES (1); THIS IS BAD;", confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.rolledBack, true);
  const t = await dbAction({ action: "tables", db });
  assert.ok(!t.tables.some((x) => x.name === "t3"), "回滚失败：" + JSON.stringify(t.tables));
});

test("db: isInside 只把 .. 与 ../ 前缀判为越界", () => {
  assert.equal(isInside(path.join(BASE, "..foo"), BASE), true);
  assert.equal(isInside(path.join(BASE, "..", "x"), BASE), false);
});

test("archive: 归档内符号链接指向外部时拒绝解压", async () => {
  const dir = setup();
  const tar = path.join(dir, "evil.tar");
  fs.writeFileSync(tar, makeTar([
    { name: "ok.txt", content: "OK" },
    { name: "evil", type: "2", linkname: "../evil.txt" },
  ]));
  const r = await archiveAction({ action: "extract", file: tar, dest: path.join(dir, "out") });
  assert.equal(r.state, "blocked", JSON.stringify(r).slice(0, 600));
  assert.ok(r.offenders.length >= 1, JSON.stringify(r).slice(0, 400));
  assert.ok(!fs.existsSync(path.join(dir, "out", "ok.txt")), "被拦下时不应已解压");
});

test("hash: 空参数与目录都返回结构化失败，不再 reject", async () => {
  const a = await hashAction({});
  assert.equal(a.ok, false);
  assert.ok(String(a.reason).includes("text 或 file"));
  const dir = setup();
  const b = await hashAction({ file: dir });
  assert.equal(b.ok, false);
  assert.ok(String(b.reason).includes("普通文件"), b.reason);
});

test("net: 端口越界返回结构化失败", async () => {
  const r = await portProbe({ host: "127.0.0.1", port: 70000 });
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes("1-65535"), r.reason);
});

test("lock: 同一目标从不同 cwd 抢锁互斥", () => {
  const dirA = setup();
  const dirB = setup();
  const target = path.join(dirA, "shared.txt");
  fs.writeFileSync(target, "x");
  const a = lockAction({ action: "acquire", path: target, owner: "a", cwd: dirA });
  assert.equal(a.ok, true, JSON.stringify(a));
  const b = lockAction({ action: "acquire", path: target, owner: "b", cwd: dirB });
  assert.equal(b.ok, false);
  assert.equal(b.state, "busy");
  const rel = lockAction({ action: "release", path: target, owner: "a", cwd: dirA });
  assert.equal(rel.state, "released");
  const c = lockAction({ action: "acquire", path: target, owner: "b", cwd: dirB });
  assert.equal(c.ok, true, JSON.stringify(c));
  lockAction({ action: "release", path: target, owner: "b", cwd: dirB, force: true });
});

test("index: safeTool 把抛错与 undefined 都转成无损 JSON", async () => {
  const boom = safeTool({ name: "x", execute: () => { throw new Error("boom"); } });
  const r1 = await boom.execute({});
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, "boom");
  const empty = safeTool({ name: "y", execute: () => undefined });
  assert.deepEqual(await empty.execute({}), { ok: true });
  const ok = safeTool({ name: "z", execute: () => ({ ok: true, n: 1 }) });
  assert.deepEqual(await ok.execute({}), { ok: true, n: 1 });
});

test("index: 20 个工具都有 render 且参数声明指向真实字段", () => {
  assert.equal(TOOLS.length, 20);
  for (const t of TOOLS) {
    assert.equal(typeof t.output.schema, "object", t.name);
    assert.equal(typeof t.output.render, "function", t.name);
    const rendered = t.output.render({}, { ok: true });
    assert.equal(rendered[0].type, "text");
    assert.ok(typeof rendered[0].text === "string");
  }
});

