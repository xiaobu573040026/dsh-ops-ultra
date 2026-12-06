// 扩展能力测试：regex / structured / proc / watch / tls / exec 完整输出。
// 全部用项目内的 .tmp-ext-* 临时目录，结束后清理（AGENTS.md 第二十四原则）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { regexAction } from "../lib/tools/regex.js";
import { structuredAction } from "../lib/tools/structured.js";
import { procAction } from "../lib/tools/proc.js";
import { watchAction } from "../lib/tools/watch.js";
import { tlsAction } from "../lib/tools/tls.js";
import { run } from "../lib/core/exec.js";

let seq = 0;
function makeDir() {
  const dir = path.join(process.cwd(), ".tmp-ext-" + process.pid + "-" + (seq++));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

test("regex: 搜索返回文件、行号与行内容", () => {
  const dir = makeDir();
  try {
    fs.writeFileSync(path.join(dir, "a.js"), "const x = 1;\n// TODO: fix\nconst y = 2;\n");
    fs.writeFileSync(path.join(dir, "b.md"), "// TODO: docs\n");
    const r = regexAction({ pattern: "TODO: ", path: dir, glob: "*.js" });
    assert.equal(r.ok, true);
    assert.equal(r.filesMatched, 1);
    assert.equal(r.matches.length, 1);
    assert.equal(r.matches[0].line, 2);
    assert.match(r.matches[0].text, /TODO: fix/);
  } finally { cleanup(dir); }
});

test("regex: 零宽模式不会死循环", () => {
  const dir = makeDir();
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "abcabc");
    const r = regexAction({ pattern: "x*", path: dir, limit: 50 });
    assert.equal(r.ok, true);
    assert.ok(r.matches.length <= 50);
  } finally { cleanup(dir); }
});

test("regex: 空替换必须显式 allowEmpty", () => {
  const dir = makeDir();
  try {
    fs.writeFileSync(path.join(dir, "a.txt"), "hello");
    const r = regexAction({ pattern: "l", replacement: "", path: dir });
    assert.equal(r.ok, false);
    assert.match(r.reason, /allowEmpty/);
  } finally { cleanup(dir); }
});

test("regex: confirm 才写盘，且内容正确", () => {
  const dir = makeDir();
  try {
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "version 1.0.0\nversion 1.0.0\n");
    const preview = regexAction({ pattern: "1\\.0\\.0", replacement: "2.0.0", path: dir });
    assert.equal(preview.mode, "preview");
    assert.equal(fs.readFileSync(file, "utf8"), "version 1.0.0\nversion 1.0.0\n");
    assert.equal(preview.preview.length, 1);
    const wrote = regexAction({ pattern: "1\\.0\\.0", replacement: "2.0.0", path: dir, confirm: true });
    assert.equal(wrote.wrote.length, 1);
    assert.equal(fs.readFileSync(file, "utf8"), "version 2.0.0\nversion 2.0.0\n");
  } finally { cleanup(dir); }
});

test("regex: glob 过滤只命中指定扩展名", () => {
  const dir = makeDir();
  try {
    fs.writeFileSync(path.join(dir, "x.ts"), "hit\n");
    fs.writeFileSync(path.join(dir, "x.js"), "hit\n");
    const r = regexAction({ pattern: "hit", path: dir, glob: "*.ts" });
    assert.equal(r.matches.length, 1);
    assert.match(r.matches[0].file, /x\.ts$/);
  } finally { cleanup(dir); }
});

test("structured: JSON 点路径取值与数组索引", async () => {
  const dir = makeDir();
  try {
    const file = path.join(dir, "a.json");
    fs.writeFileSync(file, JSON.stringify({ a: { b: [{ c: 7 }, { c: 9 }] }, name: "ops" }));
    const one = await structuredAction({ action: "get", file, pointer: "a.b[1].c" });
    assert.equal(one.ok, true);
    assert.equal(one.value, 9);
    const keys = await structuredAction({ action: "keys", file });
    assert.deepEqual(keys.keys.sort(), ["a", "name"]);
  } finally { cleanup(dir); }
});

test("structured: JSON 校验失败给出行列位置", async () => {
  const dir = makeDir();
  try {
    const file = path.join(dir, "bad.json");
    fs.writeFileSync(file, "{oops}");
    const r = await structuredAction({ action: "validate", file });
    assert.equal(r.ok, false);
    assert.equal(r.valid, false);
    assert.ok(typeof r.position === "number" || /position|line/.test(r.reason));
  } finally { cleanup(dir); }
});

test("structured: CSV 处理引号内逗号并转 JSON", async () => {
  const dir = makeDir();
  try {
    const file = path.join(dir, "a.csv");
    fs.writeFileSync(file, 'id,txt\n1,"a,b"\n2,"say ""hi"""\n');
    const r = await structuredAction({ action: "convert", file, to: "json" });
    assert.equal(r.ok, true);
    assert.match(r.rendered, /a,b/);
    assert.match(r.rendered, /say \\"hi\\"/);
  } finally { cleanup(dir); }
});

test("structured: set 需要 confirm，确认后写回", async () => {
  const dir = makeDir();
  try {
    const file = path.join(dir, "a.json");
    fs.writeFileSync(file, JSON.stringify({ a: { b: 1 } }, null, 2));
    const denied = await structuredAction({ action: "set", file, pointer: "a.b", value: "2" });
    assert.equal(denied.ok, false);
    const done = await structuredAction({ action: "set", file, pointer: "a.b", value: "2", confirm: true });
    assert.equal(done.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).a.b, 2);
  } finally { cleanup(dir); }
});

test("structured: YAML 校验与取值（依赖 PyYAML）", async () => {
  const dir = makeDir();
  try {
    const file = path.join(dir, "a.yaml");
    fs.writeFileSync(file, "name: ops\nnested:\n  deep: 7\n");
    const r = await structuredAction({ action: "get", file, pointer: "nested.deep" });
    if (r.ok) {
      assert.equal(r.value, 7);
    } else {
      assert.match(String(r.reason + (r.install || "")), /PyYAML|python/);
    }
  } finally { cleanup(dir); }
});

test("proc: 非法与危险参数都被拒绝", async () => {
  const noConfirm = await procAction({ action: "kill", pid: 1234 });
  assert.equal(noConfirm.ok, false);
  assert.match(noConfirm.reason, /confirm/);
  const system = await procAction({ action: "kill", pid: 4, confirm: true });
  assert.equal(system.ok, false);
  const badPort = await procAction({ action: "port", port: 0 });
  assert.equal(badPort.ok, false);
});

test("proc: list 返回结构化进程数组", async () => {
  const r = await procAction({ action: "list", limit: 3 });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.processes));
  assert.ok(r.processes.length >= 1);
  for (const p of r.processes) {
    assert.equal(typeof p.pid, "number");
    assert.equal(typeof p.name, "string");
    assert.equal(typeof p.memMB, "number");
  }
});

test("watch: 不存在路径立即失败，存在的目录能捕获写入", async () => {
  const missing = await watchAction({ path: path.join(process.cwd(), ".tmp-ext-missing-" + Date.now()), durationMs: 500 });
  assert.equal(missing.ok, false);
  const dir = makeDir();
  try {
    const pending = watchAction({ path: dir, durationMs: 800, recursive: true });
    setTimeout(() => fs.writeFileSync(path.join(dir, "z.txt"), "1"), 150);
    const r = await pending;
    assert.equal(r.ok, true);
    assert.ok(r.count >= 1, "应至少捕获一个事件");
  } finally { cleanup(dir); }
});

test("tls: 空 host 与未知 action 被拒绝", async () => {
  const noHost = await tlsAction({ action: "cert" });
  assert.equal(noHost.ok, false);
  const badAction = await tlsAction({ action: "nope", host: "example.com" });
  assert.equal(badAction.ok, false);
});

test("exec: clip:false 返回完整输出（JSON 解析不被截断）", async () => {
  const r = await run(process.execPath, ["-e", "process.stdout.write('x'.repeat(40000))"], { clip: false, timeoutMs: 30000 });
  assert.equal(r.ok, true);
  assert.equal(r.stdout.length, 40000);
  const clipped = await run(process.execPath, ["-e", "process.stdout.write('y'.repeat(40000))"], { timeoutMs: 30000 });
  assert.ok(clipped.stdout.length < 40000);
  assert.match(clipped.stdout, /省略/);
});
