// 0.2.5 三个新工具的回归：环境诊断、编码行尾、依赖图。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withBase } from "../lib/core/paths.js";
import { envAction } from "../lib/tools/env.js";
import { encodingAction } from "../lib/tools/encoding.js";
import { graphAction } from "../lib/tools/graph.js";

function mkTmp(name) {
  const dir = path.resolve(".tmp-insight", name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("env: 结构完整，且 node 一定能在自身目录或 PATH 中被定位", () => {
  const r = envAction({});
  assert.equal(r.ok, true);
  assert.equal(r.platform, process.platform);
  assert.ok(Array.isArray(r.pathDirs));
  assert.ok(r.pathEntries >= 0);
  const node = r.probes.find((x) => x.name === "node");
  assert.ok(node, "默认应探测 node");
  assert.ok(node.found.length >= 1, "node 必须能被定位");
  assert.ok(typeof r.disk.ok === "boolean");
});

test("env: baseDir 跟随注入的根，cwd 仍是进程真实值", () => {
  const root = mkTmp("envroot");
  const r = withBase(root, () => envAction({ probe: ["node"], limit: 8 }));
  assert.equal(r.baseDir, root);
  assert.equal(r.cwd, process.cwd());
  assert.ok(r.pathDirs.length <= 8);
});

test("encoding: crlf / bom / lf / binary 四种判定", () => {
  const dir = mkTmp("enc");
  fs.writeFileSync(path.join(dir, "crlf.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a\r\nb\r\n", "utf8")]));
  fs.writeFileSync(path.join(dir, "lf.txt"), "a\nb\n");
  fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0)]));

  const r = encodingAction({ action: "inspect", path: dir });
  assert.equal(r.ok, true);
  assert.equal(r.scanned, 3);
  const by = (n) => r.files.find((f) => path.basename(f.file) === n);
  assert.equal(by("crlf.txt").eol, "crlf");
  assert.equal(by("crlf.txt").bom, "utf8");
  assert.equal(by("lf.txt").eol, "lf");
  assert.equal(by("bin.dat").binary, true);
  assert.equal(r.summary.mixed, 0);
});

test("encoding: 预览不动盘，confirm 才改写并留备份", () => {
  const dir = mkTmp("enc2");
  const f = path.join(dir, "x.txt");
  fs.writeFileSync(f, "a\r\nb\r\n");
  const before = fs.readFileSync(f);

  const preview = encodingAction({ action: "convert", path: f, to: "lf" });
  assert.equal(preview.ok, true);
  assert.equal(preview.applied, false);
  assert.equal(preview.changed, true);
  assert.ok(fs.readFileSync(f).equals(before), "预览不得改盘");

  const done = encodingAction({ action: "convert", path: f, to: "lf", confirm: true });
  assert.equal(done.applied, true);
  assert.equal(typeof done.backup, "string");
  assert.ok(fs.existsSync(done.backup), "必须留下备份");
  assert.equal(fs.readFileSync(f, "utf8"), "a\nb\n");
});

test("encoding: 非 UTF-8 拒绝改写，不产生半截文件", () => {
  const dir = mkTmp("enc3");
  const f = path.join(dir, "gbk.txt");
  const raw = Buffer.from([0xc4, 0xe3, 0xbd, 0xd0, 0x0a]);
  fs.writeFileSync(f, raw);
  const r = encodingAction({ action: "convert", path: f, to: "lf", confirm: true });
  assert.equal(r.ok, false);
  assert.ok(fs.readFileSync(f).equals(raw), "拒绝后原文件必须一字不动");
});

test("encoding: 转 utf16le 一律带 BOM，且能被 TextDecoder 原样读回", () => {
  const dir = mkTmp("enc4");
  const f = path.join(dir, "u8.txt");
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("中文\nok\n", "utf8")]));
  const r = encodingAction({ action: "convert", path: f, encoding: "utf16le", confirm: true });
  assert.equal(r.ok, true);
  assert.equal(r.applied, true);
  assert.equal(r.to.bom, "utf16le");
  const raw = fs.readFileSync(f);
  assert.equal(raw[0], 0xff);
  assert.equal(raw[1], 0xfe);
  assert.equal(new TextDecoder("utf-16le").decode(raw.subarray(2)), "中文\nok\n");
});

test("encoding: utf16le 转回 utf8 时去掉 BOM，不残留 0xFF 0xFE", () => {
  const dir = mkTmp("enc5");
  const f = path.join(dir, "u16.txt");
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hi\n", "utf16le")]));
  const r = encodingAction({ action: "convert", path: f, encoding: "utf8", confirm: true });
  assert.equal(r.applied, true);
  assert.equal(r.to.bom, null);
  assert.equal(fs.readFileSync(f, "utf8"), "hi\n");
});

test("encoding: 工作区外的路径默认拒绝改写，allowOutside 才放行", () => {
  const outside = path.resolve(process.cwd(), "..", ".tmp-outside-enc-" + process.pid + ".txt");
  fs.writeFileSync(outside, "a\r\n");
  try {
    const r = encodingAction({ action: "convert", path: outside, to: "lf", confirm: true });
    assert.equal(r.ok, false);
    assert.match(String(r.reason), /工作区外/);
    assert.equal(fs.readFileSync(outside, "utf8"), "a\r\n", "拒绝后原文件不得改动");
    const ok = encodingAction({ action: "convert", path: outside, to: "lf", confirm: true, allowOutside: true });
    assert.equal(ok.applied, true);
    assert.equal(fs.readFileSync(outside, "utf8"), "a\n");
  } finally {
    fs.rmSync(outside, { force: true });
  }
});

test("encoding: UTF-16LE 的 CRLF 不被判成 mixed", () => {
  const dir = mkTmp("enc6");
  const f = path.join(dir, "u16crlf.txt");
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a\r\nb\r\n", "utf16le")]));
  const r = encodingAction({ action: "inspect", path: f });
  const one = r.files[0];
  assert.equal(one.encoding, "utf16le");
  assert.equal(one.eol, "crlf");
  assert.equal(one.mixed, false);
  assert.equal(one.crlf, 2);
  assert.equal(one.lf, 0);
  assert.equal(one.lines, 2);
});

test("encoding: 同一秒内二次转换不会覆盖上一次的备份", () => {
  const dir = mkTmp("enc7");
  const f = path.join(dir, "twice.txt");
  fs.writeFileSync(f, "a\r\n");
  const r1 = encodingAction({ action: "convert", path: f, to: "lf", confirm: true });
  const r2 = encodingAction({ action: "convert", path: f, to: "crlf", confirm: true });
  assert.notEqual(r1.backup, r2.backup);
  assert.equal(fs.readFileSync(r1.backup, "utf8"), "a\r\n");
  assert.equal(fs.readFileSync(r2.backup, "utf8"), "a\n");
});

test("encoding: 大文件只采样头部，标出 sampled 与真实字节数", () => {
  const dir = mkTmp("enc8");
  const f = path.join(dir, "big.txt");
  fs.writeFileSync(f, "x\n".repeat(200000));
  const r = encodingAction({ action: "inspect", path: f });
  const one = r.files[0];
  assert.equal(one.sampled, true);
  assert.ok(one.sampleBytes <= 256 * 1024);
  assert.equal(one.bytes, 400000);
  assert.equal(r.summary.sampled, 1);
});

test("graph: 内部边、环、外部包、孤儿都被识别", () => {
  const dir = mkTmp("graph");
  fs.writeFileSync(path.join(dir, "a.js"), "import b from './b.js';\nexport const x = 1;\n");
  fs.writeFileSync(path.join(dir, "b.js"), "import c from './c.js';\nexport default 1;\n");
  fs.writeFileSync(path.join(dir, "c.js"), "import a from './a.js';\nexport default 1;\n");
  fs.writeFileSync(path.join(dir, "d.js"), "import _ from 'lodash';\nexport default _;\n");

  const r = graphAction({ path: dir });
  assert.equal(r.ok, true);
  assert.equal(r.files, 4);
  assert.ok(r.edgeCount >= 3, "应有至少三条内部边，实际 " + r.edgeCount);
  assert.ok(r.cycleCount >= 1, "a→b→c→a 应被识别为环");
  assert.ok(r.external.some((e) => e.pkg === "lodash"));
  assert.ok(r.orphans.includes("d.js"), "d.js 无人引用，应列为孤儿");
});

test("graph: 工作区外的目录默认拒绝，allowOutside 才分析", () => {
  const outside = path.resolve(process.cwd(), "..");
  const r = graphAction({ path: outside, limit: 10 });
  assert.equal(r.ok, false);
  assert.match(String(r.reason), /工作区外/);
});

test("graph: 超过 1MB 的文件被跳过并在 note 里如实报告", () => {
  const dir = mkTmp("graph2");
  fs.writeFileSync(path.join(dir, "a.js"), "import b from './b.js';\n");
  fs.writeFileSync(path.join(dir, "b.js"), "export default 1;\n");
  fs.writeFileSync(path.join(dir, "huge.js"), "//" + "x".repeat(1024 * 1024 + 10));
  const r = graphAction({ path: dir });
  assert.equal(r.ok, true);
  assert.equal(r.skippedLarge, 1);
  assert.match(String(r.note), /1MB/);
});

test("graph: 超过 12 层的环不被静默忽略，用 depthLimited 标出来", () => {
  const dir = mkTmp("graph3");
  const N = 15;
  for (let i = 0; i < N; i += 1) {
    const next = (i + 1) % N;
    fs.writeFileSync(path.join(dir, "n" + i + ".js"), "import n" + next + " from './n" + next + ".js';\n");
  }
  const r = graphAction({ path: dir });
  assert.equal(r.ok, true);
  assert.equal(r.cycleCount, 0, "15 层环超过深度限制，不应被算出来");
  assert.equal(r.depthLimited, true, "但必须显式标出可能漏检");
});

test("graph: python 的相对导入与绝对导入分别归类", () => {
  const dir = mkTmp("graphpy");
  fs.mkdirSync(path.join(dir, "pkg"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pkg", "__init__.py"), "");
  fs.writeFileSync(path.join(dir, "pkg", "mod.py"), "x = 1\n");
  fs.writeFileSync(path.join(dir, "pkg", "main.py"), "from .mod import x\nimport os\n");
  const r = graphAction({ path: dir });
  assert.equal(r.ok, true);
  assert.ok(r.edgeCount >= 1, "相对导入应解析成内部边");
  assert.ok(r.external.some((e) => e.pkg === "os"), "os 应归为外部包");
});
