# graph.js 语义修正报告（缺陷 A / B / C）

状态：**已修复并验证**（`node --check lib/tools/graph.js` 通过；按约束未运行 `npm test`）
写范围：只改 `lib/tools/graph.js`（302 → 443 行），另加本报告。返回体字段名与结构未变（edges/edgesTotal/edgesOverflow/external/unresolved/unresolvedTotal/skippedLarge/cycles/depthLimited/orphans/topFanIn/topFanOut…）；只在内部 spec 对象上新增 `kind` / `optional` 标记，不进返回体。

## 缺陷 A：注释与字符串里的 import 变成幽灵边

改前：`extractJs`（原 62-80 行）把 4 条正则直接跑在全文上，`// import x from "./y"`、`/* import a from "./b" */`、`const s = 'import x from "./z"'` 全部命中并解析成真实依赖 —— 源码里删掉的旧 import 仍挂在图上，影响面判断连带出错。
改后：先 `stripCommentsAndStrings(text, "js")` 生成**等长镜像**（注释与字符串内容全替换成空格，引号与 `\n` 原样保留），4 条正则只跑镜像；spec 再回原文同区间用**非全局副本**重匹配一次拿真实路径（镜像里引号内已是空格，必须回原文取）；行号仍按原文 index 换算，因此等长替换保住了位置语义。`extractPy` 走同一函数（Python 的 `#`、单/双引号、三引号 docstring）。
代码位置：`stripCommentsAndStrings` lib/tools/graph.js:86-162；`extractJs` 内 strip 调用 :168、镜像匹配 :182、原文回取 :184、行号换算 :187；`extractPy` 的 strip :204。

## 缺陷 B：lineOf 是 O(imports × filesize)

改前：`lineOf(text, index)`（原 56-60 行）每条 import 从 0 扫到 index 数 `\n`。1MB 文件 × 200 条 import ≈ 2 亿次字符扫描，且完全重复。
改后：`buildLineStarts(text)` 单遍扫描记录每个 `\n` 之后的 index，`lineOfIndexed(starts, index)` 二分定位。原 `lineOf` 已删除（全文件不再有该符号）。这些索引建在**原文**上，与缺陷 A 的等长镜像互不干扰。
代码位置：`buildLineStarts` lib/tools/graph.js:58-62，`lineOfIndexed` :64-72（`while (lo < hi)` 的 `mid = (lo + hi + 1) >> 1` 上界二分）；行起点数组各建一次 :166（extractJs）/ :202（extractPy），`lineOfIndexed` 调用点 :187（js）、:218 / :220 / :223 / :229（py）。

实测（bench.mjs，同一文件、同一批 200 个匹配位置）：big/big.js 218990 字节 / 10201 行 / 200 条 import —— 旧 `lineOf` 逐条从头重数 **197.3 ms**，新「建数组 + 二分」**6.4 ms**（约 31 倍）。`graphAction` 端到端同一目录 3 次为 118.3 / 73.9 / 64.3 ms（含读文件、遍历、建图），最后一条边行号 10200 = 期望值。

## 缺陷 C：Python 相对导入的点数语义

结论：**点数语义已验证正确，未改动**；**`from . import a, b` 漏边确实存在，已修**。两者分开说，避免为改而改。

点数（已验证正确）：`resolvePy`（:259-270）用 `dots = spec.length - spec.replace(/^\.+/, "").length`（:262）取点数，`for (let i = 1; i < dots; i += 1) parent = path.dirname(parent)`（:265）只上溯 `dots - 1` 层，`rest` 从 `parent` 往下拼。于是 `fromFile` 所在目录即「当前包」：`.` → 同目录，`..` → 上一级，`...` → 上两级，与 CPython 的 `__package__` 语义一致。`resolvePy` 一行未改（现 :259-283 与原文一致）。实测 `pkg/sub/deep.py` 的 `from .. import b` 正确落到 `pkg/b.py`。
改前：`extractPy` 把 `from . import a, b` 解析成 spec = `"."`，只产生一条指向包 `__init__.py` 的边，**名字列表整段丢弃** —— `from . import helper` 这种最常见的包内引用在图上完全消失。
改后：`/^\.+$/` 分支（:215-222）先按名字展开 `.a` / `..b` 的子模块边（`pyImportNames` :194-198 去括号、剥 `as` 别名、只留合法标识符），再补一条点锚点边（包 `__init__.py`，Python 确实会先导入包）。名字边带 `optional: true`（:218），`buildGraph` :325-327 对解析失败的 name 直接跳过 —— 包内符号（`from . import SOME_CONST`）不是缺失模块，不该污染 `unresolved`。跨行括号写法 `from . import (\n a, b\n)` 在 :211-214 补齐（最多向后看 400 字符）。

## stripCommentsAndStrings 的已知局限（有意不处理）

1. **不识别正则字面量**：`/import x from "y"/` 里的内容被当代码（实测 e4.js 因此产生 1 条 spec 为 `\.\/e3\.js` 的 unresolved）；更严重的是正则里出现的 `//` 或 `/*`（如 `/a\/\/b/`）会被当成注释起点，吞掉该行剩余内容。这是本函数最大的已知缺口，要修需要带上「前一个 token 能否接除数」的上下文判定，成本远超收益。
2. **JSX/HTML 文本里的撇号**（`<div>Don't</div>`）会被当作字符串开头。缓解：单/双引号字符串遇到**未转义换行**即强制收尾（:103），把误判范围压在一行内，不扩散成跨文件幽灵边。
3. **Python f-string** 按普通字符串整体抹除；`f"{'a'}"` 这种同种引号嵌套会提前收尾，但同样只影响一行。
4. **模板字符串 `${...}`**：`${` 与配对 `}` 抹成空格，内部按代码保留（:134、:151-158），所以模板里真正的 `import()` 仍会被提取（实测 t.js／e2.js）；`${` 的那个 `{` 不参与深度计数，嵌套花括号靠 `exprStack` 逐层配对。取舍：不解析模板表达式的语法，只保证括号配对正确。
5. 内存为 O(n)：`new Array(n)` + 逐字符赋值 + `join`，1MB 上限（`MAX_FILE_BYTES` lib/tools/graph.js:7）下单文件约数 MB 级开销，可接受。

## 自测样本（临时夹具 work/tmp/graph-semantics，验完已删除，仓库无残留）

| 夹具 | 内容 | 实际结果 |
| --- | --- | --- |
| js/ | a.js 正常 import；b.js 行注释里的 import；c.js 字符串里的 import；d.js 跨 3 行块注释里的 2 条 import + 第 5 行真实 import；t.js 模板字符串里的 import + 真实 `import("./real.js")` | 4 条边，行号 3 / 4 / 5 / 4 全准，unresolved 0，**无幽灵边** |
| py/ | a.py `from . import b`；b.py `from .mod import x`；doc.py docstring 里的 `import os` 与 `from . import ghost`；sub/deep.py `from .. import b` | 5 条边（`.b` / `.` / `.mod` / `..b` / `..`），docstring 零边，unresolved 0 |
| edge/ | e1 字符串与行内注释同行；e2 模板嵌套 + 真实动态 import；e4 正则字面量 | e1 无幽灵边、e2 仅 1 条正确边、e4 产生 1 条 unresolved（局限 1 的实证） |
| big/ | 218990 字节、10201 行、200 条 import | 200 条边，末条行号 10200，热态 64.3 ms |

同目录的 `lib/tools/regex.js:78`（`lineStarts`）与 `:84`（`lineOf`）已有同构的「行起点数组 + 二分」实现，本次改法与其保持一致的风格（仅作参照，该文件未改动）。

## 验证状态

- `node --check lib/tools/graph.js`：**通过**
- 夹具 4 组：**全部符合预期**（含 1 处已知局限的显式记录）
- `npm test`：**按约束未运行**（同目录有同事在跑），需由主控在合并后统一跑
- SKIP_DIRS、`resolveJs` 候选扩展名、`graphAction` 参数校验：**未触碰**
