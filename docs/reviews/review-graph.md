# graph.js 独立审查（只读）

审查对象 `projects/ops-ultra/lib/tools/graph.js`（443 行）；路径语义对照 `lib/core/paths.js`。未修改任何源码，未执行任何命令。

| 严重度 | 文件:行号 | 问题 | 触发条件（什么输入会踩到） | 建议修法 |
|---|---|---|---|---|
| P1 | graph.js:170 | ESM 多行 import 被整条漏掉：`[^'"\n]*?` 禁止换行，跨行 import 永远匹配失败 | `import {\n  a,\n  b\n} from "./x"`（prettier printWidth 折行的 import，TS/ESM 项目极常见）→ 该文件 0 条入边，若只被这一处引用就被判成孤儿，环也随之断开 | 在 stripped 上先做「语句折叠」：遇 `import`/`export` 开头的行把后续换行折成空格（限 3 行内），再跑原正则；或允许 `\{[^}]*\}` 跨行 |
| P1 | graph.js:255,293,398 | tryCandidates 返回的是候选拼串而不是真实文件名；Windows 大小写不一致时同一文件产生两个节点名 | `import "./utils"` 而磁盘为 `Utils.js`（NTFS 不区分大小写，statSync 命中）→ edge.to="utils.js"，nodes 里是 "Utils.js"；fanIn 落到幽灵键，真实文件误报孤儿，topFanIn 出现 Not in files 的条目 | 命中后统一 `fs.realpathSync.native(c)`，或按目录缓存 readdir 名称做大小写映射再 rel() |
| P1 | graph.js:306,321 | >1MB 被跳过的文件仍可成为 internal 边的目标，产生悬挂节点 | A.js 里 `import "./big.js"` 且 big.js 1.2MB → big 不进 nodes，但 edges.to="big.js" 存在，fanIn/fanOut 与 files 数不一致，孤儿统计漏掉它 | buildGraph 维护 skipped 集合，命中即丢弃该边（或计入 unresolved 并标 reason=超大文件） |
| P1 | graph.js:410,425,436 | 环数达 maxCycles 上限后直接截断，cycleCount 等于已收集数，note 不提示还有未统计的环 | 一个有 50 个独立环的目录、默认 maxCycles=10 → 报告「循环依赖 10 个」，用户当成全集 | 增加 `cycleLimitReached: cycles.length >= limit`，note 追加"环数达到上限 N，可能还有未统计" |
| P1 | graph.js:304,308 | 源文件读失败（EACCES／扫描期间被删除）静默 continue，文件仍留在 nodes | 一个 0600 的 .js 或扫描中被 mv 掉的 .ts → 该文件 0 条边、fanIn=0、非入口 → 报成孤儿，note 一条不提 | catch 里累加 unreadable 计数并从 nodes 剔除，note 写明"X 个文件无法读取" |
| P1 | graph.js:31-52 | collect 只有文件数上限，没有目录数／时间预算，全程同步 readdirSync | `{path:"C:/", allowOutside:true}`，或工作区里有几十万非源码文件（png/dll）的巨树：文件数永远到不了 20000，于是遍历完整棵树，工具长时间不返回 | 加 MAX_DIRS 与 startTime 预算，循环内超限即 truncated=true 返回 |
| P2 | graph.js:205 | Python 首行带 BOM 时该行不匹配（`^[ \t]*from` 前多了一个 U+FEFF） | `\uFEFFfrom os import path` 作为文件第一行（Windows 记事本存 UTF-8 with BOM）→ 首行 import 丢边 | strip 阶段把开头的 U+FEFF 当空白抹成空格（保持等长），或在 fromRe 前允许 `\uFEFF` |
| P2 | graph.js:101-106 | 只认 `\n` 作换行：CR-only（老 Mac）文件里 `// 注释\rimport x from "y"` 的 import 被整段当注释抹掉，且所有行号都算成 1 | 用 `\r` 结尾的 .js/.py（某些老脚本、跨平台拷贝）→ 真实代码行被吞，行号全错 | `\r` 也作为行终止符：line/single/double 在 `\r` 复位，buildLineStarts 同时记录 `\r` 后起点 |
| P2 | graph.js:307 | UTF-16 文件按 utf8 读，语法字符被 NUL 打断，静默 0 条边 | 记事本「Unicode」存盘的 .js（FF FE 开头）→ readFileSync("utf8") 解出 `i\0m\0p\0o\0r\0t`，所有 pattern 失效，该文件成孤儿且无提示 | 读前查 BOM（FF FE / FE FF）与 NUL 密度，命中则 skippedEncoding++ 并跳过 |
| P2 | graph.js:266-267 | `from . import x` 的候选顺序把 `dir + ".py"` 排在 `__init__.py` 之前，包目录与同名 .py 并存时误命中兄弟模块 | `a/pkg/__init__.py` 与 `a/pkg.py` 同时存在，`a/pkg/mod.py` 里 `from . import x` → 边指向 `a/pkg.py` 而不是 `a/pkg/__init__.py` | rest 为空时候选只保留 `path.join(target,"__init__.py")`，不要拼 `target + ".py"` |
| P2 | graph.js:172-173 | require / import( 两个 pattern 没有左边界，会把同名子串当依赖 | `myrequire("./x")` 或 `loader.import("./x")`（对象方法名恰好叫 import）→ 凭空多一条边 | 两个 pattern 前加 `(?:^|[^.\w$])`，与 pattern 1 保持一致 |
| P2 | graph.js:273-278 | Python 绝对导入每遇一条就向上最多 8 层、每层 3 次 existsSync，且无缓存 | 3000 个 .py × 平均 10 条绝对导入 ≈ 72 万次同步 stat → 整体扫目录明显变慢 | 以"起始目录"为 key memoize 探测到的仓库根（Map），一次扫描只探一次 |
| P2 | graph.js:282 | 拼错/大小写不一致的内部 py 模块被静默归为外部包，unresolvedCount 不增 | `from util import x`（实际是 `utils`）→ external 列表里凭空出现名为 util 的第三方包，缺失依赖不漏报 | 若 spec 首段与工作区顶层目录名仅差大小写／编辑距离，或工作区内存在同名目录但缺 .py，则记 unresolved |
| P2 | graph.js:395 | 空目录早返回的对象缺少另外 12 个字段（truncated/edgeCount/edgesShown/edgesOverflow/externalCount/unresolvedCount/cycleCount/depthLimited/skippedLarge/orphanCount/topFanIn/topFanOut） | 对只含 node_modules 的目录调用 → 下游读 `res.cycleCount` 得 undefined，JSON.stringify 直接丢掉这些键 | 用同一个结果构造器出两条路径，或早返回时把计数类字段全部补 0/[]/false |
| P2 | graph.js:351 | 12 层深度限制按"当前 DFS 深度"计数，被截断的节点不标色，同一节点的环是否被统计取决于从哪个入口先访问（即 readdir 顺序） | 同一条 A→B→…→N 长链，从 index.js 起 DFS 时深度 13 截断、从叶子起 DFS 深度 2 就能继续 → 两次扫描（甚至不同机器）给出不同的 cycleCount，且 note 只说"可能没统计到" | 深度限制改为记录"路径长度不可达即标 color=3"，或对超深节点整体跳过并在 note 里报告其数量 |
| P2 | graph.js:293,315 | 只分析子目录时（path:"src"），Python 绝对导入仍向上探测到工作区根，跨范围边被判"解析到工作区外"并计入 unresolved | `{path:"src"}` + `from app.utils import x`（app 在工作区根）→ 边被丢，unresolvedCount 虚高，reason 说"在工作区外"但实际障碍是"在分析范围外" | 探测上限设为 graphAction 的 root，越界时 reason 改为"在分析目录外"，并单列 outOfScope 计数 |
| P2 | graph.js:41 | 目录遍历只靠 Dirent.isSymbolicLink 防环，没有 (dev, ino) visited 集合 | Windows junction／网络盘挂载点在部分 Node 版本与文件系统上按目录返回（isSymbolicLink=false）→ 同一子树被重复遍历，maxFiles 被重复消耗、truncated 提前为真 | 维护 `dev:ino` visited Set（statSync 一次），目录已访问即跳过 |

**无 P0**：未发现会写错文件、破坏数据或必然崩溃的路径（最重的两条是多行 import 漏边与 Windows 大小写节点分裂，均归 P1）。

**结论**：可以带着已知问题发版 —— 它只读、不写文件、所有截断与跳过都有计数字段兜底；但「多行 import 漏边」和「Windows 大小写节点分裂」会让依赖方向本身失真，发版前应在 note 里显式声明这两项未覆盖。
