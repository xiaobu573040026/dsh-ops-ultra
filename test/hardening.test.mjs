// 0.2.7 加固回归：每一条都对应一个真实会误判/丢数据的缺陷。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { encodingAction } from "../lib/tools/encoding.js";
import { envAction } from "../lib/tools/env.js";
import { graphAction } from "../lib/tools/graph.js";
import { withBase } from "../lib/core/paths.js";
import { regexAction } from "../lib/tools/regex.js";
import { writeAction } from "../lib/tools/files.js";

let seq = 0;
function tmpDir(prefix) {
  const dir = path.join(process.cwd(), ".tmp-" + prefix + "-" + process.pid + "-" + (seq++));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("encoding: 魔数判二进制（NUL 比例只有 0 的 PNG 也必须判出来）", () => {
  const dir = tmpDir("magic");
  try {
    const f = path.join(dir, "a.png");
    const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(f, Buffer.concat([head, Buffer.alloc(20000, 0x41)]));
    const r = withBase(dir, () => encodingAction({ action: "inspect", path: dir }));
    const row = r.files.find((x) => x.file.endsWith("a.png"));
    assert.ok(row, "PNG 应当出现在结果里");
    assert.equal(row.binary, true, "魔数命中即二进制");
    assert.equal(row.encoding, "binary");
    // 二进制不能参与换行统计，否则 mixed 会被 0D 0A 1A 0A 虚高
    assert.equal(r.summary.mixed, 0);
    assert.equal(r.summary.binary, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("encoding: UTF-32LE 被识别为 utf32le 且拒绝改写", () => {
  const dir = tmpDir("u32");
  try {
    const f = path.join(dir, "u32.txt");
    // FF FE 00 00 = UTF-32LE BOM；若按 utf16le 规则匹配，正文会解出 U+0000 前缀
    fs.writeFileSync(f, Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x61, 0x00, 0x00, 0x00, 0x0a, 0x00, 0x00, 0x00]));
    const r = withBase(dir, () => encodingAction({ action: "inspect", path: dir }));
    const row = r.files[0];
    assert.equal(row.bom, "utf32le");
    assert.equal(row.encoding, "utf32le");
    assert.equal(row.decodable, false);
    const c = withBase(dir, () => encodingAction({ action: "convert", path: f, to: "lf", confirm: true }));
    assert.equal(c.ok, false);
    assert.match(String(c.reason), /UTF-32/);
    // 拒绝改写后原始字节必须一字不差
    assert.equal(fs.readFileSync(f).length, 12);
    assert.deepEqual([...fs.readFileSync(f).subarray(0, 4)], [0xff, 0xfe, 0x00, 0x00]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("encoding: UTF-16BE 只改行尾时保留字节序与 BOM", () => {
  const dir = tmpDir("be");
  try {
    const f = path.join(dir, "be.txt");
    const body = Buffer.from("a\r\nb\r\n", "utf16le");
    body.swap16();
    fs.writeFileSync(f, Buffer.concat([Buffer.from([0xfe, 0xff]), body]));
    const c = withBase(dir, () => encodingAction({ action: "convert", path: f, to: "lf", confirm: true }));
    assert.equal(c.ok, true);
    assert.equal(c.applied, true);
    assert.equal(c.to.encoding, "utf16be", "只改行尾不得把 BE 改成 LE");
    assert.equal(c.to.bom, "utf16be");
    const out = fs.readFileSync(f);
    assert.deepEqual([...out.subarray(0, 2)], [0xfe, 0xff], "BOM 必须仍是 BE");
    const text = new TextDecoder("utf-16be", { fatal: true }).decode(out.subarray(2));
    assert.equal(text, "a\nb\n");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("encoding: 截断时必须有 note，不能把前 N 个文件的统计当全库结论", () => {
  const dir = tmpDir("trunc");
  try {
    for (let i = 0; i < 4; i += 1) fs.writeFileSync(path.join(dir, "f" + i + ".txt"), "a\r\nb\r\n");
    const r = withBase(dir, () => encodingAction({ action: "inspect", path: dir, limit: 2 }));
    assert.equal(r.truncated, true);
    assert.equal(r.scanned, 2);
    assert.match(String(r.note), /limit/);
    assert.match(String(r.note), /广度优先/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("encoding: 跳过点目录但不跳过 .github / .storybook 这类放源码的", () => {
  const dir = tmpDir("dot");
  try {
    fs.mkdirSync(path.join(dir, ".github"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".vscode"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".github", "ci.yml"), "a: 1\n");
    fs.writeFileSync(path.join(dir, ".vscode", "settings.json"), "{}\n");
    const r = withBase(dir, () => encodingAction({ action: "inspect", path: dir }));
    const names = r.files.map((x) => path.basename(x.file));
    assert.ok(names.includes("ci.yml"), ".github 里确实有源码/配置，应当被扫描");
    assert.ok(!names.includes("settings.json"), ".vscode 属于编辑器状态目录，跳过");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("env: 绝对路径 probe 不再拼 PATH，且标记 absolute", () => {
  const r = envAction({ probe: [process.execPath], limit: 4 });
  const p = r.probes[0];
  assert.equal(p.absolute, true);
  assert.equal(p.found.length, 1);
  assert.equal(p.found[0].path, process.execPath);
});

test("env: 敏感路径默认脱敏，verbose 才给全路径", () => {
  const r = envAction({ limit: 4 });
  assert.equal(r.envPaths, null, "默认不得把家目录/AppData 全路径写进返回值");
  const keys = Object.keys(r.envs);
  if (keys.length) {
    assert.equal(r.envs[keys[0]].set, true);
    assert.equal(typeof r.envs[keys[0]].chars, "number");
  }
  const v = envAction({ limit: 4, verbose: true });
  assert.ok(v.envPaths && typeof v.envPaths === "object");
  assert.equal(typeof v.processCwd, "string");
  assert.equal(v.processCwd, v.cwd, "两个字段同值，避免读者把 profile 目录当成工作区");
});

// ---------- 0.5.10 加固：灾难回溯预检 + 写前快照 ----------

test("regex: 嵌套量词被标成 nested-quantifier", async () => {
  const r = await regexAction({ pattern: "(a+)+", path: "./lib/tools/codec.js", limit: 1 });
  assert.equal(r.risk, "nested-quantifier");
  const r2 = await regexAction({ pattern: "(?:x+)+y", path: "./lib/tools/codec.js", limit: 1 });
  assert.equal(r2.risk, "nested-quantifier");
});

test("regex: 重叠分支加量词被标成 overlapping-alternation", async () => {
  const r = await regexAction({ pattern: "(a|aa)+", path: "./lib/tools/codec.js", limit: 1 });
  assert.equal(r.risk, "overlapping-alternation");
});

test("regex: 普通模式不误报风险", async () => {
  for (const p of ["\\d+", "(abc)+", "^foo$"]) {
    const r = await regexAction({ pattern: p, path: "./lib/tools/codec.js", limit: 1 });
    assert.equal(r.risk, null, p);
  }
});

test("write: 新建文件不产生快照", async () => {
  const dir = tmpDir("nobak");
  try {
    const r = await writeAction({ action: "write", path: "a.txt", content: "v1", cwd: dir });
    assert.equal(r.ok, true);
    assert.equal(r.files[0].backupPath, null);
    assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "v1");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("write: backup:true 覆盖前留下原内容，快照落在 .ops-ultra/backups", async () => {
  const dir = tmpDir("bak");
  try {
    fs.writeFileSync(path.join(dir, "b.txt"), "old-content", "utf8");
    const r = await writeAction({ action: "write", path: "b.txt", content: "new-content", cwd: dir, backup: true });
    assert.equal(r.ok, true);
    assert.ok(r.files[0].backupPath, "应当返回 backupPath");
    assert.match(r.files[0].backupPath, /^\.ops-ultra\/backups\/b\.txt\./);
    assert.equal(fs.readFileSync(path.join(dir, r.files[0].backupPath), "utf8"), "old-content");
    assert.equal(fs.readFileSync(path.join(dir, "b.txt"), "utf8"), "new-content");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("write: backup:true 但原文件不存在时不报错", async () => {
  const dir = tmpDir("bakfresh");
  try {
    const r = await writeAction({ action: "write", path: "c.txt", content: "fresh", cwd: dir, backup: true });
    assert.equal(r.ok, true);
    assert.equal(r.files[0].backupPath, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
