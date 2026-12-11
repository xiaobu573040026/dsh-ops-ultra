# 社区生态扫描（2026-12）

对 GitHub 上的 DSH 插件生态做一次盘点，回答「ops-ultra 还缺什么、该吸收什么」。

数据来源：`kejixiaoliang/awesome-dsh-plugins`（443+ 插件、14 类，浅克隆到 `work/tmp/awesome-dsh-plugins`）、
`omdsh-dev/dsh-toolkit`（十件套 monorepo，克隆到 `work/tmp/dsh-toolkit`）、`zhu1090093659/dsh-web`。

## 生态事实

- 官方安装方式：`dsh plugin --profile <p> add <pkg>`；官方发现渠道是 npm + GitHub `dsh-plugin` topic，**没有内置市场**。
- 社区已有 443+ 插件，14 类：工具、技能、MCP、多 Agent、上下文记忆、UI 主题、浏览器搜索、通知、多模态、工作流自动化、基础设施、桌面/TUI/移动、娱乐、官方核心。
- 工具类（`plugins/tools.md`）里与 ops-ultra 同领域的有 25+ 个，多数是「单工具单插件」形态。

## 与 ops-ultra 的对照

| 能力 | ops-ultra | 社区对应 | 差异 → 结论 |
|---|---|---|---|
| 结构化 diff | `ultra_diff`（文本/行级、忽略空白/大小写/CR） | `dsh-tool-diff`（文本/JSON/CSV/Markdown 结构化、124 用例） | 社区覆盖「JSON/CSV 语义 diff」，我们只做文本行 diff → **可吸收语义 diff 的 JSON 路径级比较** |
| JSON 查询 | `ultra_json`（点路径 + 通配 + 转换） | `dsh-tool-json`（JMESPath 子集，66 用例） | JMESPath 表达式更强 → **可选**（点路径已够用，JMESPath 引入语法负担） |
| CSV/表格 | `ultra_table`（RFC 4180、分隔符探测、GBK） | `dsh-tool-csv`（50 用例，严格引号） | 我们的编码探测 + 分页更全，社区更细 → 持平 |
| 正则 | `ultra_regex`（跨文件、预览、原子写） | `dsh-tool-regex`（worker 硬超时、静态解释、63 用例） | **缺 worker 超时保护**（灾难性回溯会卡住主进程）→ **应吸收** |
| 编码/哈希 | `ultra_encoding`（BOM/UTF-8/UTF-16 探测、md5/sha1/sha256/sha512、换行转换） | `dsh-tool-encoding`（base64/url/hex/UUID，46 用例） | **缺 base64/url/hex 编解码与 UUID** → **应吸收** |
| 数学求值 | 无 | `dsh-tool-calculator`（递归下降、无 eval，31 用例） | 缺 → 可吸收（但 OPS 也没有，非 parity 缺口） |
| 描述统计 | 无 | `dsh-tool-stat`（百分位/频数/相关性，82 用例） | 缺 → 可吸收（分析类高频） |
| 时区/ISO 8601 | 无 | `dsh-tool-time`（IANA 时区、日历运算，65 用例） | 缺 → 可吸收 |
| JSON Schema | 无 | `dsh-tool-schema`（验证/路径/解释，125 用例） | 缺 → 可吸收（插件开发常用） |
| Markdown | 无 | `dsh-tool-markdown`（HTML↔MD、GFM 表格、TOC、白名单安全，71 用例） | 缺 → 可吸收 |
| Git | `ultra_git`（10 个 action） | `dsh-tool-git`（+ 危险命令守卫） | **缺危险命令守卫**（`reset --hard`/`clean -fd` 无拦截）→ **应吸收** |
| 安全扫描 | 无 | `dsh-security-scan`（密钥/私钥模式扫描） | 缺 → 可吸收 |
| 写前快照 | 无（`expectedRevision` 只做冲突检测） | `beforewrite`（写前存版本 + 回滚） | 缺 → 可吸收（与我们的 revision 机制互补） |
| 安全删除 | `ultra_pathop`（直接删） | `dsh-safe-delete`（回收站） | 缺 → 可选（Windows 回收站 API 复杂） |
| 端口占用处置 | `ultra_net` + `ultra_proc`（查/kill） | `dsh-port-guard`（复用/切换/精确 kill） | 我们的组合已覆盖 → 持平 |
| 环境探测 | `ultra_env` + `ultra_doctor` | `dsh-scout`（运行环境/资源/端口/服务） | 持平 |
| 文档读写 | `ultra_doc`（docx/xlsx/pptx/pdf 抽取） | `dsh-cowork`（有界单元格寻址读写） | **缺「写」**（我们只读）→ 可选 |
| 工具发现 | 无 | `dsh-tool-search`（按需发现 + 渐进式 schema） | 与 PTC 的 `discover_tools` 同类，属 DSH 宿主能力 → 不在本包范围 |
| Sleep | 无 | `dsh-plugin-sleep`（可取消的 sleep） | 可选 |
| 解释器 | `ultra_sh`（通用 shell） | `dsh-plugin-interpreters`（run_python/run_node） | 通用 shell 已覆盖 → 持平 |

## 可吸收清单（按价值/成本排序）

1. **`ultra_encoding` 扩展 base64/url/hex/UUID** — 低成本、高频（编解码是日常刚需），OPS 没有但社区有。
2. ~~`ultra_git` 危险命令守卫~~ — **已评估，不适用**：`ultra_git` 的 10 个 action 全是只读（status/log/diff/blame/branch/show/conflict/stash/remote/tag），不执行 `reset --hard` / `clean -fd` / `push --force`，没有可守的命令面。
3. **`ultra_regex` 灾难回溯防护** — 高价值。实测确认它在主进程用 `new RegExp` + `re.exec`（`lib/tools/regex.js:30,185`），嵌套量词（如 `(a+)+$`）会卡死 DSH 事件循环。本轮先上**零成本预检**：编译时检测嵌套量词并回 `risk` 字段提示；完整 worker 隔离留作后续（需把匹配逻辑搬进 worker，成本高）。
4. ~~写前快照~~ — **已落地**：`ultra_write` 新增 `backup: true`，写盘前把原文件复制到 `<root>/.ops-ultra/backups/`，返回 `backupPath`；与 `expectedRevision` 互补（冲突检测管并发、快照管回滚）。
5. **新工具 `ultra_stats`（描述统计）/`ultra_calc`（安全求值）/`ultra_time`（ISO 8601）** — 低成本、高频，但非 OPS parity 缺口，属「超越 OPS」的增量。

## 不吸收的理由

- **JMESPath 全量语法**：点路径 + `[*]` 通配已覆盖 90% 场景，引入 JMESPath 解析器收益不抵复杂度。
- **`doc_write`（写 Office）**：需要完整 OOXML 写入引擎，与「读抽取」不是同一量级；需要时用官方 `office` 技能。
- **PTC / `discover_tools`**：属 DSH 宿主能力（`@deepseek-ai/dsh-tool-executor-ptc`），第三方插件不能替代（见 `docs/ops-parity.md:74`）。
- **持久 shell**：本机 bundle 本体锁在 0.2.1-alpha.2 且不可替换（锚点 A-339），不是本包能解决的。

## 设计模式吸收（比功能更重要）

| 模式 | 社区做法 | ops-ultra 现状 | 动作 |
|---|---|---|---|
| 零依赖纯函数 | calculator 无 eval、schema 零动态 | ✓ 已是（package.json 零 dependencies） | 保持 |
| 测试密度 | 723 用例 / 10 工具 ≈ 72 用例/工具 | 140 用例 / 36 工具 ≈ 3.9 | **差距大**，按风险补测 |
| worker 硬超时 | regex 用 worker 隔离灾难性回溯 | 无 | 吸收（见可吸收 3） |
| 原子挂载 + 逆序回滚 | meta 包 apply 失败时逆序回滚 | patch 单 row，无回滚需求 | 保持 |
| 危险操作守卫 | git 危险命令守卫 | 无 | 吸收（见可吸收 2） |
| 白名单解析 | markdown HTML 解析白名单 | 无 HTML 解析 | 不适用 |

## 结论

- **功能面**：ops-ultra 已覆盖 OPS 全部 20 工具 + 更多（36 工具），在「工具广度」上不落后于社区任何单插件。
- **质量面**：与社区头部的差距在**测试密度**和**安全守卫**（worker 超时、危险命令拦截、写前快照）。
- **下一步**：按可吸收清单 1→2→3→4→5 顺序落地，每项配回归测试。
