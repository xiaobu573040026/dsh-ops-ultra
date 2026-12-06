import test from "node:test";
import assert from "node:assert/strict";
import { run, clip, hasCommand, resetCommandCache } from "../lib/core/exec.js";
import { capabilityReport } from "../lib/core/caps.js";
import { structuredSearch, structuredRewrite } from "../lib/tools/sense.js";
import { gitAction } from "../lib/tools/git.js";
import { portList, portProbe, httpProbe } from "../lib/tools/net.js";

test("exec: 成功命令返回 exitCode 0 与 stdout", async () => {
  const r = await run(process.platform === "win32" ? "cmd" : "echo", process.platform === "win32" ? ["/c", "echo hello"] : ["hello"]);
  assert.equal(r.ok, true);
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /hello/);
});

test("exec: 非零退出不抛异常，错误信息保留", async () => {
  const r = await run(process.platform === "win32" ? "cmd" : "sh", process.platform === "win32" ? ["/c", "exit 3"] : ["-c", "exit 3"]);
  assert.equal(r.ok, false);
  assert.equal(r.exitCode, 3);
});

test("exec: 不存在的命令返回结构化失败而不是抛出", async () => {
  resetCommandCache();
  const r = await run("definitely-not-a-real-binary-xyz", []);
  assert.equal(r.ok, false);
  assert.ok(r.error);
});

test("exec: clip 保留头尾并标明省略量", () => {
  const text = "A".repeat(100) + "B".repeat(1000) + "C".repeat(100);
  const out = clip(text, 200);
  assert.ok(out.length < text.length);
  assert.match(out, /省略/);
  assert.ok(out.startsWith("A"));
  assert.ok(out.endsWith("C"));
});

test("capabilities: 返回 present/missing 且 node 必然存在", async () => {
  const r = await capabilityReport(true);
  assert.ok(Array.isArray(r.present));
  assert.ok(r.present.includes("node"));
});

test("sense: 缺 pattern 直接拒绝并给示例", async () => {
  const r = await structuredSearch({});
  assert.equal(r.ok, false);
  assert.match(r.hint, /\$A/);
});

test("sense: 搜索自身源码能命中 tools.register 且标注后端", async () => {
  const r = await structuredSearch({ pattern: "$A.tools.register($B)", path: "lib/index.js", limit: 5 });
  assert.equal(r.ok, true);
  assert.ok(["ast-grep", "ripgrep"].includes(r.backend));
  assert.ok(r.matchCount >= 1);
});

test("sense: 重写默认 dry-run，不写盘", async () => {
  const r = await structuredRewrite({ pattern: "NO_SUCH_TOKEN_ABC", replacement: "X", path: "lib/index.js" });
  assert.equal(r.dryRun, true);
  assert.equal(r.applied, false);
});

test("git: status 在仓库内返回 ok 与命令回显", async () => {
  const hasGit = await hasCommand("git");
  if (!hasGit) { assert.ok(true, "skip: no git"); return; }
  const r = await gitAction({ action: "status", cwd: process.cwd() });
  assert.equal(typeof r.ok, "boolean");
  assert.match(r.command, /^git status/);
});

test("net: ports 能解析出监听端口", async () => {
  const r = await portList({});
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.ports));
});

test("net: 探测一个几乎必然关闭的端口应返回 open=false", async () => {
  const r = await portProbe({ host: "127.0.0.1", port: 63999, timeoutMs: 500 });
  assert.equal(r.open, false);
});

test("net: http 探测非法 URL 被拒绝", async () => {
  const r = await httpProbe({ url: "example.com" });
  assert.equal(r.ok, false);
});