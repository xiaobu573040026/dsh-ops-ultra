# fix: projects/ops-ultra/lib/tools/env.js（六条 P1）

状态：**已修复并验证**。只改这一个文件；无新增依赖；已有字段全部保留，只新增字段。

## 改动清单（文件:行号）

| # | 位置 | 改动 |
|---|---|---|
| 1 | env.js:290,292,297-298,321 | PATH 段先归一化；`limit` 只裁 `pathDirs`（:292），索引用完整 `entries`+execPath 目录（:297-298）；新增 `notIndexedDirs`（:321），空数组=全部段都已索引 |
| 2 | env.js:188-189,239,252,324 | 第 9 个同名候选不再静默丢弃：撞上限的键进 `truncated`（:189），查询命中即 `truncated:true`（:239,:252），顶层 `truncatedNames`（:324） |
| 3 | env.js:34,87-90,185,237 | 只有 Windows 折叠大小写（`CASE_INSENSITIVE`），POSIX 原名精确匹配；建索引与查找共用 `indexKey()` |
| 4 | env.js:97-99,109-115,290 | `normalizeDir()` 用 `path.resolve(currentBase(), dir)` 解析相对段（`currentBase` 由 `../core/paths.js` 导入）；found 全是绝对路径 |
| 5 | env.js:204,245-247,250-251 | POSIX 追加 `(st.mode & 0o111) !== 0`；不可执行候选不进 found，进 `probes[i].skipped[]`；found 为空时 `probes[i].reason` 为 `not-executable` |
| 6 | env.js:97-99,120-121,167-169,218-221,322 | UNC/`//host` 一律不 stat/readdir：`indexSkipped:[{dir,reason:'unc-network'}]`（:168,:322），`pathDirs[].skipped=true`（:121），绝对路径 probe 同样跳过（:218-221） |

`truncated` 约定：**始终输出布尔值**，无截断时为 `false`，不省略（`:213`、`:216`、`:252`）。

## 验收（本机 Windows / Node 24）

1. `node --check lib/tools/env.js` → 退出码 0。
2. 临时脚本 `.tmp-envprobe.mjs`（用后已删）13/13 通过，关键输出：
   - 相对段：`PATH=bin`，进程 cwd 设成 `.tmp-envprobe-root`，`withBase(baseA)` → found 为 `...\baseA\bin\envprobe-inbase.cmd`（证明走 currentBase 而非 cwd），8ms。
   - UNC：`PATH=\\127.0.0.1\__envprobe_nope__\bin;<real>` → `indexSkipped` 元素 `{dir:"\\127.0.0.1\__envprobe_nope__\bin",reason:"unc-network"}`，`notIndexedDirs` 同值，`pathDirs[0].skipped=true`，3ms 返回（无 SMB 阻塞），同 PATH 其它段仍被索引。
   - 截断：10 个目录各含 `envprobe-many.cmd` → `found=8`、`truncated=true`、`truncatedNames` 含 `envprobe-many.cmd`；`limit:4` 时 `pathDirs=4` 而 `pathIndexed=11`/`pathEntries=10`（索引未被 limit 裁）。
3. `npm test 2>&1 | tail -20` → `tests 111 / pass 111 / fail 0`，EXIT=0。
   - 中途出现过一次 `lock: 同一目标从不同 cwd 抢锁互斥` 失败（third.test.mjs:18 的 setup 在 Windows 上 `rmSync` 撞 ENOTEMPTY），重跑全绿；该用例不 import env.js，与本次改动无关。

## 剩余 P2（本次未做）

- env.js:80-84 POSIX `isExecName` 恒 true，`pathDirs[].count` 是条目总数而非可执行数。
- env.js:231 stem 剥离 `.ps1`，但 `EXTS` 不含 `.ps1`，`probe` 传 `x.ps1` 查不到。
- env.js:22,41-48 Windows 上 `$VAR` 规则会误展开 `C:\$Recycle.Bin` 这类合法目录名。
- env.js:65-78 按分隔符直接 split，引号内的 `;`/`:` 被拆断（缺引号感知状态机）。
- env.js:299 `names.slice(0,20)` 静默截断 probe，无 `probesTruncated` 标记。
- env.js:313-314 `process.cwd()` 在 cwd 被删时抛 ENOENT，整个返回失败。
- env.js:131 路径存在但不是目录时 `exists:false`，语义与事实相反。
- env.js:176-182 索引仍对每个目录全量 `readdirSync`（注释已改成与事实一致），未与 dirInfo 共用一次 opendir 流式遍历。
- 顺手修一条：`env.js:177-181` readdir 失败不再静默 continue，收进 `indexSkipped`（原 P2 第 11 条）。
