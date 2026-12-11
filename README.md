# dsh-ops-ultra

给 DeepSeekRuntime 补手脚：**文件批处理与分段读、diff/stat、正则与 AST 改写、结构化数据、进程与端口、数据库、归档、文档、OCR、剪贴板、通知、证书、命令执行与后台作业**，外加一层**跨工具写入治理**（写者锁 + 审计 + 自检）。

零常驻进程 —— 不拉起 MCP 子进程、不占端口；37 个工具全部由本包自己实现，不依赖任何已卸载的插件。

> **当前版本 0.5.10**（2026-12-12）· 验证状态：`npm test` 154/154，`node test/ops-parity.mjs` 98/98 条 OPS 语义断言，`node test/smoke-all.mjs` 37 个工具 pass=33 / fail=0（另 2 个缺 OCR/文档引擎、1 个为避免弹通知而跳过）。逐条明细见 [CHANGELOG.md](CHANGELOG.md)，与 OPS 的差异见 [docs/ops-parity.md](docs/ops-parity.md)。

## 为什么还需要它

它出身于 `dsh-ops` 的能力缺口清单，但**不是补丁层**：`dsh-ops` 0.5.7 的 20 个工具里，18 项用户能力这里全部有对应实现且语义对齐，另 2 项是它自身 PTC/发现架构的内部工具（逐条对照见 [docs/ops-parity.md](docs/ops-parity.md)），此外还有 23 个它没有的。当初立项的四类缺口仍然成立：

1. **结构化**：只有文本匹配，找不出「同一个表达式出现在条件两侧」这类 AST 形态，也没法按语法树批量改写；
2. **数据**：没有数据库查询、归档打包解压、哈希校验；
3. **文档**：Office 与 PDF 的正文、图片里的文字，都还得人工搬运；
4. **治理**：多个写入方（本插件、VS Code 桥、外部脚本）改同一个文件时没有任何协调机制 —— 这是真实发生过的数据丢失路径，不是理论风险。

不重复造的部分同样清楚：DSH 官方的 `read`/`write`/`edit`/`glob`/`grep`/`pwsh`/`bash_session` 是轻量单文件原语，日常用它更快；需要批量、分段、分页、结构化输出、dry-run 预览、大输出落盘时，才用这里的对应工具。

## 37 个工具

### 文件与批处理（对应 OPS 的 ops_read_files / ops_inspect_local_file / ops_write_file / ops_edit_file / ops_stat / ops_diff / ops_batch / ops_copy / ops_move / ops_remove）

| 工具 | 能力 | 依赖 |
|---|---|---|
| `ultra_write` | 写文件：`content` 整体写入（`files` 一次写多个），`edits` 精确替换（任一处未命中或命中不唯一即整体失败，不写半截），`expectedRevision` 写前校验内容哈希、不匹配或要求 `absent` 而文件已存在就拒写，`dryRun` 给 create/modify/no-change | Node 内置 |
| `ultra_files` | 一次读多个文件，每文件独立 offset/limit，自动探测 UTF-8/UTF-16LE/BE/GB18030，回 revision（内容哈希前缀）与行数；`view:"hex"` 给十六进制视图 | Node 内置 |
| `ultra_stat` | 文件/目录元数据：类型、字节数、mtime/ctime 毫秒、权限位、符号链接目标，`hash:true` 给 sha256（大文件 1 MiB 分块流式算，不整读）；lstat 语义 | Node 内置 |
| `ultra_diff` | 两文件或两段文本 diff：added/removed/same 统计、unified 补丁、带行号的结构化 hunk；可忽略大小写/空白/CR，中段过大时标注 `approximate` | Node 内置 |
| `ultra_pathop` | copy/move/remove 多路径一次做完；默认不跟随符号链接、目标存在即拒、目录操作必须显式 recursive、`dryRun` 只预检 | Node 内置 |
| `ultra_batch` | 批量路径操作的**计划与执行分离**：`plan` 预检全部项（源存在/目标冲突/保护路径/重复目标）并落盘到 `.ops-ultra/batches/`，`resume + id` 才真正执行 | Node 内置 |
| `ultra_grep` | 正则搜内容：五档输出（files_with_matches/content/count/summary/definitions）、前后文、glob 过滤、`exactTotal:false` 时提前停给下界 | Node 内置 |
| `ultra_glob` | glob 匹配：数组 pattern、`!` 排除、`**`、`{a,b}`、`kind=file/directory/all`（directory 能列出空目录）、details 带字节数与 mtime、排序与分页；**按 pattern 固定前缀裁剪扫描面** | Node 内置 |
| `ultra_replace` | 批量替换：字面量或正则、单文件 32MiB、编码保真（UTF-16 原样回写、GB18030 默认拒写）、`dryRun` 预览 | Node 内置 |
| `ultra_table` | CSV/TSV 直读成表：分隔符自动探测、RFC4180 引号与字段内换行、列选择、值裁剪、分页、GBK 自动识别 | Node 内置 |
| `ultra_result` | 大结果引用：`put` 存（≤10000 项/10MB）、`page` 按字节预算分页取、`release` 删、`prune` 清过期 | Node 内置 |
| `ultra_sh` | 命令与后台作业：pwsh/powershell/cmd/bash/sh 自动挑可用的那个，大输出落盘 spill 回「头尾+行数+全量路径」，`background:true` 交后台，`list/logs/wait/kill` 回收 | Node 内置 |

### 代码、数据与服务

| 工具 | 能力 | 依赖 |
|---|---|---|
| `ultra_search` | AST 结构化搜索：`$A && $A`、`$A.bar($$$ARGS)` | ast-grep（缺失时降级为 ripgrep 文本搜索并标注） |
| `ultra_rewrite` | AST 结构化重写，默认 dry-run，`confirm:true` 才落盘 | ast-grep |
| `ultra_graph` | 模块依赖图：JS/TS/Python 的 import 关系、循环依赖、孤儿文件、枢纽文件、外部包统计 | Node 内置 |
| `ultra_regex` | 跨文件正则搜索与替换，预览带首处前后对照，写盘走临时文件 + rename | Node 内置 |
| `ultra_encoding` | 编码与行尾：BOM/utf8/utf16le/binary 探测，crlf/lf/mixed 统计，单文件转换带备份 | Node 内置 |
| `ultra_codec` | 文本编解码：base64 / base64url / url / hex / uuid，严格校验、零依赖 | Node 内置 |
| `ultra_git` | status/log/diff/blame/branch/show/conflict/stash/remote/tag 一次拿到结构化结果 | git |
| `ultra_http` | HTTP 探测：状态码、重定向、响应头、耗时 | Node 内置 fetch |
| `ultra_net` | 监听端口与占用进程、host:port 连通性探测 | netstat / ss |
| `ultra_proc` | 进程列表 / 按名查找 / 进程树 / 端口占用者 / 终止进程（关键进程拒绝） | PowerShell / ps |
| `ultra_watch` | 窗口期内监听文件变更，到点返回事件列表 | Node 内置 fs.watch |
| `ultra_tls` | TLS 证书剩余天数 / 签发者 / SAN / 证书链，A/AAAA/MX/TXT/CNAME 解析 | Node 内置 tls + dns |
| `ultra_env` | 环境与 PATH 诊断：每条 PATH 是否存在、命令定位到绝对路径、磁盘余量 | Node 内置 |
| `ultra_test` | 跑测试或构建：把几万行日志压成「共几个、过几个、挂几个」，失败项给文件、行号与报错首行 | Node 内置 |
| `ultra_json` | JSON / YAML / CSV 的点路径取值、列键、语法校验、改值、格式互转 | Node 内置 + python PyYAML |
| `ultra_db` | SQLite：列表、看列、只读查询、带确认的写入 | Node 内置 `node:sqlite` |
| `ultra_archive` | 归档列成员、解压（默认拦 zip-slip 越界）、打包 | 系统自带 tar |
| `ultra_hash` | 文件或字符串的 md5/sha1/sha256/sha512 | Node 内置 crypto |
| `ultra_doc` | 抽取 docx 段落表格、xlsx 单元格、pptx 文本、pdf 每页 | 本机 python + 对应包 |
| `ultra_ocr` | 图片文字识别，默认中英双语 | tesseract |
| `ultra_clip` | 系统剪贴板读写，中文走 UTF-8 base64 通道 | PowerShell |
| `ultra_notify` | 系统通知气泡，用于长任务结束提醒 | PowerShell |
| `ultra_lock` | 文件级写者锁：改同一文件前先登记，避免互相覆盖 | 无 |
| `ultra_audit` | 查询本插件写操作的 JSONL 记录 | 无 |
| `ultra_doctor` | 后端工具链矩阵：哪些可用、缺什么、怎么装 | 无 |

参数名、返回值都是稳定的；缺后端时返回 `ok:false` 加安装建议，不抛异常、不中断对话。

## 三个真实排查场景

### 为什么这个进程找不到 rg

同一个命令在 shell 里能跑、在智能体进程里报 missing —— 两个进程的 PATH 不同，这是实测过的。

```
ultra_env({ probe: ["rg", "ast-grep", "git"] })
```

返回每条 PATH 目录是否存在、里面有多少可执行文件，以及每个命令命中的绝对路径。命中的目录不在 PATH 里时，把它补进去，或者直接改用绝对路径。

### CRLF 污染与带 BOM 的 JSON

Windows 上最常见的静默破坏：编辑器把整个仓库的 LF 改成 CRLF，diff 全红；或者 JSON 带 BOM，解析器报 Unexpected token。

```
ultra_encoding({ action: "inspect", path: "src" })
ultra_encoding({ action: "convert", path: "a.json", to: "lf", confirm: true })
```

inspect 汇总多少文件混合换行、多少带 BOM、多少非 UTF-8；convert 只接单个文件，写盘前自动备份，非 UTF-8 一律拒绝改写，不会把 GBK 文件按 UTF-8 写坏。

### 改这个文件会影响谁

```
ultra_graph({ path: "src" })
```

输出仓库内文件之间的 import 边、循环依赖、无人引用的孤儿文件、被引用最多的枢纽文件，以及按包统计的外部依赖。只读源码，不执行、不装依赖。

## 结论会标明它有多可信

批量扫描不可能百分之百完整，所以每个可能不完整的结果都带标记 —— 不让你把采样当成全量：

| 字段 | 出现位置 | 含义 |
|---|---|---|
| `truncated` + `note` | `ultra_encoding` / `ultra_graph` | 触及文件数上限，只统计了前 N 个（广度优先），不是全库结论 |
| `sampled` / `sampleBytes` | `ultra_encoding` | 该文件只读了头部 256KB 就下的判定 |
| `skippedDirs` / `skipped` | `ultra_encoding` | 有目录读不了或被跳过，统计不完整 |
| `edgesOverflow` / `unresolvedCount` | `ultra_graph` | 边数触顶，展示的是前 N 条，总数在这些字段里 |
| `depthLimited` | `ultra_graph` | 依赖链超过 12 层，可能有环没检出 |
| `skippedLarge` | `ultra_graph` | 有文件超过 1MB 被跳过，未参与建图 |
| `capped` | `ultra_env` | 目录条目超过 2000，计数是下限 |
| `truncatedBy` / `dirsVisited` | `ultra_encoding` / `ultra_graph` | 是文件数到顶还是目录数到顶，以及实际进过多少目录 |
| `cycleLimitReached` / `cycleLimit` | `ultra_graph` | 环数达到上限就停，可能还有未检出的环 |
| `danglingEdges` | `ultra_graph` | 边指向不在图里的文件（limit 截断所致），已从统计中剔除 |
| `readFailedCount` / `readFailedSample` | `ultra_graph` | 有文件读失败，已从孤儿集合里剔除，不冒充孤儿 |
| `indexSkipped` / `notIndexedDirs` / `truncatedNames` | `ultra_env` | 哪些 PATH 段没被索引（UNC 等）、哪些同名候选被截断 |

看到这些字段就说明结论有边界，别当全量用。

> 每次升级后在宿主里确认工具真的能用：[docs/verify-host.md](docs/verify-host.md) 有 8 条验收清单，每条都写了期望输出和失败时先看哪个字段。

## 内置 minimal 加载失败时怎么修

现象：模式选择器里 minimal 显示「加载失败」，或 `ultra_doctor` 的 `presets` 里 minimal 带 `broken: "persistent-pwsh (@deepseek-ai/dsh-tool-pwsh-persistent): waiting for terminals"`。

根因（本机 2026-12-10 实测）：minimal 的 `persistent-shell` 组依赖 PTY —— 组内 `pty`（`@deepseek-ai/dsh-terminal`，纯 JS 的 backend registry）+ 两方言的 `@deepseek-ai/dsh-terminal-bash` + `@deepseek-ai/dsh-tool-pwsh-persistent`。而 `@deepseek-ai/dsh-terminal` 在 Loader 里只有一个 entry `include:optional-terminal-registry`，状态 `inactive`：

```
cordis_inspect_query(host, Config, listConfigs{name:"@deepseek-ai/dsh-terminal"})
→ entries: [{ id: "include:optional-terminal-registry", status: "inactive" }]
```

于是 `pty` 的 fiber 从未创建（`enabled:false / fiberState:null`），组内 `persistent-pwsh` 停在 `fiberState:0` 等 `terminals`。同一时刻 `optional-terminal-panel` 也一直 `pending (waiting for service: terminals)` —— 两处同源。

排除法：把该组的 `isolate: { terminals: true }` 去掉后重载，`broken` 不变、`pty` 仍 `enabled:false`。**isolate 不是原因。**

修法：在 profile patch 里覆盖 minimal，把整组换成不需要 PTY 的 `@deepseek-ai/dsh-tool-pwsh`（完整片段见 CHANGELOG 0.5.8；本机用的追加脚本在 `work/tmp/append-minimal.mjs`）。覆盖并热重载后：

- `ultra_doctor.presets` 里 minimal 不再有 `broken`
- `ultra_doctor.brokenRows` 变成 `null`
- `ultra_doctor.compositions` 里 minimal 的 `rows` 全 active

代价是 minimal 失去持久 shell（`dsh-tool-pwsh-persistent` 的会话复用）。若上游修好 `optional-terminal-registry`，把 `tool-pwsh` 换回 `persistent-shell` 组即可。

## 安装

> 装好之后，除了 36 个 `ultra_*` 工具，还会多出一个 Agent 模式 **OPS Ultra (PTC)**（id `ops-ultra-ptc`，order 7）：它的工具面与官方 PTC 模式相同，区别只在于工具来自本包。新建会话时在模式选择器里选它即可。

### 方式一：注册成 profile bundle（推荐）

把本包放进 DSH profile 的依赖与 bundle 列表：

```json
{
  "dependencies": {
    "dsh-ops-ultra": "link:/absolute/path/to/ops-ultra"
  },
  "dsh": {
    "profile": {
      "bundles": ["...", "dsh-ops-ultra"]
    }
  }
}
```

### 方式二：只挂一行 patch

如果只想手动接入，在本 profile 的 `cordis.patch.yml` 追加：

```yaml
- insert:
    - id: ops-ultra
      name: dsh-ops-ultra
      disabled: false
```

两种方式都需要重启 DeepSeekRuntime，工具出现在 `ultra_*` 命名空间下。

## 写入治理（这是它和别的工具包最大的区别）

### 写者锁

```text
ultra_lock { action: "acquire", path: "src/app.ts", owner: "agent-a" }
→ { state: "acquired", holder: {...} }

ultra_lock { action: "acquire", path: "src/app.ts", owner: "agent-b" }
→ { state: "busy", holder: { owner: "agent-a", ttlSec: 600 } }
```

锁文件落在 `<项目>/.ops-ultra/locks/`，带 TTL，过期可被抢占。**它的边界必须说清楚**：锁只在自愿遵守者之间有效，它拦不住不查锁的写入方。想要真正防覆盖，得配合下面的读取时校验。

### 审计

所有写类工具（rewrite / regex / json / db / archive / clip / doc / proc）自动往 `<项目>/.ops-ultra/audit.jsonl` 追加一条记录：时间、工具、动作、路径、结果、耗时。`ultra_audit` 可查询、可按工具或路径过滤。出问题时这是唯一能回答「谁在什么时候改了这个文件」的证据链。

### 和 VS Code 桥并存时的规则

如果同时挂了 vscode-agent-bridge，遵守三条就不会丢数据：

1. 同一个文件不要既用 OPS 写、又用桥的 `apply_edit` 写；
2. 桥读完文件后先看 `diskChanged`，为真就先 `revert_file` 再改；
3. 跨工具改同一文件前，`ultra_lock status` 看一眼有没有人在写。

## PTC 模式（与 OPS 的 `ops-ptc` 对齐）

OPS 除了工具，还带一个叫 `ops-ptc` 的模式。它的作用是把「一次调用一个工具」变成「一个代码块里批量调工具」：模型写 `search("a")` 和 `read_file(...)`，执行器在宿主侧跑完再一次性回结果，省掉每步一轮往返。

本包把这一层也接住了，做法是**注册一个 preset，不改 DSH 本体**：

```yaml
- insert:
    - id: ops-ultra
      name: dsh-ops-ultra
      disabled: false
    - id: preset-ops-ultra-ptc          # ← 新增：注册一个 agent preset
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: ops-ultra-ptc
        name: 'OPS Ultra (PTC)'
        order: 7
        plugins: [...]                  # 23 行，照抄官方 PTC 组合，含 tool-executor-ptc
```

为什么不用 `presets/` 目录？因为 `plugin_manager list_bundles` 的 rows 显示官方四个 preset 全部是 `include:preset-*` 这样的 loader row，说明 preset 是从 patch 层生成 row 后加载的；目录不是工作入口。写进 `cordis.patch.yml` 是已经验证过的那条通道。

边界说清楚：

- preset 只是**工具白名单 + 执行器选择**，能力本体仍是全局那一份 `ultra_*`；
- preset 里**不要**再插 `dsh-ops-ultra`，否则同一个工具会注册两次；
- 只有新建会话能选模式，已在跑的会话不会被切过去（DSH 的 preset 在会话创建时确定）。

## 与外部生态的关系

这个包不试图吞掉所有 MCP server —— 那会引入几十个常驻子进程和无休止的工具重名。它只做「零进程、必装、与官方原语互补」的那部分；其余能力按需外挂。

各类别的精选结论（完整 138 项矩阵见 [docs/ecosystem.md](docs/ecosystem.md)）：

| 类别 | 值得外挂的项目 | 说明 |
|---|---|---|
| 代码语义 | oraios/serena (31,991★) | LSP 引用图与跨文件重命名，DSH 只有文本 grep |
| 结构化搜索 | ast-grep/ast-grep (16,910★) | 本包已直接调用它的 CLI，不必再装 MCP 封装 |
| 版本控制 | cyanheads/git-mcp-server | worktree、rebase、cherry-pick 这类易错操作 |
| 浏览器 | ChromeDevTools/chrome-devtools-mcp (60,975★) | 需要真实浏览器交互时；静态抓取用 `web_fetch` 就够 |
| 桌面 GUI | CursorTouch/Windows-MCP | 本机桌面自动化，DSH 侧已有同类桥 |
| 数据库 | bytebase/dbhub | 多引擎；本包只覆盖 SQLite |
| 沙箱 | e2b-dev/E2B (15,144★) | 需要可丢弃执行域时 |
| 调试 | duty1g/x64dbg-mcp-server | 动态调试；与静态逆向互补 |
| 文档 | microsoft/markitdown (199,936★) | 格式覆盖最广；本包只覆盖常见四类 |
| 图像 | openclaw/Peekaboo | 主动截屏与视觉理解 |
| 安全 | snyk/agent-scan | 扫 agent 配置、MCP server 与 skill |

## 设计原则

- **零常驻**：所有能力都是一次性子进程调用，用完即退，DSH 启动时间不受影响；
- **失败降级**：缺 ast-grep 就退回 ripgrep、缺 tesseract 就给安装命令，绝不抛异常打断对话；
- **诚实边界**：锁拦不住不查锁的人、OCR 依赖外部引擎、审计只记录本插件自己的操作 —— 这些限制写在文档里，不藏在实现里；
- **与官方原语分工**：单文件读写与日常 grep 用 DSH 官方 `read`/`edit`/`glob`/`grep` 更快；批量、分段、分页、dry-run 预览、大输出落盘才用 `ultra_*`。`dsh-ops` 已卸载，本包既不需要它，也不再引用不存在的 `ops_*` 工具名。

## 开发

```bash
npm test        # 140 项断言：执行器、能力探测、AST、正则、结构化数据、git、网络、进程、数据库、归档、锁、审计、文档、测试运行器，含针对已修缺陷的回归
node test/ops-parity.mjs  # 98 项 OPS 语义对齐断言：写/读/改/查/比/跑逐条对行为，不是「能跑就算过」
npm run check   # 语法检查
npm run smoke      # 后端冒烟：能力探测、AST 搜索、git、端口、哈希、锁
npm run smoke:all  # 37 个工具逐个调用 execute，打印 PASS / EXPECTED-MISS / SKIP 表（不依赖宿主，也不依赖外网）
```

## 许可

MIT
