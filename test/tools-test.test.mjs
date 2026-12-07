import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { testAction } from "../lib/tools/test.js";

const PASS = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'test("adds", () => { assert.equal(1 + 1, 2); });',
  "",
].join("\n");

const FAIL = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'test("adds", () => { assert.equal(1 + 1, 2); });',
  'test("subtracts", () => { assert.equal(1 - 1, 1); });',
  "",
].join("\n");

function project(body, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-ultra-test-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture-" + name, scripts: { test: "node --test" } }, null, 2));
  fs.mkdirSync(path.join(dir, "test"));
  fs.writeFileSync(path.join(dir, "test", name + ".test.mjs"), body);
  return dir;
}

test("test: 全通过的项目返回 ok 与框架汇总", async () => {
  const dir = project(PASS, "green");
  const r = await testAction({ cwd: dir, timeoutMs: 60000 });
  assert.equal(r.ok, true, JSON.stringify(r.summary));
  assert.equal(r.parser, "node-test");
  assert.ok(r.summary.passed >= 1);
  assert.equal(r.summary.failed, 0);
  assert.equal(r.failureCount, 0);
  assert.match(r.commandFrom, /package\.json/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("test: 有失败时给出文件、行号与失败标题", async () => {
  const dir = project(FAIL, "red");
  const r = await testAction({ cwd: dir, timeoutMs: 60000 });
  assert.equal(r.ok, false);
  assert.ok(r.summary.failed >= 1);
  assert.ok(r.failureCount >= 1);
  const f = r.failures[0];
  assert.ok(f && String(f.title).includes("subtracts"), JSON.stringify(r.failures));
  assert.ok(String(f.file).includes(".test.mjs"), "失败项要指到文件");
  assert.equal(typeof f.line, "number");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("test: 认不出项目时明确要 command，而不是猜一个跑", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-ultra-test-empty-"));
  const r = await testAction({ cwd: dir });
  assert.equal(r.ok, false);
  assert.match(String(r.reason), /command/);
  assert.deepEqual(r.failures, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("test: 显式 command 生效，退出码原样返回", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-ultra-test-cmd-"));
  const r = await testAction({ cwd: dir, command: "node -e process.exit(3)" });
  assert.equal(r.exitCode, 3);
  assert.equal(r.ok, false);
  assert.equal(r.parser, "generic");
  fs.rmSync(dir, { recursive: true, force: true });
});
