// graph 语义回归：注释与字符串里的 import 不得变成幽灵边。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { graphAction } from "../lib/tools/graph.js";

test("graph: 注释与字符串里的 import 不产生边，真实 import 必须产生", () => {
  const dir = path.join(process.cwd(), ".tmp-ghost-" + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, "a.js"), "export default 1;\n");
    fs.writeFileSync(path.join(dir, "real.js"), "import a from './a.js';\nexport default a;\n");
    fs.writeFileSync(
      path.join(dir, "fake.js"),
      [
        "// import x from './x.js';",
        "/* import y from './y.js'; */",
        "const s = \"import z from './z.js'\";",
        "const q = 'import v from \"./v.js\"';",
        "export default s + q;",
        "",
      ].join("\n"),
    );
    const r = graphAction({ path: dir, cwd: dir });
    assert.equal(r.edgeCount, 1, "只应有 real.js 到 a.js 一条边");
    assert.equal(r.unresolvedCount, 0, "幽灵边会同时污染 unresolved");
    assert.equal(r.cycles.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("graph: 真实相对导入被正确解析成内部边而不是 unresolved", () => {
  const dir = path.join(process.cwd(), ".tmp-real-" + process.pid);
  fs.mkdirSync(path.join(dir, "lib"), { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, "lib", "b.js"), "export const b = 2;\n");
    fs.writeFileSync(path.join(dir, "lib", "a.js"), "import b from './b.js';\nexport default b;\n");
    fs.writeFileSync(path.join(dir, "main.js"), "import a from './lib/a.js';\nconsole.log(a);\n");
    const r = graphAction({ path: dir, cwd: dir });
    assert.equal(r.files, 3);
    assert.equal(r.edgeCount, 2, "main->lib/a 与 lib/a->lib/b 各一条");
    assert.equal(r.unresolvedCount, 0);
    assert.equal(r.orphanCount, 0, "main.js 是入口被排除，a.js 与 b.js 都被导入，孤儿应为 0");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("graph: 没有 .git/package.json 标记时 Python 绝对导入仍算内部边", () => {
  const dir = path.join(process.cwd(), ".tmp-pyabs-" + process.pid);
  fs.mkdirSync(path.join(dir, "pkg"), { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, "pkg", "__init__.py"), "");
    fs.writeFileSync(path.join(dir, "pkg", "a.py"), "X = 1\n");
    fs.writeFileSync(path.join(dir, "main.py"), "import pkg.a\nfrom pkg.a import X\n");
    const r = graphAction({ path: dir, cwd: dir });
    assert.equal(r.edgeCount, 2, "两条绝对导入都要落到 pkg/a.py");
    assert.equal(r.unresolvedCount, 0);
    assert.equal((r.external || []).length, 0, "自家模块不得被统计成第三方包");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
