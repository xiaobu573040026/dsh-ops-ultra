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
