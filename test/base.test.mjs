// 基准目录回归：插件进程 cwd 是 DSH profile 目录，工具必须用宿主注入的根。
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { withBase, currentBase, baseDirOf, resolvePath } from "../lib/core/paths.js";
import { TOOLS } from "../lib/index.js";

function tool(name) {
  const t = TOOLS.find((x) => x.name === name);
  assert.ok(t, "缺少工具 " + name);
  return t;
}

test("withBase 决定相对路径基准，离开后自动还原", () => {
  const root = path.resolve("work", "tmp", "base");
  assert.equal(withBase(root, () => currentBase()), root);
  assert.equal(withBase(root, () => baseDirOf("sub")), path.join(root, "sub"));
  assert.equal(withBase(root, () => resolvePath(undefined, "a.txt")), path.join(root, "a.txt"));
  assert.equal(currentBase(), process.cwd());
});

test("绝对 cwd 参数优先于基准", () => {
  const root = path.resolve("work", "tmp", "base2");
  const abs = path.resolve("other", "dir");
  assert.equal(withBase(root, () => baseDirOf(abs)), abs);
});

test("withBase 对异步函数同样生效", async () => {
  const root = path.resolve("work", "tmp", "base3");
  const got = await withBase(root, async () => {
    await new Promise((r) => setTimeout(r, 5));
    return currentBase();
  });
  assert.equal(got, root);
  assert.equal(currentBase(), process.cwd());
});

test("超时或异常后基准仍会还原", () => {
  const root = path.resolve("work", "tmp", "base4");
  assert.throws(() => withBase(root, () => { throw new Error("boom"); }));
  assert.equal(currentBase(), process.cwd());
});

test("ultra_json 的相对路径跟着注入的基准走", async () => {
  const root = path.resolve("work", "tmp", "base5");
  const r = await withBase(root, () => tool("ultra_json").execute({ action: "keys", file: "nope.json" }));
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes(root), "错误信息应指向注入的基准目录，实际：" + r.reason);
});

test("ultra_doctor 回显当前基准目录", async () => {
  const root = path.resolve("work", "tmp", "base6");
  const r = await withBase(root, () => tool("ultra_doctor").execute({ force: false }));
  assert.equal(r.baseDir, root);
});
