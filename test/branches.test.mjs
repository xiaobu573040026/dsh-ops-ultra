// action 级分支覆盖：补上此前「只声明、从未以 action:"x" 调用过」的分支。
// 覆盖：git 的 log/diff/blame/branch/show/conflict/stash/remote/tag、net probe、result prune、glob kind=directory。
import test from "node:test";
import assert from "node:assert/strict";
import { gitAction } from "../lib/tools/git.js";
import { portProbe } from "../lib/tools/net.js";
import { globAction } from "../lib/tools/globgrep.js";
import { resultAction } from "../lib/tools/result.js";

const here = process.cwd();
const git = (p) => gitAction({ cwd: here, ...p });

test("git: log 返回提交且命令正确", async () => {
  const r = await git({ action: "log", limit: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.action, "log");
  assert.match(r.command, /^git log --oneline/);
  assert.ok(r.lineCount >= 1, "仓库应有提交");
});

test("git: diff 的 file 追加 -- 分隔，staged 插入 --cached", async () => {
  const a = await git({ action: "diff", file: "package.json" });
  assert.equal(a.ok, true);
  assert.match(a.command, /-- package\.json$/);
  const b = await git({ action: "diff", staged: true });
  assert.match(b.command, /^git diff --cached/);
});

test("git: blame 指定行区间", async () => {
  const r = await git({ action: "blame", file: "package.json", startLine: 1, endLine: 3 });
  assert.equal(r.ok, true);
  assert.match(r.command, /-L 1,3/);
  assert.ok(r.lineCount >= 1);
});

test("git: branch/show/remote/tag 各自可执行且输出可判", async () => {
  const br = await git({ action: "branch" });
  assert.equal(br.ok, true);
  assert.ok(br.lineCount >= 1);
  const sh = await git({ action: "show" });
  assert.equal(sh.ok, true);
  assert.match(sh.command, /^git show --stat/);
  const rm = await git({ action: "remote" });
  assert.match(rm.output, /origin/);
  const tg = await git({ action: "tag" });
  assert.match(tg.output, /v0\.5\.0/);
});

test("git: conflict 在干净工作区为空、stash 可执行", async () => {
  const cf = await git({ action: "conflict" });
  assert.equal(cf.ok, true);
  assert.equal(cf.lineCount, 0);
  const st = await git({ action: "stash" });
  assert.equal(st.ok, true);
  assert.equal(typeof st.lineCount, "number");
});

test("git: 未知 action 被拒并列出 10 个允许值", async () => {
  const r = await git({ action: "nope" });
  assert.equal(r.ok, false);
  assert.equal(r.allowed.length, 10);
});

test("net: probe 关闭端口返回 open:false 且不抛错", async () => {
  const r = await portProbe({ port: 1, timeoutMs: 500 });
  assert.equal(r.ok, true);
  assert.equal(r.open, false);
  assert.ok(r.ms >= 0);
});

test("net: probe 三个越界端口都给出 reason 而不是抛错", async () => {
  for (const bad of [0, 70000, "x"]) {
    const r = await portProbe({ port: bad });
    assert.equal(r.ok, false);
    assert.match(r.reason, /1-65535/);
  }
});

test("result: prune 清掉过期快照", async () => {
  const put = await resultAction({ action: "put", ttlMs: 1, items: [{ a: 1 }] });
  assert.equal(put.ok, true);
  await new Promise((r) => setTimeout(r, 30));
  const pr = await resultAction({ action: "prune" });
  assert.equal(pr.ok, true);
  assert.ok(pr.pruned >= 1, "刚 put 的 1ms 快照应被清掉，pruned=" + pr.pruned);
});

test("glob: kind=directory 只列目录并带 kind 字段", async () => {
  const r = await globAction({ cwd: here, pattern: ["lib/*"], kind: "directory", outputMode: "details" });
  assert.equal(r.ok, true);
  assert.equal(r.kind, "directory");
  assert.ok(r.matches.length >= 2, "lib 下至少 core 与 tools");
  assert.ok(r.matches.every((m) => m.kind === "directory"));
  assert.ok(r.matches.some((m) => m.path === "lib/core"), JSON.stringify(r.matches.map((m) => m.path)));
  assert.ok(r.matches.some((m) => m.path === "lib/tools"));
});
