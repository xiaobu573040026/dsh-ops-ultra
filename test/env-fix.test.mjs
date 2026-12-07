import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { envAction } from "../lib/tools/env.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ops-ultra-env-"));

// Windows 上 PATH 的键名可能是 Path 也可能是 PATH，两个都设，避免读到旧值
function withPath(value, fn) {
  const keys = process.platform === "win32" ? ["Path", "PATH"] : ["PATH"];
  const prev = new Map(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) process.env[k] = value;
  try { return fn(); } finally {
    for (const [k, v] of prev) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test("env: limit 只裁返回的目录数，不裁参与建索引的目录", () => {
  const dir = tmp();
  const dirs = [];
  for (let i = 1; i <= 6; i += 1) {
    const d = path.join(dir, "d" + i);
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, "envprobe" + i + ".cmd"), "@echo off");
    dirs.push(d);
  }
  const r = withPath(dirs.join(";"), () => envAction({ probe: ["envprobe6"], limit: 4 }));
  assert.equal(r.pathEntries, 6);
  assert.equal(r.pathDirsReturned, 4);
  assert.ok(r.pathIndexed >= 6, "第 5、6 个目录也必须进索引");
  assert.equal(r.probes[0].found.length, 1, "limit 外的目录里的命令不能被报成 missing");
  assert.ok(String(r.probes[0].found[0].path).toLowerCase().endsWith("envprobe6.cmd"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("env: UNC 段记为 skipped 且不阻塞，同 PATH 其它段仍可用", () => {
  const dir = tmp();
  const real = path.join(dir, "bin");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "envunc.cmd"), "@echo off");
  const bs = String.fromCharCode(92);
  const bad = bs + bs + "127.0.0.1" + bs + "__ops_ultra_nope__" + bs + "bin";
  const started = Date.now();
  const r = withPath(bad + ";" + real, () => envAction({ probe: ["envunc"], limit: 10 }));
  const ms = Date.now() - started;
  assert.equal(r.ok, true);
  assert.ok(r.indexSkipped.some((s) => s.reason === "unc-network"), "UNC 段必须被标记而不是被访问");
  assert.equal(r.probes[0].found.length, 1);
  assert.ok(ms < 5000, "UNC 段不能把调用拖到 SMB 超时：" + ms + "ms");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("env: 同名命令超过候选上限时如实上报 truncated", () => {
  const dir = tmp();
  const dirs = [];
  for (let i = 1; i <= 9; i += 1) {
    const d = path.join(dir, "m" + i);
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, "envdup.cmd"), "@echo off");
    dirs.push(d);
  }
  const r = withPath(dirs.join(";"), () => envAction({ probe: ["envdup"], limit: 20 }));
  assert.equal(r.probes[0].found.length, 8, "候选上限是 8");
  assert.equal(r.probes[0].truncated, true);
  assert.ok(r.truncatedNames.some((n) => String(n).includes("envdup")), "截断必须在顶层可见");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("env: Windows 的 PATH 段里 $ 是字面量，不做变量展开", () => {
  if (process.platform !== "win32") return;
  const dir = tmp();
  const real = path.join(dir, "real");
  fs.mkdirSync(real);
  const BS = String.fromCharCode(92);
  const fake = "C:" + BS + "$Recycle.Bin";
  const r = withPath([fake, real].join(";"), () => envAction({ probe: ["node"], limit: 10 }));
  const dirs = r.pathDirs.map((d) => d.dir);
  assert.ok(dirs.some((d) => d.includes("$Recycle.Bin")), "$ 必须原样保留（当前: " + dirs.join(" | ") + "）");
  assert.ok(!dirs.some((d) => d === "C:" + BS + ".Bin"), "不能展开成 C:\\.Bin");
  fs.rmSync(dir, { recursive: true, force: true });
});
