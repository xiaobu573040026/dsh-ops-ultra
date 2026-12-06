# AI 编码智能体「手脚能力」开源生态矩阵

> 数据来源：GitHub Search API，查询 q=<keyword> in:name,description，认证请求，每关键词按 stars 降序取前 20 条，抓取时间 2026-12-06。
> 硬过滤：archived=false；pushed_at >= 2025-06-01；stars >= 50（第 11、16 类合格项不足 5 个，放宽到 20 星并在该类标注）。跨类别重复只保留一次，其余标「复用」。
> 规模：60 个关键词、去重后 922 个仓库进入候选；入选 138 个，覆盖 18 类。星数、推送时间、许可全部取自 API 返回；API 未返回的写「未取到」。
> 重叠度基准：DSH 内置 ops_*（read_files/write_file/edit_file/diff/stat/grep/glob/copy/move/remove/read_docx/read_pdf/read_table/batch）+ ops_bash/ops_pwsh + web_search/web_fetch + mnemon_*（记忆）+ schedule_*（调度）+ 已挂载的 windows MCP 与 vscode MCP。

## 1. 文件系统/编辑

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [modelcontextprotocol/servers](https://github.com/modelcontextprotocol/servers) | 92,566 | 2026-12-05 | NOASSERTION | 官方参考实现集（filesystem/git/memory/fetch 等），协议事实标准 | 高 — READ/WRITE/EDIT/LS/GREP 与 ops_* 逐项对应，只在协议兼容性上有额外价值；同时覆盖 C4/C5/C12/C15（复用） |
| [openai/mcpfs](https://github.com/openai/mcpfs) | 1,620 | 2026-12-01 | Apache-2.0 | OpenAI 发布的 MCP 文件系统工具集 | 高 — 同为 read/write/edit/list 一类原语，DSH 已内置 |
| [mark3labs/mcp-filesystem-server](https://github.com/mark3labs/mcp-filesystem-server) | 699 | 2025-11-24 | MIT | Go 版 filesystem MCP，单二进制易部署 | 高 — 能力面与 ops_read_files/ops_edit_file 重合 |
| [rust-mcp-stack/rust-mcp-filesystem](https://github.com/rust-mcp-stack/rust-mcp-filesystem) | 190 | 2026-12-05 | MIT | Rust 异步文件系统 MCP，主打吞吐 | 高 — 仍是文件 CRUD 与搜索 |
| [answerlink/MCP-Workspace-Server](https://github.com/answerlink/MCP-Workspace-Server) | 133 | 2026-01-06 | NOASSERTION | 把文件系统、终端、搜索打包成完整开发环境的单一 server | 高 — 打包的正是 ops_bash+ops_* 已覆盖的组合 |
| [efforthye/fast-filesystem-mcp](https://github.com/efforthye/fast-filesystem-mcp) | 67 | 2026-05-23 | Apache-2.0 | 高性能、带安全边界的文件访问 server | 高 — 无新能力，只是实现更轻 |
| [cyanheads/filesystem-mcp-server](https://github.com/cyanheads/filesystem-mcp-server) | 54 | 2025-07-22 | Apache-2.0 | 跨平台文件能力，含高级 search/replace | 高 — search/replace 与 ops_grep/ops_edit_file 重叠 |

**本类最佳选择：** modelcontextprotocol/servers —— 只有它同时给出 filesystem、git、memory、fetch 的官方语义与错误码约定，用作协议对照表比装一个 server 更有价值；实际落地优先用 openai/mcpfs 或 mark3labs（单二进制、维护活跃）。

## 2. 代码语义/LSP

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [oraios/serena](https://github.com/oraios/serena) | 31,991 | 2026-12-04 | NOASSERTION | LSP 驱动的语义检索与符号级编辑，事实上的 IDE 大脑 | 中 — DSH 只靠文本 grep，LSP 能力依赖 VS Code MCP 且无跨文件 rename 与引用图 |
| [tirth8205/code-review-graph](https://github.com/tirth8205/code-review-graph) | 33,051 | 2026-11-16 | MIT | 持久化代码图，为 agent 提供跨文件结构上下文 | 低 — DSH 无代码图索引，只有 grep 与单文件读取 |
| [fallow-rs/fallow](https://github.com/fallow-rs/fallow) | 5,463 | 2026-12-06 | MIT | TS/JS 复杂度热点、重复代码、架构边界分析 | 无 — 属于代码健康分析，ops_* 没有对应物 |
| [zzet/gortex](https://github.com/zzet/gortex) | 2,835 | 2026-12-05 | Apache-2.0 | 257 语言代码智能引擎（tree-sitter 加图） | 低 — 只与 grep 的定位功能轻度重合 |
| [justrach/codedb](https://github.com/justrach/codedb) | 1,412 | 2026-11-30 | BSD-3-Clause | Zig 实现：符号树、outline、符号搜索 MCP | 低 — outline 可替代部分 grep，语义层无对应 |
| [bartolli/codanna](https://github.com/bartolli/codanna) | 765 | 2026-11-22 | Apache-2.0 | 本地代码智能 MCP：符号与语义检索 | 低 — 无内置语义索引 |
| [CodeBendKit/codeseek](https://github.com/CodeBendKit/codeseek) | 764 | 2026-11-16 | MIT | 调用图加混合语义搜索的 Rust CLI/MCP | 低 — 调用图是 ops_* 完全缺失的维度 |
| [Cranot/roam-code](https://github.com/Cranot/roam-code) | 517 | 2026-12-05 | Apache-2.0 | SQLite 代码图加 28 语言、288 条命令 | 低 — 同上，无等价能力 |
| [agent-sh/agnix](https://github.com/agent-sh/agnix) | 513 | 2026-12-06 | Apache-2.0 | 给 AI 编码助手用的 linter/LSP：校验 CLAUDE.md、AGENTS.md、SKILL.md、hooks | 中 — 与本工作区 AGENTS.md 体系直接相关，但校验的是配置而非代码 |

**本类最佳选择：** oraios/serena —— 唯一把 LSP 的引用、重命名、语义检索做成 agent 可调用接口的成熟项目（31991 星，持续推送），正好补 DSH 只有文本 grep 的缺口；code-review-graph 适合只要跨文件上下文的轻量场景。

## 3. 结构化搜索

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [ast-grep/ast-grep](https://github.com/ast-grep/ast-grep) | 16,910 | 2026-12-04 | MIT | 结构化搜索、lint、重写的事实标准（Rust） | 低 — DSH 只有文本 grep，没有 AST 模式匹配与结构化重写 |
| [ast-grep/ast-grep-mcp](https://github.com/ast-grep/ast-grep-mcp) | 504 | 2026-12-03 | MIT | 官方 ast-grep 的 MCP 封装 | 低 — 把 ast-grep 暴露给 agent，能力同上 |
| [comby-tools/comby](https://github.com/comby-tools/comby) | 2,697 | 2026-11-06 | Apache-2.0 | 跨语言结构化搜索替换（轻量 parser） | 低 — 同上 |
| [codemod/codemod](https://github.com/codemod/codemod) | 1,137 | 2026-12-05 | Apache-2.0 | codemod 批量改造框架，一等公民支持 ast-grep | 无 — 批量改写的编排层，DSH 无 |
| [probelabs/probe](https://github.com/probelabs/probe) | 747 | 2026-11-11 | Apache-2.0 | ripgrep 速度加 tree-sitter 解析的语义搜索 | 低 — 语义召回部分无对应 |
| [marcoaapfortes/Mantic.sh](https://github.com/marcoaapfortes/Mantic.sh) | 552 | 2026-07-13 | MIT | 面向 agent 的结构化代码搜索引擎 | 无 — 无等价 |
| [Muvon/octocode](https://github.com/Muvon/octocode) | 532 | 2026-12-05 | Apache-2.0 | 结构化代码智能加知识图，内置 MCP | 低 — 图与语义层缺失 |
| [VeraTools/vera](https://github.com/VeraTools/vera) | 160 | 2026-11-18 | MIT | BM25 加向量加交叉编码器重排的本地搜索 | 无 — DSH 无向量检索 |

**本类最佳选择：** ast-grep/ast-grep —— 结构化搜索的事实标准（16910 星），ast-grep-mcp 是官方薄封装，接入成本最低；Mantic.sh 与 probe 只在给 agent 的检索接口上更专用。

## 4. 终端/执行

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [wonderwhy-er/DesktopCommanderMCP](https://github.com/wonderwhy-er/DesktopCommanderMCP) | 10,535 | 2026-12-04 | MIT | 终端控制加文件搜索加 diff 编辑，Claude 生态最常用的手 | 高 — 与 ops_bash 加 ops_* 组合几乎一比一 |
| [universal-tool-calling-protocol/code-mode](https://github.com/universal-tool-calling-protocol/code-mode) | 1,757 | 2026-08-25 | MPL-2.0 | 用写代码调 MCP 工具替代逐条 tool call（PTC） | 中 — 思想与 run_code 一致，DSH 已用代码模式，但未覆盖外部 MCP |
| [nickgnd/tmux-mcp](https://github.com/nickgnd/tmux-mcp) | 306 | 2026-02-14 | MIT | 通过 tmux 持久会话执行并保留终端状态 | 中 — ops_bash 是短生命周期 shell，没有持久会话与回看 |
| [kerlenton/mcpsnoop](https://github.com/kerlenton/mcpsnoop) | 370 | 2026-12-01 | MIT | MCP 流量透明代理，实时观察每次调用 | 无 — DSH 没有 MCP 调用观测器 |
| [tumf/mcp-shell-server](https://github.com/tumf/mcp-shell-server) | 201 | 2026-11-18 | MIT | 白名单 shell 执行，带 argv 管道、超时、结构化输出 | 高 — 与 ops_bash 同层，只是策略更细 |
| [MladenSU/cli-mcp-server](https://github.com/MladenSU/cli-mcp-server) | 177 | 2025-07-04 | MIT | CLI 执行加可配置安全策略 | 高 — 同上 |
| [yotsuda/PowerShell.MCP](https://github.com/yotsuda/PowerShell.MCP) | 121 | 2026-12-03 | MIT | Windows 原生 PowerShell MCP | 高 — 与 ops_pwsh/ops_bash 重叠 |
| [muthuishere/mcp-server-bash-sdk](https://github.com/muthuishere/mcp-server-bash-sdk) | 517 | 2026-09-09 | MIT | 纯 bash 实现的 MCP server SDK 与示例 | 低 — 工程上零依赖，有参考价值但无运行能力增益 |

**本类最佳选择：** wonderwhy-er/DesktopCommanderMCP —— 终端、文件、diff 一体且生态验证最充分（10535 星），但和 ops_bash 加 ops_* 重叠最高；真正有增量的是 kerlenton/mcpsnoop（MCP 调用观测）与 nickgnd/tmux-mcp（持久会话）。

## 5. 版本控制

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [github/github-mcp-server](https://github.com/github/github-mcp-server) | 35,000 | 2026-12-04 | MIT | GitHub 官方 MCP：issue、PR、code search、仓库操作 | 低 — DSH 没有内置 GitHub 集成，只能靠 bash 调 gh |
| [idosal/git-mcp](https://github.com/idosal/git-mcp) | 8,542 | 2026-05-08 | Apache-2.0 | 任意 GitHub 仓库的远程文档化 MCP（gitmcp.io） | 低 — 无内置 |
| [zereight/gitlab-mcp](https://github.com/zereight/gitlab-mcp) | 2,137 | 2026-12-05 | MIT | GitLab 288 工具（MR、issue、pipeline、wiki） | 无 — 无内置 |
| [cyanheads/git-mcp-server](https://github.com/cyanheads/git-mcp-server) | 246 | 2026-09-26 | Apache-2.0 | 本地 git 全操作：branch、merge、rebase、cherry-pick、worktree | 低 — DSH 只能靠 bash 拼 git 命令 |
| [adhikasp/mcp-git-ingest](https://github.com/adhikasp/mcp-git-ingest) | 315 | 2026-11-10 | MIT | 读取仓库结构与关键文件，喂给模型 | 低 — ops_glob 与 read 可部分替代 |
| [Dicklesworthstone/mcp_agent_mail_rust](https://github.com/Dicklesworthstone/mcp_agent_mail_rust) | 300 | 2026-12-05 | NOASSERTION | 多 agent 消息、收件箱、文件锁加 Git 持久化 | 无 — DSH 的 team_task 是任务板，没有消息与锁语义 |
| [Dave-London/Pare](https://github.com/Dave-London/Pare) | 143 | 2026-12-01 | MIT | git、测试 runner、npm、docker 的 token 高效结构化 MCP | 低 — 结构化封装能省 token，能力仍靠 bash |

**本类最佳选择：** cyanheads/git-mcp-server —— 唯一覆盖 worktree、rebase、cherry-pick 的本地 git MCP，正好是 bash 拼命令最容易出错的区域；远端平台集成选 github/github-mcp-server（官方）。

## 6. 浏览器

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 60,975 | 2026-12-03 | Apache-2.0 | 官方 Chrome DevTools 协议 MCP，浏览器手脚的上限 | 无 — DSH 只有 web_fetch 静态抓取，无浏览器交互 |
| [microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp) | 40,569 | 2026-12-01 | Apache-2.0 | 官方 Playwright MCP，无障碍树驱动，最稳 | 无 — 同上 |
| [hangwin/mcp-chrome](https://github.com/hangwin/mcp-chrome) | 12,573 | 2026-01-06 | MIT | Chrome 扩展形态，接管用户已登录的浏览器 | 无 — 无浏览器控制 |
| [BrowserMCP/mcp](https://github.com/BrowserMCP/mcp) | 7,454 | 2026-11-12 | Apache-2.0 | 控制本机真实浏览器，保留登录态 | 无 — DSH 只有 web_fetch 静态抓取，无浏览器交互 |
| [AgentDeskAI/browser-tools-mcp](https://github.com/AgentDeskAI/browser-tools-mcp) | 7,348 | 2026-10-28 | MIT | 读浏览器日志与网络面板，调试向 | 无 — DSH 只有 web_fetch 静态抓取，无浏览器交互 |
| [executeautomation/mcp-playwright](https://github.com/executeautomation/mcp-playwright) | 5,686 | 2025-12-13 | MIT | 老牌 Playwright MCP，浏览器加 API 自动化 | 无 — DSH 只有 web_fetch 静态抓取，无浏览器交互 |
| [vibheksoni/stealth-browser-mcp](https://github.com/vibheksoni/stealth-browser-mcp) | 3,411 | 2026-11-30 | MIT | 反检测浏览器自动化（CDP） | 无 — DSH 只有 web_fetch 静态抓取，无浏览器交互 |
| [remorses/playwriter](https://github.com/remorses/playwriter) | 4,157 | 2026-12-04 | MIT | 在状态化沙箱里跑 Playwright 片段 | 无 — DSH 只有 web_fetch 静态抓取，无浏览器交互 |

**本类最佳选择：** ChromeDevTools/chrome-devtools-mcp —— 60975 星的官方实现，CDP 能力最全且与 Chrome 版本同步；要用用户已登录的浏览器选 hangwin/mcp-chrome，要稳定性选 microsoft/playwright-mcp。

## 7. 桌面 GUI

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [trycua/cua](https://github.com/trycua/cua) | 34,340 | 2026-12-05 | MIT | computer-use 2.0：跨 OS 驱动、沙箱、基准 | 中 — DSH 已挂 windows MCP 桥，但无跨 OS 沙箱与可评测基准 |
| [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop) | 28,225 | 2026-12-05 | Apache-2.0 | Vercel 的 computer use CLI | 中 — 与已挂载的 windows 桥功能重合度高，但只覆盖本机 |
| [tonhowtf/omniget](https://github.com/tonhowtf/omniget) | 14,855 | 2026-12-03 | GPL-3.0 | 让 agent 使用本机已登录的电脑与浏览器 | 中 — 本机控制与 windows MCP 重叠 |
| [CursorTouch/Windows-MCP](https://github.com/CursorTouch/Windows-MCP) | 12,521 | 2026-12-05 | MIT | Windows 原生 computer use：UIA 树加真实鼠标键盘 | 高 — 本会话已挂载同源桥，能力完全重叠 |
| [simular-ai/Agent-S](https://github.com/simular-ai/Agent-S) | 13,118 | 2026-12-05 | Apache-2.0 | SOTA 开源 computer-use agent（策略层） | 低 — 是 agent 策略而非手脚，不与 ops_* 竞争 |
| [firerpa/lamda](https://github.com/firerpa/lamda) | 8,797 | 2026-11-22 | MIT | Android 全栈设备控制：WebRTC、OCR、UI 自动化 | 无 — DSH 无移动设备控制 |
| [callstack/agent-device](https://github.com/callstack/agent-device) | 5,638 | 2026-12-05 | MIT | 移动设备层：CLI 加 MCP 控制 iOS/Android | 无 — DSH 已挂 windows 桥，缺跨设备与跨 OS |
| [helloHub1212/dsh-windows-mcp](https://github.com/helloHub1212/dsh-windows-mcp) | 3,369 | 2026-12-05 | MIT | DSH 专用 Windows MCP 桥插件（本机已内置的同一实现） | 高 — 就是内置桥的插件包装，零增益 |

**本类最佳选择：** trycua/cua —— 唯一同时提供跨 OS 驱动、沙箱与可复现基准的 computer-use 栈（34340 星）；纯 Windows 本机控制已有 CursorTouch/Windows-MCP（本会话已挂载），不必重复引入。

## 8. 数据库

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [googleapis/mcp-toolbox](https://github.com/googleapis/mcp-toolbox) | 17,078 | 2026-12-05 | Apache-2.0 | Google 官方数据库 MCP：多引擎加 IAM | 无 — DSH 无数据库连接 |
| [prest/prest](https://github.com/prest/prest) | 4,640 | 2026-12-05 | MIT | 给现有 PG/MySQL 一键生成 REST 加 MCP | 无 — DSH 无数据库驱动与连接管理 |
| [bytebase/dbhub](https://github.com/bytebase/dbhub) | 4,072 | 2026-12-02 | MIT | token 友好的多库 MCP（PG、MySQL、SQLServer、Oracle、SQLite、ClickHouse） | 无 — DSH 无数据库驱动与连接管理 |
| [crystaldba/postgres-mcp](https://github.com/crystaldba/postgres-mcp) | 3,521 | 2026-11-30 | MIT | Postgres 读写加索引与 EXPLAIN 性能分析 | 无 — DSH 无数据库驱动与连接管理 |
| [benborla/mcp-server-mysql](https://github.com/benborla/mcp-server-mysql) | 2,234 | 2026-07-27 | MIT | MySQL 只读 MCP | 无 — DSH 无数据库驱动与连接管理 |
| [designcomputer/mysql_mcp_server](https://github.com/designcomputer/mysql_mcp_server) | 1,423 | 2026-10-28 | MIT | MySQL 安全交互 MCP | 无 — DSH 无数据库驱动与连接管理 |
| [mongodb-js/mongodb-mcp-server](https://github.com/mongodb-js/mongodb-mcp-server) | 1,169 | 2026-12-04 | Apache-2.0 | MongoDB 官方 MCP（含 Atlas） | 无 — DSH 无数据库驱动与连接管理 |
| [timescale/pg-aiguide](https://github.com/timescale/pg-aiguide) | 1,891 | 2026-12-04 | Apache-2.0 | Postgres 技能与文档 MCP，提升 SQL 生成质量 | 无 — DSH 无数据库驱动与连接管理 |

**本类最佳选择：** bytebase/dbhub —— 单 server 覆盖 PG、MySQL、SQLServer、Oracle、SQLite、ClickHouse，token 设计克制；要 Postgres 性能分析选 crystaldba/postgres-mcp，要官方支持选 googleapis/mcp-toolbox。

## 9. 容器/沙箱

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [e2b-dev/E2B](https://github.com/e2b-dev/E2B) | 15,144 | 2026-12-04 | Apache-2.0 | 企业级安全执行环境，VM 级隔离 | 中 — DSH 有 workspace-write 沙箱策略，但没有独立 VM 或容器隔离层 |
| [agent-infra/sandbox](https://github.com/agent-infra/sandbox) | 6,424 | 2026-09-14 | Apache-2.0 | 一体化沙箱：浏览器、shell、文件、MCP、VSCode | 中 — 打包了 ops_* 与浏览器，但提供隔离执行域 |
| [e2b-dev/open-computer-use](https://github.com/e2b-dev/open-computer-use) | 2,425 | 2026-10-23 | Apache-2.0 | 开源 LLM 加 E2B 桌面沙箱的 computer use | 低 — 策略与沙箱示范，不与 ops_* 直接重叠 |
| [AmoyLab/Unla](https://github.com/AmoyLab/Unla) | 2,273 | 2026-10-20 | MIT | 把现有 MCP 与 API 秒变 MCP Gateway | 低 — 网关能力 DSH 无 |
| [BitMiracle-AI/Dormice](https://github.com/BitMiracle-AI/Dormice) | 1,978 | 2026-11-12 | Apache-2.0 | E2B 兼容的自托管持久沙箱（沙箱里的 SQLite） | 中 — 隔离执行是 DSH 缺失的 |
| [docker/mcp-gateway](https://github.com/docker/mcp-gateway) | 1,663 | 2026-11-19 | MIT | Docker 官方 MCP Gateway 与 CLI 插件 | 低 — DSH 只有文件沙箱策略，无隔离执行域 |
| [BlackSnufkin/LitterBox](https://github.com/BlackSnufkin/LitterBox) | 1,597 | 2026-05-05 | GPL-3.0 | 红队 payload 检测沙箱加 MCP | 无 — DSH 只有文件沙箱策略，无隔离执行域 |
| [shanselman/sandbox-mcp](https://github.com/shanselman/sandbox-mcp) | 503 | 2026-11-15 | MIT | 一次性 Windows 测试机自动化 | 无 — DSH 只有文件沙箱策略，无隔离执行域 |

**本类最佳选择：** e2b-dev/E2B —— 15144 星、企业级 VM 隔离、SDK 成熟，是给 agent 一个可丢弃执行域的默认答案；自托管场景选 Dormice（E2B 兼容）。

## 10. 调试

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [software-mansion/argent](https://github.com/software-mansion/argent) | 3,298 | 2026-12-05 | Apache-2.0 | 控制与调试 iOS 模拟器、Android 模拟器、macOS 应用 | 无 — DSH 无移动与模拟器调试 |
| [duty1g/x64dbg-mcp-server](https://github.com/duty1g/x64dbg-mcp-server) | 2,956 | 2026-11-25 | MIT | x64dbg 原生 MCP 插件，逆向调试全暴露 | 中 — DSH 有 ig5 静态逆向，但没有 x64dbg 动态调试车道 |
| [microsoft/DebugMCP](https://github.com/microsoft/DebugMCP) | 593 | 2026-11-13 | MIT | 给 VS Code agent 一个真调试器：断点、单步、变量检查 | 中 — VS Code MCP 只有诊断与符号，无运行时断点 |
| [go-delve/mcp-dap-server](https://github.com/go-delve/mcp-dap-server) | 110 | 2026-11-03 | MIT | 通用 DAP 与 MCP 桥，可接任意调试器 | 低 — DSH 无 DAP 客户端 |
| [mozilla/firefox-mcp](https://github.com/mozilla/firefox-mcp) | 648 | 2026-12-04 | NOASSERTION | Firefox 浏览与页面调试 MCP | 无 — DSH 无运行时调试客户端 |
| [ScriptedAlchemy/devtools-debugger-mcp](https://github.com/ScriptedAlchemy/devtools-debugger-mcp) | 351 | 2025-10-02 | MIT | 完整 CDP 调试：断点、调用栈、eval | 无 — DSH 无运行时调试客户端 |
| [ShinoLeah/eDBG](https://github.com/ShinoLeah/eDBG) | 864 | 2026-03-27 | MIT | eBPF 轻量 Android 调试器加 MCP | 低 — 无 Android 调试 |
| [jasonjmcghee/claude-debugs-for-you](https://github.com/jasonjmcghee/claude-debugs-for-you) | 518 | 2025-12-20 | MIT | VS Code 扩展加 MCP，让 LLM 交互调试任意语言 | 低 — 无运行时调试 |

**本类最佳选择：** duty1g/x64dbg-mcp-server —— 把逆向调试（断点、内存、寄存器）完整暴露给 agent，与本机 IG5 静态逆向正好互补；通用语言调试选 microsoft/DebugMCP，跨调试器选 go-delve/mcp-dap-server。

## 11. 包管理

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [pathintegral-institute/mcpm.sh](https://github.com/pathintegral-institute/mcpm.sh) | 1,029 | 2026-11-25 | MIT | MCP server 的包管理器与 registry（跨客户端配置） | 低 — 管的是 MCP 安装而非项目依赖；DSH 走内置工具表 |
| [Dave-London/Pare](https://github.com/Dave-London/Pare) | 143 | 2026-12-01 | MIT | （复用 C5）npm、docker、test runner 的结构化工具 | 低 — 封装能省 token，但执行仍落到 bash |
| [salemalem/npmscan-mcp-plugin](https://github.com/salemalem/npmscan-mcp-plugin) | 151 | 2026-12-02 | MIT | npm 供应链扫描 MCP 插件 | 无 — DSH 无依赖管理工具 |
| [BARMPlus/locklens](https://github.com/BARMPlus/locklens) | 72 | 2026-05-22 | MIT | 审计 npm、yarn、pnpm lockfile（MCP 加 CLI） | 无 — DSH 无依赖管理工具 |
| [juliensimon/cache-commander](https://github.com/juliensimon/cache-commander) | 75 | 2026-11-29 | MIT | 开发者缓存目录审计与清理，附 CVE 查询 | 无 — DSH 无依赖管理工具 |

> 本类放宽到 20 星：50 星以上且活跃的相关项目不足 5 个。
**本类最佳选择：** pathintegral-institute/mcpm.sh —— 本类唯一真正的包管理器（MCP server 的 registry 与配置分发），1029 星；项目依赖层面的 npm 与 pip 自动化仍是空白，只能用 bash 自行封装。

## 12. 网络/HTTP

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [oomol-lab/open-connector](https://github.com/oomol-lab/open-connector) | 6,345 | 2026-12-05 | NOASSERTION | 1700 多个 SaaS 的鉴权网关（SDK、CLI、MCP、HTTP） | 无 — DSH 无第三方 SaaS 鉴权层 |
| [supercorp-ai/supergateway](https://github.com/supercorp-ai/supergateway) | 3,006 | 2026-12-05 | MIT | stdio MCP 转 HTTP/SSE 的网关 | 无 — DSH 只支持内置与 stdio MCP |
| [sparfenyuk/mcp-proxy](https://github.com/sparfenyuk/mcp-proxy) | 2,853 | 2026-12-01 | MIT | Streamable HTTP 与 stdio 双向桥 | 无 — DSH 有 web_fetch，缺网关与鉴权代理 |
| [jae-jae/fetcher-mcp](https://github.com/jae-jae/fetcher-mcp) | 1,088 | 2026-12-01 | MIT | Playwright 无头抓取网页正文 | 中 — web_fetch 覆盖静态页，JS 渲染页明显弱于它 |
| [dondai1234/master-fetch](https://github.com/dondai1234/master-fetch) | 910 | 2026-07-24 | MIT | Cloudflare 绕过加 Trafilatura 抽取加智能路由 | 中 — web_fetch 无绕过与正文抽取策略 |
| [zcaceres/fetch-mcp](https://github.com/zcaceres/fetch-mcp) | 835 | 2026-12-01 | MIT | 灵活 HTTP 抓取 MCP（JSON 与 HTML 处理） | 中 — 与 web_fetch 同层 |
| [f/mcptools](https://github.com/f/mcptools) | 1,634 | 2025-12-18 | MIT | 命令行与 MCP server 交互（stdio 与 HTTP） | 无 — 无观测与调试入口 |
| [sweetcornna/free-search-mcp](https://github.com/sweetcornna/free-search-mcp) | 197 | 2026-11-27 | MIT | 免 key 多引擎搜索、抓取、文档读取 | 中 — 与 web_search 重叠，但来源池更杂、可自定义 |

**本类最佳选择：** oomol-lab/open-connector —— 6345 星，1700 多个 SaaS 的鉴权与连接层，是让 agent 能调用外部服务最省事的入口；纯抓取场景选 dondai1234/master-fetch（Cloudflare 绕过加正文抽取）。

## 13. 文档/Office

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [microsoft/markitdown](https://github.com/microsoft/markitdown) | 199,936 | 2026-12-03 | MIT | 20 万星：任意文档、Office、PDF 转 Markdown | 高 — ops_read_docx、read_pdf、read_table 已覆盖主流格式 |
| [XinaTian/MROffice](https://github.com/XinaTian/MROffice) | 5,067 | 2026-12-03 | AGPL-3.0 | 最接近 MS Office 的开源编辑器（含 MCP 接口） | 高 — office skill 已能读写 docx、xlsx、pptx |
| [Softeria/ms-365-mcp-server](https://github.com/Softeria/ms-365-mcp-server) | 1,191 | 2026-12-05 | MIT | 微软 365 与 Office 服务 MCP | 无 — DSH 无云端 M365 数据 |
| [SylphxAI/anymd](https://github.com/SylphxAI/anymd) | 1,087 | 2026-11-30 | MIT | 任意文件转干净 Markdown（含 OCR 与网页） | 高 — 与 ops_read_* 同类，多出 OCR 路径（复用 C14） |
| [opendatalab/MinerU-Document-Explorer](https://github.com/opendatalab/MinerU-Document-Explorer) | 653 | 2026-04-26 | MIT | 文档索引、wiki、深检索的 agent 原生知识引擎 | 中 — 读文件已覆盖，索引与检索层缺失 |
| [onebirdrocks/ebook-mcp](https://github.com/onebirdrocks/ebook-mcp) | 398 | 2026-01-10 | Apache-2.0 | EPUB 与 PDF 等电子书读取 MCP | 中 — EPUB 是 ops_read_* 的空白格式 |
| [ELDment/wps-mcp](https://github.com/ELDment/wps-mcp) | 199 | 2026-12-04 | AGPL-3.0 | 让 AI 接管 WPS：文档、表格、演示 | 高 — 与 office skill 能力重合 |
| [chrisryugj/kordoc](https://github.com/chrisryugj/kordoc) | 3,240 | 2026-12-05 | MIT | HWP 与 HWPX 韩文公文读写与格式转换 | 无 — 特定格式，DSH 无 |

**本类最佳选择：** microsoft/markitdown —— 199936 星、微软维护，格式覆盖面（Office、PDF、图片、音频）远超任何单点 MCP；要可编辑 Office 选 XinaTian/MROffice，要 M365 云端数据选 Softeria/ms-365-mcp-server。

## 14. 图像/OCR

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [openclaw/Peekaboo](https://github.com/openclaw/Peekaboo) | 5,575 | 2026-12-05 | MIT | macOS 截图、窗口、UI 捕获 CLI 与 MCP | 中 — read_image 只能读已有文件，不能主动截屏抓窗口 |
| [CrossPaste/crosspaste-desktop](https://github.com/CrossPaste/crosspaste-desktop) | 2,763 | 2026-12-05 | AGPL-3.0 | 跨设备剪贴板同步加 OCR 与 CLI/MCP | 无 — 无剪贴板与跨设备 |
| [amiaoapp/PicLite](https://github.com/amiaoapp/PicLite) | 1,230 | 2026-12-02 | GPL-3.0 | 本地优先图片与 GIF 压缩加 MCP | 无 — 无图片处理 |
| [witchan/ios-mcp](https://github.com/witchan/ios-mcp) | 716 | 2026-09-27 | MIT | iPhone 屏幕理解与操作：UI 树、截图、OCR | 无 — 无 iOS 控制 |
| [SylphxAI/anymd](https://github.com/SylphxAI/anymd) | 1,087 | 2026-11-30 | MIT | （复用 C13）图片 OCR 转 Markdown | 中 — 补 OCR 通道，其余与 ops_read 重叠 |
| [yuan278501381/Tools3000](https://github.com/yuan278501381/Tools3000) | 573 | 2026-12-05 | GPL-3.0 | Windows 28 工具套件：NTFS 与内容搜索、OCR、截图 | 低 — 搜索与 ops_grep 重叠，OCR 是增量 |
| [neosun100/DeepSeek-OCR-WebUI](https://github.com/neosun100/DeepSeek-OCR-WebUI) | 452 | 2026-11-07 | MIT | 自托管 DeepSeek-OCR WebUI 与 API（vLLM 或 CPU） | 无 — DSH 用 modlens 视觉桥，无本地 OCR 引擎 |

**本类最佳选择：** openclaw/Peekaboo —— 5575 星，主动截屏与窗口捕获加可选视觉理解，补的是 agent 自己去看而非读别人给的文件；OCR 引擎选 neosun100/DeepSeek-OCR-WebUI。

## 15. 记忆/知识

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [DeusData/codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) | 49,656 | 2026-12-05 | MIT | 把代码、文档、基础设施连成持久图供 agent 查询 | 高 — mnemon_* 已是记忆层；缺的是代码图索引 |
| [Gentleman-Programming/engram](https://github.com/Gentleman-Programming/engram) | 8,417 | 2026-11-24 | MIT | SQLite 加 FTS5 的 agent 无关持久记忆（MCP 加 HTTP） | 高 — mnemon_recall/remember 覆盖同类语义 |
| [doobidoo/mcp-memory-service](https://github.com/doobidoo/mcp-memory-service) | 2,188 | 2026-12-05 | Apache-2.0 | 面向 LangGraph 与 CrewAI 等管线的持久记忆加知识图 | 高 — 同上 |
| [iwe-org/iwe](https://github.com/iwe-org/iwe) | 1,864 | 2026-12-01 | Apache-2.0 | Markdown 知识图：编辑器的 LSP 加 agent 的 MCP 记忆 | 中 — 与本工作区 ANCHORS 与 MEMORY 的 Markdown 记忆思路同构 |
| [0xK3vin/MegaMemory](https://github.com/0xK3vin/MegaMemory) | 932 | 2026-05-03 | MIT | 项目知识图（进程内 embedding，无外部服务） | 高 — mnemon 已提供项目级记忆 |
| [shaneholloman/mcp-knowledge-graph](https://github.com/shaneholloman/mcp-knowledge-graph) | 886 | 2026-05-29 | MIT | 本地知识图记忆（Anthropic 原实现的本地化分支） | 高 — mnemon 覆盖 |
| [okf-memory/okf-agent-memory](https://github.com/okf-memory/okf-agent-memory) | 884 | 2026-11-29 | MIT | Git 原生记忆，实现 Google OKF v0.3，亚 300 微秒 BM25 | 中 — Git 版本化记忆是增量，其余重叠 |
| [GreatScottyMac/context-portal](https://github.com/GreatScottyMac/context-portal) | 767 | 2026-01-27 | Apache-2.0 | 项目级知识图记忆库（ConPort） | 高 — 与 mnemon 项目记忆重叠 |
| [qdrant/mcp-server-qdrant](https://github.com/qdrant/mcp-server-qdrant) | 1,583 | 2026-12-04 | Apache-2.0 | 官方 Qdrant 向量库 MCP | 无 — DSH 无向量库 |

**本类最佳选择：** DeusData/codebase-memory-mcp —— 49656 星，且是唯一把代码图而非聊天记忆作为主体的项目，与 mnemon 的记忆层互补而非重复；纯记忆后端选 Gentleman-Programming/engram（SQLite 单文件、可审计）。

## 16. 任务/调度

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [cjo4m06/mcp-shrimp-task-manager](https://github.com/cjo4m06/mcp-shrimp-task-manager) | 2,154 | 2025-08-21 | MIT | 面向 agent 的任务管理：CoT、反思、任务依赖 | 中 — todo_write 与 team_task 有轻量等价，缺反思与依赖求解 |
| [humanlayer/agentcontrolplane](https://github.com/humanlayer/agentcontrolplane) | 537 | 2025-07-02 | NOASSERTION | 分布式 agent 调度控制面 | 无 — DSH 无调度控制面 |
| [Lexus2016/claude-code-studio](https://github.com/Lexus2016/claude-code-studio) | 146 | 2026-12-01 | 无声明 | Claude Code 的 Web 工作台，含看板与任务调度 | 低 — 是 UI 与编排，非工具能力 |
| [friday-platform/friday-studio](https://github.com/friday-platform/friday-studio) | 102 | 2026-09-05 | NOASSERTION | Agent Harness 平台：workspace、MCP、skill、cron、webhook | 中 — schedule_* 已覆盖 cron 部分 |
| [mlennie/hermes-mcp](https://github.com/mlennie/hermes-mcp) | 71 | 2026-09-29 | Apache-2.0 | 让任意 LLM 委派任务给本地 Hermes agent（含 cron） | 低 — 委派层，DSH 有 subagent |
| [eunomia-bpf/schedcp](https://github.com/eunomia-bpf/schedcp) | 125 | 2026-02-12 | MIT | Linux 调度器管理与自动优化 MCP | 无 — 无操作系统调度能力 |

> 本类放宽到 20 星：50 星以上且活跃的相关项目不足 5 个。
**本类最佳选择：** cjo4m06/mcp-shrimp-task-manager —— 2154 星，唯一把任务依赖、反思、验收做成 agent 接口的项目；但整类偏薄，cron 调度已被内置 schedule_* 覆盖，不必引入。

## 17. 云/CI

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [awslabs/mcp](https://github.com/awslabs/mcp) | 9,994 | 2026-12-05 | Apache-2.0 | AWS 官方 MCP server 集合 | 无 — DSH 无云凭证与 API 集成 |
| [skyhook-io/radar](https://github.com/skyhook-io/radar) | 4,359 | 2026-12-06 | Apache-2.0 | K8s UI 加内置 MCP，直接看故障原因 | 无 — DSH 无云凭证与 API 集成 |
| [aws/agent-toolkit-for-aws](https://github.com/aws/agent-toolkit-for-aws) | 3,772 | 2026-12-05 | Apache-2.0 | AWS 官方 MCP server、skill、plugin 工具包 | 无 — DSH 无云凭证与 API 集成 |
| [containers/kubernetes-mcp-server](https://github.com/containers/kubernetes-mcp-server) | 2,303 | 2026-12-04 | Apache-2.0 | K8s 与 OpenShift 官方 MCP | 无 — DSH 无云凭证与 API 集成 |
| [Flux159/mcp-server-kubernetes](https://github.com/Flux159/mcp-server-kubernetes) | 1,615 | 2026-12-03 | MIT | kubectl 语义的 K8s MCP | 无 — DSH 无云凭证与 API 集成 |
| [rohitg00/kubectl-mcp-server](https://github.com/rohitg00/kubectl-mcp-server) | 973 | 2026-10-22 | MIT | CNCF landscape 收录的 K8s MCP | 无 — DSH 无云凭证与 API 集成 |
| [microsoft/mcp-gateway](https://github.com/microsoft/mcp-gateway) | 932 | 2026-12-01 | MIT | MCP 反向代理与会话管理 | 无 — DSH 无云凭证与 API 集成 |
| [devopness/devopness](https://github.com/devopness/devopness) | 585 | 2026-12-05 | Apache-2.0 | 多云部署与 CI/CD 的 MCP | 无 — DSH 无云凭证与 API 集成 |

**本类最佳选择：** awslabs/mcp —— 9994 星的官方集合，覆盖最广且随 AWS API 更新；K8s 侧选 containers/kubernetes-mcp-server（官方）或 skyhook-io/radar（排障视角）。

## 18. 安全/审计

| 项目 | 星 | 最近推送 | 许可 | 一句话定位 | 与 DSH 内置 ops_* 的重叠度 |
|---|---|---|---|---|---|
| [snyk/agent-scan](https://github.com/snyk/agent-scan) | 3,314 | 2026-12-04 | Apache-2.0 | 扫 agent、MCP server、skill 的安全扫描器 | 低 — DSH 无供应链与 agent 配置扫描 |
| [cisco-ai-defense/mcp-scanner](https://github.com/cisco-ai-defense/mcp-scanner) | 1,136 | 2026-12-05 | Apache-2.0 | 扫 MCP server 的威胁与安全发现 | 低 — DSH 无扫描器与出网管控 |
| [secfoo-com/secfoo](https://github.com/secfoo-com/secfoo) | 1,087 | 2026-12-05 | MIT | 由编码 agent 编排的 SAST、secret、SCA、威胁建模 | 无 — DSH 无扫描器与出网管控 |
| [pipelab-org/pipelock](https://github.com/pipelab-org/pipelock) | 1,039 | 2026-12-05 | Apache-2.0 | agent 防火墙：扫 HTTP、MCP、A2A 出网流量 | 无 — 无出网管控 |
| [getagentseal/agentseal](https://github.com/getagentseal/agentseal) | 390 | 2026-06-11 | NOASSERTION | 扫本机危险 skill 与 MCP 配置、监控供应链 | 低 — DSH 无扫描器与出网管控 |
| [step-security/dev-machine-guard](https://github.com/step-security/dev-machine-guard) | 199 | 2026-12-04 | Apache-2.0 | 扫开发机上的 agent、MCP、IDE 扩展、可疑包 | 低 — DSH 无扫描器与出网管控 |
| [aira-security/mcp-armor](https://github.com/aira-security/mcp-armor) | 124 | 2026-03-27 | Apache-2.0 | MCP 操作静态与动态扫描监控 | 无 — DSH 无扫描器与出网管控 |
| [avivgerz-hue/vibe-shield](https://github.com/avivgerz-hue/vibe-shield) | 86 | 2026-11-17 | MIT | 92 条 SAST 加 secret 检测加 prompt 注入守卫 | 无 — DSH 无扫描器与出网管控 |

**本类最佳选择：** snyk/agent-scan —— 3314 星，唯一同时扫 agent 配置、MCP server 与 skill 的项目，且由安全厂商维护；secret 检测底层用 gitleaks/gitleaks（31579 星）即可，不需要再包一层 MCP。

## 不可用清单（已归档 / 已明示弃用 / 长期停更，但仍常被推荐）

判定证据一律取自 API 字段：archived=true 为直接归档；仓库描述自述 deprecated 视为弃用；pushed_at 早于 2025-06-01 视为长期停更（18 个月以上无推送）。

| 项目 | 星 | 最近推送 | 证据 | 说明 |
|---|---|---|---|---|
| [browserbase/mcp-server-browserbase](https://github.com/browserbase/mcp-server-browserbase) | 3,395 | 2026-07-20 | archived=true（API 字段） | 3395 星的浏览器自动化 MCP 入门首选，已归档；改用 microsoft/playwright-mcp 或 chrome-devtools-mcp |
| [metatool-ai/metamcp](https://github.com/metatool-ai/metamcp) | 2,759 | 2026-11-12 | archived=true（API 字段） | 2759 星的 MCP 聚合与网关，被大量教程推荐，已归档；改用 microsoft/mcp-gateway 或 Unla |
| [GongRzhe/Office-Word-MCP-Server](https://github.com/GongRzhe/Office-Word-MCP-Server) | 2,113 | 2025-12-31 | archived=true（API 字段） | 2113 星 Word MCP，长期被推荐，已归档；改用 office skill 或 MROffice |
| [GongRzhe/Office-PowerPoint-MCP-Server](https://github.com/GongRzhe/Office-PowerPoint-MCP-Server) | 1,864 | 2025-12-31 | archived=true（API 字段） | 1864 星 PPT MCP，同上 |
| [zhu1090093659/deepseek-pp](https://github.com/zhu1090093659/deepseek-pp) | 1,829 | 2026-08-13 | archived=true（API 字段） | 1829 星 DeepSeek 浏览器扩展工作台，已归档 |
| [sourcegraph/doctree](https://github.com/sourcegraph/doctree) | 875 | 2024-08-13 | archived=true（API 字段） | 875 星 tree-sitter 文档生成，2024-08 后完全停摆 |
| [rusiaaman/wcgw](https://github.com/rusiaaman/wcgw) | 678 | 2026-09-12 | archived=true（API 字段） | 678 星 shell MCP，多个 awesome 列表仍在推荐，已归档 |
| [semgrep/mcp](https://github.com/semgrep/mcp) | 686 | 2025-10-28 | archived=true（API 字段） | 686 星 Semgrep 官方 MCP 封装，已归档；直接用 semgrep CLI |
| [BrianHicks/tree-grepper](https://github.com/BrianHicks/tree-grepper) | 325 | 2025-08-22 | archived=true（API 字段） | 325 星 tree-sitter grep，结构化搜索文章常引用，已归档 |
| [cloudflare/playwright-mcp](https://github.com/cloudflare/playwright-mcp) | 261 | 2026-04-23 | archived=true（API 字段） | 261 星 Cloudflare 分支，已归档，上游 microsoft/playwright-mcp 仍活跃 |
| [pydantic/mcp-run-python](https://github.com/pydantic/mcp-run-python) | 193 | 2026-01-30 | archived=true（API 字段） | 193 星 Python 沙箱 MCP，已归档 |
| [alexei-led/k8s-mcp-server](https://github.com/alexei-led/k8s-mcp-server) | 211 | 2026-02-27 | archived=true（API 字段） | 211 星 K8s MCP，已归档；改用 containers/kubernetes-mcp-server |
| [coderabbitai/ast-grep-essentials](https://github.com/coderabbitai/ast-grep-essentials) | 149 | 2026-06-03 | archived=true（API 字段） | 149 星 ast-grep 规则集，已归档（规则可直接抄用，但不再维护） |
| [swiftlens/swiftlens](https://github.com/swiftlens/swiftlens) | 127 | 2025-07-17 | archived=true（API 字段） | 127 星 Swift 语义分析 MCP，已归档 |
| [GongRzhe/terminal-controller-mcp](https://github.com/GongRzhe/terminal-controller-mcp) | 95 | 2025-06-14 | archived=true（API 字段） | 95 星终端控制 MCP，已归档 |
| [steipete/conduit-mcp](https://github.com/steipete/conduit-mcp) | 75 | 2026-06-09 | archived=true（API 字段） | 75 星文件系统与网页 MCP，已归档 |
| [Dicklesworthstone/mcp_agent_mail](https://github.com/Dicklesworthstone/mcp_agent_mail) | 2,246 | 2026-12-03 | 描述自述 Deprecated：superseded by mcp_agent_mail_rust | 2246 星，虽仍有推送但作者明示已被 Rust 重写替代，不要接入 Python 版 |
| [modelcontextprotocol/servers-archived](https://github.com/modelcontextprotocol/servers-archived) | 304 | 2025-05-28 | archived=true 且描述为 no longer maintained | 304 星；官方参考服务器的归档仓，教程里大量链接指向它的 filesystem 与 git server，实际已不再维护 |
| [Aider-AI/grep-ast](https://github.com/Aider-AI/grep-ast) | 366 | 2025-05-08 | pushed_at=2025-05-08 | 366 星，给 grep 结果补 AST 上下文的经典方案，已 19 个月无推送；ast-grep 是活跃替代 |
| [Automata-Labs-team/code-sandbox-mcp](https://github.com/Automata-Labs-team/code-sandbox-mcp) | 328 | 2025-03-23 | pushed_at=2025-03-23 | 328 星 Docker 代码沙箱 MCP，长期停更；改用 e2b-dev/E2B |
| [RafalWilinski/aws-mcp](https://github.com/RafalWilinski/aws-mcp) | 296 | 2025-05-25 | pushed_at=2025-05-25 | 296 星 AWS MCP 早期实现，已被 awslabs/mcp 取代 |
| [jonrad/lsp-mcp](https://github.com/jonrad/lsp-mcp) | 194 | 2025-03-31 | pushed_at=2025-03-31 | 194 星 LSP MCP 先驱，长期停更；改用 oraios/serena |
| [MeterLong/MCP-Doc](https://github.com/MeterLong/MCP-Doc) | 193 | 2025-03-15 | pushed_at=2025-03-15 | 193 星 Word 文档 MCP，长期停更 |
| [egoist/fetch-mcp](https://github.com/egoist/fetch-mcp) | 157 | 2025-04-04 | pushed_at=2025-04-04 | 157 星 URL 抓取 MCP，长期停更；改用 zcaceres/fetch-mcp |
| [web-agent-master/google-search](https://github.com/web-agent-master/google-search) | 629 | 2025-04-06 | pushed_at=2025-04-06 | 629 星 Playwright 搜索绕过，长期停更且易失效 |
