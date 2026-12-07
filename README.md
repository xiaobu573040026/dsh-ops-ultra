# dsh-ops-ultra

给 DeepSeekRuntime 补手脚：**结构化代码操作、跨文件正则、结构化数据、进程与端口、数据库、归档、文档、OCR、剪贴板、通知、证书**，外加一层**跨工具写入治理**（写者锁 + 审计 + 自检）。

零常驻进程 —— 不拉起 MCP 子进程、不占端口、不重复 OPS 已有的文件与终端原语。

## 为什么还需要它

DSH 自带的 `ops_*` 已经把读写文件、grep、bash、diff、表格处理做得很扎实。实测下来还剩四类缺口：

1. **结构化**：只有文本匹配，找不出「同一个表达式出现在条件两侧」这类 AST 形态，也没法按语法树批量改写；
2. **数据**：没有数据库查询、归档打包解压、哈希校验；
3. **文档**：Office 与 PDF 的正文、图片里的文字，都还得人工搬运；
4. **治理**：多个写入方（OPS、VS Code 桥、外部脚本）改同一个文件时没有任何协调机制 —— 这是真实发生过的数据丢失路径，不是理论风险。

`dsh-ops-ultra` 只补这四类。凡是 OPS 已经做得更好的（批量文件、长任务构建、大输出、全局搜索），它不重复造。

## 24 个工具

| 工具 | 能力 | 依赖 |
|---|---|---|
| `ultra_search` | AST 结构化搜索：`$A && $A`、`$A.bar($$$ARGS)` | ast-grep（缺失时降级为 ripgrep 文本搜索并标注） |
| `ultra_rewrite` | AST 结构化重写，默认 dry-run，`confirm:true` 才落盘 | ast-grep |
| `ultra_graph` | 模块依赖图：JS/TS/Python 的 import 关系、循环依赖、孤儿文件、枢纽文件、外部包统计 | Node 内置 |
| `ultra_regex` | 跨文件正则搜索与替换，预览带首处前后对照，写盘走临时文件 + rename | Node 内置 |
| `ultra_encoding` | 编码与行尾：BOM/utf8/utf16le/binary 探测，crlf/lf/mixed 统计，单文件转换带备份 | Node 内置 |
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

## 安装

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

## 与外部生态的关系

这个包不试图吞掉所有 MCP server —— 那会引入几十个常驻子进程和无休止的工具重名。它只做「零进程、必装、和 OPS 不重叠」的那部分；其余能力按需外挂。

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
- **不重复 OPS**：批量文件、长任务、大输出、全局搜索继续用 `ops_*`，本包不插手。

## 开发

```bash
npm test        # 119 项断言：执行器、能力探测、AST、正则、结构化数据、git、网络、进程、数据库、归档、锁、审计、文档、测试运行器，含针对已修缺陷的回归
npm run check   # 语法检查
npm run smoke      # 后端冒烟：能力探测、AST 搜索、git、端口、哈希、锁
npm run smoke:all  # 24 个工具逐个调用 execute，打印 PASS / EXPECTED-MISS / SKIP 表（不依赖宿主，也不依赖外网）
```

## 许可

MIT
