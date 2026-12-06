// 0.2.2 第二批回归：P2 级修复的边界行为。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { run } from "../lib/core/exec.js";
import { record, query } from "../lib/core/audit.js";
import { gitAction } from "../lib/tools/git.js";
import { sliceChars } from "../lib/tools/desk.js";
import { parseNetstat, filterPorts } from "../lib/tools/net.js";

const BASE = path.resolve(".tmp-fourth");
let seq = 0;
function setup() {
  const dir = path.join(BASE, "c" + (++seq));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("exec: decode=auto 能把 GBK 输出正确解码", async () => {
  // 直接写 GBK 字节，绕开代码页设置：d6d0 cec4 = 中文
  const code = 'process.stdout.write(Buffer.from([0xd6,0xd0,0xce,0xc4]))';
  const r = await run("node", ["-e", code], { decode: "auto", timeoutMs: 20000 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.stdout, "中文");
});

test("exec: 默认仍是 UTF-8，不改变既有输出", async () => {
  const r = await run("node", ["-e", 'process.stdout.write("hi")'], { timeoutMs: 20000 });
  assert.equal(r.stdout, "hi");
});

test("audit: count 是命中总数，returned 是本次返回条数", () => {
  const dir = setup();
  for (let i = 0; i < 3; i++) record({ cwd: dir, tool: "ultra_regex", action: "replace", path: "a.txt", ok: true, ms: i });
  const r = query({ cwd: dir, limit: 2 });
  assert.equal(r.count, 3);
  assert.equal(r.returned, 2);
  assert.equal(r.entries.length, 2);
  const empty = query({ cwd: path.join(dir, "nope") });
  assert.equal(empty.total, 0);
  assert.equal(empty.returned, 0);
});

test("git: truncated 与 output 的实际行数一致", async () => {
  const dir = setup();
  const g = (...args) => run("git", args, { cwd: dir, timeoutMs: 20000 });
  const init = await g("init");
  if (!init.ok) return; // 本机没有 git 时跳过
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(dir, "f" + i + ".txt"), "x");
  const r = await gitAction({ action: "status", cwd: dir, limit: 5 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  // status 的显示上限是 200 行：limit 小于 200 时不该把结果误标成截断
  assert.equal(r.truncated, false);
  assert.ok(r.output.split("\n").filter(Boolean).length > 5, r.output.slice(0, 200));
});

test("desk: sliceChars 不切坏 emoji", () => {
  assert.equal(sliceChars("😀😀😀", 2), "😀😀");
  assert.equal(sliceChars("abc", 10), "abc");
  assert.equal(Array.from(sliceChars("a😀b😀", 3)).length, 3);
});

test("net: netstat 解析与 filter（按端口与按 pid）", () => {
  // 固定样本：不依赖真实监听状态，避免 netstat 时序造成的 flaky
  const sample = [
    "  TCP    127.0.0.1:62716        0.0.0.0:0              LISTENING       1234",
    "  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       5678",
    "  TCP    127.0.0.1:5000         127.0.0.1:62716        ESTABLISHED     1234",
  ].join("\r\n");
  const rows = parseNetstat(sample, "win32", false);
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.equal(rows[0].local, "127.0.0.1:62716");
  assert.equal(rows[0].pid, 1234);
  assert.equal(rows[1].state, "LISTENING");
  const byPort = filterPorts(rows, "62716");
  assert.equal(byPort.length, 1);
  const byPid = filterPorts(rows, "5678");
  assert.equal(byPid.length, 1);
  assert.equal(byPid[0].local, "0.0.0.0:8080");
  assert.equal(filterPorts(rows, "").length, 2);
  assert.equal(parseNetstat("garbage", "win32", false).length, 0);
});

