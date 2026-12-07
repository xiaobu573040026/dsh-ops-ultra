import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodingAction } from "../lib/tools/encoding.js";
import { graphAction } from "../lib/tools/graph.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ops-ultra-fix-"));

test("encoding: UTF-32LE 的 CRLF 判 crlf，不再把每个换行数成 cr+lf", () => {
  const dir = tmp();
  const file = path.join(dir, "u32.txt");
  const head = Buffer.from([0xff, 0xfe, 0x00, 0x00]);
  const unit = (ch) => Buffer.from([ch, 0, 0, 0]);
  fs.writeFileSync(file, Buffer.concat([head, unit(0x61), unit(0x0d), unit(0x0a), unit(0x62), unit(0x0d), unit(0x0a)]));
  const r = encodingAction({ action: "inspect", path: file, allowOutside: true });
  const f = r.files[0];
  assert.equal(f.encoding, "utf32le");
  assert.equal(f.eol, "crlf");
  assert.equal(f.mixed, false);
  assert.equal(f.crlf, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("encoding: 只换编码不改行尾时，to.eol 如实报 mixed", () => {
  const dir = tmp();
  const file = path.join(dir, "mixed.txt");
  fs.writeFileSync(file, Buffer.from("a\r\nb\n", "utf8"));
  const r = encodingAction({ action: "convert", path: file, encoding: "utf8", allowOutside: true });
  assert.equal(r.ok, true);
  assert.equal(r.from.eol, "mixed");
  assert.equal(r.to.eol, "mixed");
  assert.equal(r.applied, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("encoding: 符号链接目标拒绝改写，链接本身不被替换", () => {
  const dir = tmp();
  const real = path.join(dir, "real.txt");
  const link = path.join(dir, "link.txt");
  fs.writeFileSync(real, Buffer.from("a\r\nb\r\n", "utf8"));
  let linked = true;
  try { fs.symlinkSync(real, link, "file"); } catch { linked = false; }
  if (linked) {
    const r = encodingAction({ action: "convert", path: link, to: "lf", allowOutside: true });
    assert.equal(r.ok, false);
    assert.match(String(r.reason), /符号链接/);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(real, "utf8"), "a\r\nb\r\n");
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("graph: 折行的多行 import 不能漏边", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "a.js"), 'import {\n  b,\n  c\n} from "./b.js";\nexport const x = b + c;\n');
  // export 折行同样不能漏边
  fs.writeFileSync(path.join(dir, "b.js"), 'export {\n  c\n} from "./c.js";\n');
  fs.writeFileSync(path.join(dir, "c.js"), "export const c = 2;\n");
  const r = graphAction({ path: dir, allowOutside: true });
  assert.equal(r.edgeCount, 2);
  assert.deepEqual(r.edges.map((e) => e.to).sort(), ["b.js", "c.js"]);
  // 入口 a.js 没人引用，孤儿只该有它自己
  assert.deepEqual(r.orphans, ["a.js"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("graph: 大小写不一致时边指向磁盘真实文件名，不产生幽灵键", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "a.js"), 'import "./utils.js";\n');
  fs.writeFileSync(path.join(dir, "Utils.js"), "export const u = 1;\n");
  const r = graphAction({ path: dir, allowOutside: true });
  assert.equal(r.edgeCount, 1);
  assert.equal(r.edges[0].to, "Utils.js");
  assert.ok(!r.orphans.includes("Utils.js"), "真实文件不能被当成孤儿");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("graph: 超过 1MB 的目标文件不算悬挂边，并如实上报", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "a.js"), 'import "./big.js";\n');
  fs.writeFileSync(path.join(dir, "big.js"), Buffer.alloc(1024 * 1024 + 10, 0x61));
  const r = graphAction({ path: dir, allowOutside: true });
  assert.equal(r.skippedLarge, 1);
  // big.js 仍是图节点（只是没分析出它的出边），这条边不悬挂；跳过事实必须出现在 note 里
  assert.equal(r.edgeCount, 1);
  assert.equal(r.danglingEdges, 0);
  assert.match(String(r.note), /未参与分析/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("graph: 环数达到 maxCycles 时标记 limitReached，不谎报全集", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "x.js"), 'import "./y.js";\n');
  fs.writeFileSync(path.join(dir, "y.js"), 'import "./x.js";\n');
  fs.writeFileSync(path.join(dir, "p.js"), 'import "./q.js";\n');
  fs.writeFileSync(path.join(dir, "q.js"), 'import "./p.js";\n');
  const r = graphAction({ path: dir, allowOutside: true, maxCycles: 1 });
  assert.equal(r.cycleCount, 1);
  assert.equal(r.cycleLimitReached, true);
  assert.match(String(r.note), /maxCycles/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("graph: 空目录也返回完整字段，不下发 undefined", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "readme.txt"), "no source here");
  const r = graphAction({ path: dir, allowOutside: true });
  assert.equal(r.ok, true);
  assert.equal(r.files, 0);
  for (const k of ["edgeCount", "cycleCount", "cycleLimitReached", "readFailedCount", "danglingEdges", "orphanCount", "depthLimited"]) {
    assert.equal(typeof r[k], "number" === typeof r[k] ? "number" : "boolean", k);
    assert.notEqual(r[k], undefined, k);
  }
  assert.ok(Array.isArray(r.topFanIn) && Array.isArray(r.orphans));
  fs.rmSync(dir, { recursive: true, force: true });
});
