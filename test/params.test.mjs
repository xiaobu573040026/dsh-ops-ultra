// 参数值级覆盖：算法/输出模式/排序/HTTP 方法/JSON 目标格式，逐个用真实语义断言。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, appendFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashAction, archiveAction } from "../lib/tools/data.js";
import { record as auditRecord, query as auditQuery } from "../lib/core/audit.js";
import { grepAction, globAction } from "../lib/tools/globgrep.js";
import { procAction } from "../lib/tools/proc.js";
import { structuredAction } from "../lib/tools/structured.js";
import { httpProbe } from "../lib/tools/net.js";
import { tableAction } from "../lib/tools/table.js";

const here = process.cwd();

test("hash: 四种算法都对着已知向量", async () => {
  const md5 = await hashAction({ algo: "md5", text: "abc" });
  const sha1 = await hashAction({ algo: "sha1", text: "abc" });
  const sha256 = await hashAction({ algo: "sha256", text: "abc" });
  const sha512 = await hashAction({ algo: "sha512", text: "abc" });
  assert.equal(md5.digest, "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(sha1.digest, "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(sha256.digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha512.digest.slice(0, 16), "ddaf35a193617aba");
  assert.equal(md5.bytes, 3);
});

test("hash: 非法 algo 被拒绝并列出支持项", async () => {
  const r = await hashAction({ algo: "crc32", text: "abc" });
  assert.equal(r.ok, false);
  assert.match(r.reason, /md5\/sha1\/sha256\/sha512/);
});

test("grep: files_with_matches 只给路径，count/summary 给每文件计数", async () => {
  const fwm = grepAction({ cwd: here, pattern: "export function", glob: ["lib/tools/*.js"], outputMode: "files_with_matches" });
  assert.equal(fwm.ok, true);
  assert.equal(fwm.outputMode, "files_with_matches");
  assert.ok(fwm.matches.length >= 5);
  assert.ok(fwm.matches.every((m) => typeof m.path === "string" && m.text === undefined));

  const cnt = grepAction({ cwd: here, pattern: "export function", glob: ["lib/tools/*.js"], outputMode: "count" });
  assert.equal(cnt.ok, true);
  assert.ok(cnt.matches.every((m) => Number.isInteger(m.count) && m.count >= 1));
  const sum = grepAction({ cwd: here, pattern: "export function", glob: ["lib/tools/*.js"], outputMode: "summary" });
  assert.equal(sum.ok, true);
  assert.equal(sum.matches.length, cnt.matches.length);
});

test("glob: sort=modified 与 outputMode=both 都生效", async () => {
  const r = globAction({ cwd: here, pattern: ["lib/tools/*.js"], sort: "modified", outputMode: "both", limit: 5 });
  assert.equal(r.ok, true);
  assert.equal(r.sort, "modified");
  const ms = r.matches.map((m) => m.modifiedMs);
  for (let i = 1; i < ms.length; i++) assert.ok(ms[i - 1] >= ms[i], "应按修改时间倒序");
  assert.ok(typeof r.matches[0].bytes === "number" && typeof r.matches[0].path === "string");
});

test("proc: find 按进程名过滤且只回匹配项", async () => {
  const r = await procAction({ action: "find", name: "node" });
  assert.equal(r.ok, true);
  assert.ok(r.processes.length >= 1, "至少应看到当前 node 进程");
  assert.ok(r.processes.every((x) => String(x.name).toLowerCase().includes("node")), JSON.stringify(r.processes.slice(0, 3)));
});

test("json: convert 到 csv 与 yaml 都产出可解析文本", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opsu-params-"));
  try {
    const jf = join(dir, "a.json");
    const yf = join(dir, "b.yaml");
    writeFileSync(jf, JSON.stringify([{ a: 1, b: "x" }, { a: 2, b: "y" }]), "utf8");
    const csv = await structuredAction({ action: "convert", cwd: dir, file: jf, to: "csv" });
    assert.equal(csv.ok, true);
    assert.match(String(csv.rendered), /a,b/);

    writeFileSync(yf, "a: 1\nb: [1, 2]\n", "utf8");
    const json = await structuredAction({ action: "convert", cwd: dir, file: yf, to: "json" });
    assert.equal(json.ok, true);
    const parsed = JSON.parse(String(json.rendered));
    assert.equal(parsed.a, 1);
    assert.deepEqual(parsed.b, [1, 2]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("net: httpProbe 的 method 与 readBody 真实生效（本地回环）", async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(req.method);
    if (req.method === "OPTIONS") {
      res.writeHead(204, { allow: "GET,POST,OPTIONS" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain", "x-echo-method": String(req.method) });
    res.end(req.method === "HEAD" ? undefined : "hello-body");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  try {
    const g = await httpProbe({ url: "http://127.0.0.1:" + port + "/", method: "GET", readBody: true, timeoutMs: 5000 });
    assert.equal(g.ok, true);
    assert.equal(g.status, 200);
    assert.equal(g.method, "GET");
    assert.equal(g.body, "hello-body");
    assert.equal(g.bodyTruncated, false);
    assert.equal(g.bodyBytes, 10);
    assert.equal(g.headers["x-echo-method"], "GET");

    const h = await httpProbe({ url: "http://127.0.0.1:" + port + "/", method: "HEAD", timeoutMs: 5000 });
    assert.equal(h.ok, true);
    assert.equal(h.body, null, "HEAD 不应有正文");

    const p = await httpProbe({ url: "http://127.0.0.1:" + port + "/p", method: "POST", timeoutMs: 5000 });
    assert.equal(p.ok, true);
    assert.equal(p.method, "POST");

    const o = await httpProbe({ url: "http://127.0.0.1:" + port + "/", method: "OPTIONS", timeoutMs: 5000 });
    assert.equal(o.ok, true);
    assert.equal(o.status, 204);

    const nb = await httpProbe({ url: "http://127.0.0.1:" + port + "/", method: "GET", timeoutMs: 5000 });
    assert.equal(nb.ok, true);
    assert.equal(nb.body, null, "readBody 未开启时不读正文");

    assert.deepEqual(seen.slice().sort(), ["GET", "GET", "HEAD", "OPTIONS", "POST"]);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test("table: 表头比数据窄时补出合成列名，不丢多出的列", async () => {
  const r = tableAction({ text: "x,y\n1,2,3" });
  assert.equal(r.ok, true);
  assert.equal(r.width, 3);
  assert.deepEqual(r.columns.map((c) => c.name), ["x", "y", "col3"]);
  assert.deepEqual(r.rows[0], { x: "1", y: "2", col3: "3" });
});

test("table: offset 越界时 nextOffset 为 null，不谎报还有下一页", async () => {
  const r = tableAction({ text: "a,b\n1,2\n3,4", offset: 99 });
  assert.equal(r.ok, true);
  assert.equal(r.returned, 0);
  assert.equal(r.nextOffset, null);
  assert.equal(r.truncated, false);
});

test("audit: 坏行被跳过并计入 skippedLines，不静默丢历史", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opsu-audit-"));
  try {
    auditRecord({ cwd: dir, tool: "ultra_write", action: "write", path: "a.txt", ok: true, ms: 3 });
    auditRecord({ cwd: dir, tool: "ultra_delete", action: "remove", path: "b.txt", ok: false, ms: 9 });
    appendFileSync(join(dir, ".ops-ultra", "audit.jsonl"), "{broken json\n", "utf8");
    const q = auditQuery({ cwd: dir });
    assert.equal(q.ok, true);
    assert.equal(q.count, 2);
    assert.equal(q.total, 2);
    assert.equal(q.skippedLines, 1);
    assert.deepEqual(q.entries.map((e) => e.tool), ["ultra_write", "ultra_delete"]);
    const filtered = auditQuery({ cwd: dir, tool: "ultra_delete" });
    assert.equal(filtered.count, 1);
    assert.equal(filtered.entries[0].ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive: 目标已存在时如实报 replaced 而不是 created", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opsu-arch-"));
  try {
    const src = join(dir, "src");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "x.txt"), "one", "utf8");
    const zip = join(dir, "pack.zip");
    const first = await archiveAction({ action: "create", cwd: dir, from: src, out: zip, confirm: true });
    assert.equal(first.ok, true);
    assert.equal(first.state, "created");
    assert.equal(first.overwrote, false);
    const second = await archiveAction({ action: "create", cwd: dir, from: src, out: zip, confirm: true });
    assert.equal(second.ok, true);
    assert.equal(second.state, "replaced");
    assert.equal(second.overwrote, true);
    const noConfirm = await archiveAction({ action: "create", cwd: dir, from: src, out: join(dir, "n.zip") });
    assert.equal(noConfirm.ok, false);
    assert.match(noConfirm.reason, /confirm/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
