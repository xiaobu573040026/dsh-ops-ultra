# 更新日志

## 0.5.10 — 2026-12-12

本版是「外部生态拆解 → 补短板」的第一轮：扫了 443+ 个社区 DSH 插件与 `dsh-toolkit` 十件套（723 用例），挑出三项成本低、价值高的加固落地，其余写进 [`docs/ecosystem-scan.md`](docs/ecosystem-scan.md) 的可吸收清单。

### 新增 `ultra_codec`
- base64 / base64url / url / hex 编解码 + uuid 生成；不读写文件、不联网、零依赖。
- 严格校验：base64 字符集与 4 倍数（Node 解码器会静默丢非法字符，这里先预检）、hex 偶数长度、url 捕获 URIError。
- 空串是合法输入（空 base64 解码成空串），只有 undefined/null 才算缺失 —— 这条在首轮测试里被自己的用例抓出来并修正。

### 加固 `ultra_regex`：灾难回溯形态预检
- 它在主进程用 `new RegExp` + `exec`（`lib/tools/regex.js:147,185`），JS 没有正则执行超时；`(a+)+$` 这类嵌套量词会卡死 DSH 事件循环。
- 新增 `backtrackRisk()`：编译前识别 `nested-quantifier`（括号内含量词、括号外再接量词）与 `overlapping-alternation`（`(a|aa)+`），结果回 `risk` 字段。
- 只提示不阻断（阻断会误杀合法模式）；完整 worker 硬超时隔离留作后续。

### 加固 `ultra_write`：写前快照
- 新增 `backup: true`：写盘前把原文件复制到 `<root>/.ops-ultra/backups/<name>.<ISO>.bak`，返回 `backupPath`。
- 与 `expectedRevision` 互补：冲突检测管并发覆盖，快照管「我自己改坏了想回滚」。新建文件不产生快照。

### 修复
- `test/hardening.test.mjs` 曾被 content 模式整体覆盖，误删了 0.2.7 的 7 条加固回归；已从 git 恢复，新用例改为追加（现共 13 条）。
- README / docs/ops-parity 里写死的「36 个工具」更新为 37。

### 验证
- `npm test` **154 / 154**、`node test/ops-parity.mjs` 98 / 98、`npm run check` 通过。
- 工具数 36 → 37（新增 ultra_codec）。

## 0.5.9 — 2026-12-10

0.5.8 修好了极简模式的 broken。这一版补上「为什么持久 shell 修不回来」的诊断通道与结论，并明确给出替代。

### 诊断通道（ultra_doctor 新增字段）
- presets：每个 preset 的全部字段名与值摘要（对象只给键名）。
- compositions[].rows：只保留 fiberState 不等于 2 的行（moduleName / enabled / fiberState），126 行噪音不再淹掉卡住的那一行。
- brokenRows：compositionInventory() 里带 broken 的 composition 的全量行。
- liveCompositions：inspectCompositions(ctx) 的实时结果（与启动快照对比，区分「真的断」与「启动时序残留」）。
- inventory.documents：每个 preset 的 YAML 全文（minimal 这类短文档）或前 160 字节（长文档）。

### 调查结论：极简的原生持久 shell 在本机不可恢复
- cordis_inspect_query（host / Config / listConfigs {name:"@deepseek-ai/dsh-terminal"}）在三种不同的 patch 状态下都只返回一条 include:optional-terminal-registry，status 恒为 inactive。
- 若把 minimal 覆盖删掉恢复原生，pty 行根本不进 Config 列表，而 optional-terminal-panel 继续 pending (waiting for service: terminals) —— 说明 isolate 组内的 PTY 提供者对宿主不可见、也从未激活。
- 往 profile patch 注入 cordis:group（registry + terminal-bash + terminal-pwsh + tool-terminal），两次重载后三行仍全部 inactive；去掉 !!js disabled 再试一次，结论不变。
- 三条路径全部失败，且方向不同（删 isolate、改 persistent 行 config、注入组）。按工作规则第十五/二十原则，这属于「试过多种样本都失败」的宿主管线缺陷，不是本插件能修的 patch 问题，故写成已知边界，不再继续猜。

### 替代（不依赖 PTY）
ultra_sh 的 background: true 配合 action: "list" / "logs" / "wait" / "kill" 提供跨调用的持久进程：后台启动、分次取增量输出、按需等待或终止，覆盖「长时间跑、分次读输出、随时终止」的用途，且不依赖 @deepseek-ai/dsh-terminal。

### 说明
- 覆盖 preset-minimal 的注释里保留了回滚命令与原因（work/tmp/cordis.patch.yml.bak*），避免以后误判成插件 bug。
- 0.5.9 的 patch 内容与 0.5.8 相同（只加诊断与文档），不改变工具面。

## 0.5.8 — 2026-12-10

0.5.7 把 minimal 的 `broken` 归因到 `isolate: { terminals: true }`。这一版用两次实验推翻它，并给出真正生效的修法。

### 推翻 0.5.7 的归因
- 实验一：按 0.5.7 的方向，覆盖 `preset-minimal` 去掉 `persistent-shell` 组上的 `isolate`（保留组内 `pty`）。重载后 `broken` 仍是 `persistent-pwsh (@deepseek-ai/dsh-tool-pwsh-persistent): waiting for terminals`，`brokenRows` 里 `dsh-terminal` 仍是 `enabled:false / fiberState:null`。→ **isolate 不是原因**。
- 实验二：`cordis_inspect_query`（host / Config / `listConfigs {name:"@deepseek-ai/dsh-terminal"}`）只返回一个 entry：`include:optional-terminal-registry`（`patchId: optional-terminal-registry`），**status: `inactive`**。→ PTY 提供者在 Loader 层从未激活，与 preset 的组结构无关；同一时刻 `optional-terminal-panel` 也一直 `pending (waiting for service: terminals)`，两处症状同源。

### 修法（已验证）
覆盖 `preset-minimal`，把 `persistent-shell` 组（`pty` + `dsh-terminal-bash` 两个方言行 + `dsh-tool-bash-persistent` + `dsh-tool-pwsh-persistent`）整体换成不需要 PTY 的 `@deepseek-ai/dsh-tool-pwsh`：

```yaml
- id: preset-minimal
  name: "@deepseek-ai/dsh-agent-preset"
  config:
    id: minimal
    order: 3
    plugins:
      - id: persona
        name: "@deepseek-ai/dsh-persona"
        config: { prefix: You are a helpful software engineer assistant., complete: true, includeRuntimeContext: false }
      - id: tool-fs
        name: "@deepseek-ai/dsh-tool-fs"
        config: { read: false, readImage: true, write: false, edit: false }
      - id: compaction
        name: cordis:group
        group: true
        isolate: { compaction: true }
        config:
          - { id: compaction-basic, name: "@deepseek-ai/dsh-compaction-basic", disabled: true }
          - { id: command-compact, name: "@deepseek-ai/dsh-command-compact", disabled: true }
      - id: tool-pwsh
        name: "@deepseek-ai/dsh-tool-pwsh"
        config: { timeoutMs: 300000 }
```

- 重载后 `ultra_doctor`：`presets` 里 minimal **不再带 `broken` 字段**；`compositions` 里 minimal 的 `broken` 消失、`rows` 变为 5 行且全部 active（`rows: []`）；**`brokenRows` 为 `null`**；`inventory.documents` 里 minimal 缩到 667 字节（覆盖版）。
- 代价：minimal 失去持久 shell（`dsh-tool-pwsh-persistent` 的会话复用与后台作业上下文），换来它**可用**。若将来 `optional-terminal-registry` 能激活，把 `tool-pwsh` 换回 `persistent-shell` 组即可恢复。

## 0.5.7 — 2026-12-10

0.5.6 修好了「四张卡」；这一版把 minimal 的「加载失败」定位到具体一行，并修正了 0.5.5 的一个错误结论。

### 修正上一版的结论（可证伪）
- 0.5.5 把 minimal 的 `broken` 归因于「DSH 自带的 `@deepseek-ai/dsh-experimental-terminal-bundle` 用 `isolate: { terminals: true }` 把服务关在组内」。**这个结论不成立**：0.5.5 的回滚已把该 bundle 从 profile 移除（`cordis.patch.yml` 里已无 `terminal-bundle`），`minimal` 今天仍报同一条 `broken`；而 `readDocument('minimal')` 拿到的**原生定义**里，`isolate: { terminals: true }` 就在 minimal 自己的 `persistent-shell` 组上（全文 2734 字节），与外部 bundle 无关。
- 结论更正为：这是**内置 minimal 定义自身的缺陷**——组内 `isolate` 后必须由组内 `pty` 提供 `terminals`，而 `pty` 没有被实例化。

### 实测证据（`ultra_doctor` 新增 `brokenRows`）
`brokenRows` 把 broken composition 的 9 行全部摊开：

| row | enabled | fiberState |
|---|---|---|
| dsh-persona | true | 2 (active) |
| dsh-tool-fs | true | 2 (active) |
| dsh-compaction-basic | false | null |
| dsh-command-compact | false | null |
| **dsh-terminal (pty)** | **false** | **null** |
| dsh-terminal-bash | false | null |
| dsh-tool-bash-persistent | false | null |
| dsh-terminal-bash (pwsh 方言) | false | null |
| **dsh-tool-pwsh-persistent** | **true** | **0 (pending)** |

组内唯一的 terminals 提供者 `pty`（`@deepseek-ai/dsh-terminal`，纯 JS `TerminalSessionService`，peer 依赖只有 dsh-agent/brand/error/cordis，**没有 node-pty 原生依赖**）`enabled=false / fiberState=null`，即它的 fiber 从未创建；组内 `persistent-pwsh` 因此停在 `fiberState=0` 等 terminals。

### 改进
- `ultra_doctor` 新增 `brokenRows`：只把带 `broken` 的那个 composition 的 rows 全量输出（其余 composition 的 rows 只保留 `fiberState !== null && fiberState !== 2` 的行，避免 126 行噪音淹没故障行）。
- `inventory.documents` 的 `content` 统一截断到 120 字符（此前 minimal 给 6000 字符，单次输出过大会把后面的字段挤掉）。
- `AgentPresetCompositionRow` 字段确认：`{entryId, moduleName, enabled: boolean|'conditional', condition?, fiberState?}`，`fiberState` 2=active、0=pending、null=未实例化。

### 边界
- 本插件仍**不向任何 preset row 注入 terminals 依赖、不修改内置 minimal 定义**。
- 修 minimal 只能改内置定义（去掉 `persistent-shell` 组的 `isolate`，或把 `pty` 移到组外让它注册到父层），属上游改动，不在本包范围。

### 验证
- `npm test` 140/140、`node test/ops-parity.mjs` 98/98（均为本次改动后的实测）。

---

## 0.5.6 — 2026-12-10

0.5.5 找到「UI 只画两个」的组装断点；这一版把它修好了，并复盘出真正的根因链。

### 修复
- **内置「PTC」「极简」两张卡回到选择器**：根因不是注册层、不是 preset 定义，而是 profile 的 `cordis.patch.yml` 里 `- id: ui-settings` 被写成 `config: enabled: false`。`dsh-client-ui-agent-preset` 的 `DeveloperToolsPreference` 读 `ui-settings.enabled`（schema 默认 true，但 `getSnapshot()` 写的是 `value?.enabled ?? false`），服务被禁用时恒 false；`AgentPresetSection` 的过滤行 `developerTools || !requiresCodingTools(row)` 于是把 `ptc`、`minimal` 两张卡滤掉（源码注释原文 "off hides the built-in PTC and Minimal cards"）。改为 `enabled: true` 后四张内置卡全部出现。
- **`selectedDefault` 归位**：同一 patch 的 `agent-preset-registry` 在 0.5.5 的调试中被写成 `selectedDefault: ops-ultra-ptc`（会覆盖 registry 的 `default: standard`）。改回 `standard`，`compositions` 里 `standard.isDefault` 恢复 `true`、`ops-ultra-ptc` 恢复 `false`。

### 已知问题（上游，非本插件）
- 内置「极简」卡显示加载失败：`persistent-pwsh (@deepseek-ai/dsh-tool-pwsh-persistent): waiting for terminals`。同一时刻 `optional-terminal-panel` 也在 `pending (waiting for service: terminals)`，是组装 minimal（9 行）时全局 `terminals` 尚未就绪的时序问题；本插件不向任何 preset row 注入 `terminals` 依赖，也不改变内置定义。

### 说明
- `ultra_doctor` 增加 `inventory` 字段（尝试 `compositionInventory()` 的 presets/rows 明细）；实测该服务对 host 暴露的视图里 `presets` 为空数组，字段保留但暂无数据。

---

## 0.5.5 — 2026-12-09

接着 0.5.4 继续追「内置预设只剩两个」。上一版只能说清「注册层有 5 个」，说不清「为什么 UI 只画两个」—— 这次找到了组装层的断点。

### 改进
- **`ultra_doctor` 增加 `compositions` 字段**：调 `agentPresets.compositionInventory()`，返回每个 preset 的 `{id, isDefault, broken?, rows[]}`。`list()` 只给摘要，看不出缺哪个插件；这个才给出组装出来的 loader 行清单与断点原因。两个方法都没有 `@Remote` 装饰，只能由 host 侧插件调用。
- **`presets` 字段改为带 `keys` / `fields`**：把 roster 对象上的全部键打出来（对象只给键名、数组给长度，保持无损 JSON）。只取 `id/name/order` 等于没测，真正的过滤依据藏在别的字段里。

### 结论（本次实测）

| preset | isDefault | rows | broken |
|---|---|---:|---|
| standard | true | 29 | — |
| ptc | false | 30 | — |
| minimal | false | 9 | `persistent-pwsh (@deepseek-ai/dsh-tool-pwsh-persistent): waiting for terminals` |
| cordis | false | 29 | — |
| ops-ultra-ptc | false | 29 | — |

四个 preset 组装完整，只有 `minimal` 断在 `terminals` 服务上。根因在 DSH 自带的 `@deepseek-ai/dsh-experimental-terminal-bundle`：它的 patch 用 `isolate: { terminals: true }` 把终端服务关在 `optional-persistent-terminals` 组内，组外的 `persistent-pwsh` 永远等不到，于是 `minimal` 被标 `broken`、被 UI 过滤。这与本包无关（本包不依赖 terminals）。

### 修复
- 本地把该 bundle 的 `isolate: { terminals: true }` 两行删除（备份 `work/tmp/terminal-bundle-cordis.patch.yml.bak`），使 `terminals` 在全局可见。需重启 DSH 生效；重启后再看 `ultra_doctor` 的 `compositions` 里 `minimal` 是否还带 `broken`。

### 测试
- `npm test` **140/140**（32.2s）。

## 0.5.4 — 2026-12-09

用户反馈「DSH 内置预设只剩两个」。查下来 preset 没丢，但本包缺一个能把这件事说清的观测点。

### 改进
- **`ultra_doctor` 增加 `presets` 字段**：在插件作用域内直接调 `agentPresets.list()`，返回 server 端真实 roster（`id` / `name` / `order`）。此前只能用 `cordis_inspect_query` 看 loader 行与 config schema，看不到“到底注册成功了几个”——`list()` 是 `@Remote('list')` 方法，inspect 只给签名不能调用，于是「UI 只显示两个」无法自证。现在一次自检就能对照。
- **`safeTool` 把 `serviceCtx` 作为第三个参数传给 execute**：诊断类工具需要 `ctx.get(name)` 取服务（如 `agentPresets`），此前 execute 只拿到 `(args, exec)`，服务取不到就只能靠猜。多传一个参数不影响既有工具签名。

### 结论（本次实测）
- `desktop` profile 下 `agentPresets.list()` 返回 **5 个**：`standard`(1) / `ptc`(2) / `minimal`(3) / `cordis`(4) / `ops-ultra-ptc`(7)。loader 层 5 条 preset entry 也都在。→ **预设没有丢，缺的是 UI 侧渲染**。
- 顺手清掉 profile patch 里的 `selectedDefault: ops-ultra-ptc`（那是本包 v0.5.0 文档里建议的“把它设为默认”写法，会让默认模式偏向本包），恢复成只留 `default: standard`。

### 测试
- `npm test` **140/140**（58.9s）。

## 0.5.3 — 2026-12-09

第三轮继续审 `ultra_audit` 与 `ultra_archive`。这两个能力 OPS 根本没有，也就不会有“抄得对不对”这种外部参照，只能自己拿探针实际跑。结果：行为都对，但**两处状态描述不诚实**。

### 改进（只改如实性，不改行为）
- **`ultra_audit` 的 `query` 补 `skippedLines`**：审计文件被外部截断或写坏时，坏行本来就会被跳过（这点是对的），但以前完全不说 —— 调用方会以为历史完整。现在把丢掉的坏行数如实报出来（探针：追加 `{broken json` 后 `skippedLines: 1`，`count` 不受污染）。
- **`ultra_archive` 的 `create` 区分 `created` 与 `replaced`**：目标归档已存在时 `tar` 本来就会直接覆盖，但 `state` 一直写 `created`，还会带 `bytes`，看起来像新建的文件。现在已存在时返回 `state: "replaced"` + `overwrote: true`。

### 测试
- `test/params.test.mjs` 增 2 条：audit 坏行计数与过滤；archive 二次 create 的 `replaced`/`overwrote`、缺 `confirm` 拒绝。
- `npm test` **140/140**。

## 0.5.2 — 2026-12-09

第三轮审查（针对 OPS 根本没提供的能力）在 `ultra_table` 上查出一个**静默丢数据**的真 bug。

### 修复
- **表头比数据窄时多出的列被静默丢弃**：`width` 取所有行的最大宽度，但列名只来自表头，重建行时按 `names.length` 循环 —— `x,y` 表头配 `1,2,3` 数据时，第三列 `3` 直接消失，且 `raggedRows` 报 0（它比较的是行宽与 `width`，两者都是 3），调用方看不出丢了任何东西。改为按 `width` 补齐合成列名（`col3`），多出的列照常返回。探针：`work/tmp/table-probe.mjs` 用例 B 修复前 `columns` 只有 2 项。

### 测试
- `test/params.test.mjs` 增 2 条：表头比数据窄时补出 `col3` 且值不丢；`offset` 越界（99 而只有 3 行）时 `nextOffset: null` / `truncated: false`（实测本就正确，这次用断言锁死，免得以后改坏）。
- `npm test` **138/138**（40.8s，全量并行）。

## 0.5.1 — 2026-12-09

这一版不加工具，只把「实现了、但从没被真正验证过」的分支补上，并在过程中修掉一个真 bug。

### 修复
- **`ultra_http` 的 `readBody: true` 只读不返**：`httpProbe` 算出 `bodyPreview = (await res.text()).slice(0, 4000)`，却从未放进返回值 —— 开了 `readBody` 也只是白读一遍正文。现在返回 `body` / `bodyBytes` / `bodyTruncated`；`body: null` 表示 HEAD 请求或未开 `readBody`，`bodyTruncated: true` 表示原文超过 4000 字符。

### 测试
- `test/branches.test.mjs`（10 条）：git 的 9 个 action 逐个真跑（`log` / `diff` 含 `--cached` 与 `-- file` / `blame -L` / `branch` / `show` / `remote` / `tag` / `conflict` / `stash`）；`net.probe` 的关闭端口与三个越界端口；`result.prune` 用 `ttlMs: 1` 制造过期；`glob kind:directory` 只回目录且带 `kind` 字段。
- `test/params.test.mjs`（7 条）：hash 四算法对已知向量、非法 algo 拒绝并列出支持项；grep 的 `files_with_matches` / `count` / `summary`；glob 的 `sort:modified` 与 `outputMode:both`；`proc find`；`json convert → csv/yaml`；`httpProbe` 本地回环（GET / HEAD / POST / OPTIONS、`readBody` 开与关、服务端实收 5 次请求）。
- 审计方法：`work/tmp/coverage-audit.mjs` 统计 36 个 `ultra_*` 在测试里的出现次数（36/36 有提及，零覆盖 0）；`work/tmp/action-audit.mjs` 抽出 78 个 enum 值，其中 34 个被 `action:"x"` 真调用 —— 剩下多数是参数值，真 action 缺口就是上面补掉的四类。
- 结果：`npm test` **136/136**（28.1s，全量并行）。

### 说明
- `ultra_db` 的 `allowWrite` 已废弃：只读走 `action: query`，写必须 `action: exec` + `confirm: true`。旧实现允许 `query` 带 `allowWrite` 执行写语句，是漏洞，已修。

## 0.5.0 — 2026-12-09

这一版补的不再是工具，而是**模式**。OPS 除了 16 个 `ops_*` 工具，还交付了一个 Agent 模式 `ops-ptc`（PTC：工具调用写进代码块，一个块里批量跑多个工具）。工具面补齐之后，这是最后一块没有被接住的东西，现在接住了：本包 `cordis.patch.yml` 多了一条 `preset-ops-ultra-ptc` 行，注册出名为 **OPS Ultra (PTC)** 的模式。

### 新增
- **以 loader row 注册 agent preset，不改 DSH 本体**。`plugin_manager list_bundles` 的 rows 显示官方四个 preset 都是 `{rowId: preset-*, moduleName: "@deepseek-ai/dsh-agent-preset", entryId: "include:preset-*"}` 形态 —— preset 不是靠扫描 `presets/` 目录加载的，而是 patch 层 `- insert:` 生成 `include:*` row 后由 loader 认领。于是本包在自己的 `cordis.patch.yml` 里追加同形一行：23 个 plugin 行照抄官方 PTC 组合（persona / agent-instructions / time-context / tool-bash / tool-pwsh / tool-fs / tool-fs-search / tool-jobs / tool-schedule / skill-filesystem / tool-skill / command-goal / tool-goal / planning / compaction / delegation / tool-ask-user / tool-todo / tool-web / **tool-executor-ptc** / present / tool-plugin-manager / tool-plugin-market），身份改为 `id: ops-ultra-ptc`、`name: 'OPS Ultra (PTC)'`、`order: 7`。
- **不重复插本插件**：preset 只声明执行器与工具白名单，`ultra_*` 仍由全局 patch 层的那一份提供。若在 preset 里再插 `dsh-ops-ultra`，会得到第二个实例。
- `work/tmp/append-preset.mjs` 与 `work/tmp/check-yaml.py`：按行拼接（两边 insert 子项缩进同为 4 空格，无需重排）、并把 `!!js` 标签替换后再用 PyYAML 校验结构的脚本（`!!js` 是 loader 私有标签，PyYAML 直接解析会误报）。

### 验证
- 热重载（`plugin_manager set_plugin target=include:ops-ultra false → true`，两次均 `application: applied`）后，`cordis_inspect_query host/Config listConfigs{name:"@deepseek-ai/dsh-agent-preset"}` 返回 5 条：官方 `preset-standard` / `preset-ptc` / `preset-minimal` / `preset-cordis`，加 `include:preset-ops-ultra-ptc`（`status: "schema"`，即定义可解析）。
- 同一次重载后 `ultra_doctor` 仍 `ok: true`，`ultra_*` 全部在位 —— preset row 与主 row 互不干扰。
- YAML 结构自检：`insert_ids ['ops-ultra','preset-ops-ultra-ptc']`、`preset_plugins 23`、`has_ptc_executor True`，文件 140 行 / 7184 字节，无 tab。

### 修复（发布前回归抓到的两个并行失败）
`npm test` 从 119/119 掉到 117/119，且**单文件跑全过** —— 典型「单文件过、全量并行挂」。根因不是 ast-grep 装坏，而是探测链路在并发下被饿死：

- **`resolveCommand` 无缓存 + `where` 超时 5s 太短**：并行 119 个测试文件时 `where` 要排队，5s 一到就返回 null，`sense` 于是退回旧命令名 `sg` —— 而 ast-grep 0.51.3 的 `sg` 会往 stdout 打 `WARNING: sg is deprecated`，其「无匹配」退出码语义也与新名不同，测试据此判失败。修法：`resolveCommand` 加 Promise 缓存（同一命令进程内只 spawn 一次 `where`），超时提到 20s；`resetCommandCache()` 同时清该缓存。
- **`caps.js` 串行探测**：12 条 `hasCommand + --version` 顺序跑，每条都可能吃满超时，`ultra_doctor` 测试 84.5s、`capabilities` 测试 67.9s 并因此误报「node 不存在」。改成 `Promise.all` 并发 + 单条超时 20s。
- 结果：`npm test` **119/119**（108s，此前 135s 带 2 挂），`capabilities` 25.9s 通过，`ultra_doctor` 33.3s 通过；`node test/ops-parity.mjs` **98/98**（新增一条「第二次解析命中缓存、不得重 spawn where」断言）。

### 说明
- UI 的「模式」列表是否立即出现 **OPS Ultra (PTC)** 取决于客户端 roster 刷新；host 侧 Config 目录已确认加载，新建会话时可在模式选择器里选它。
- `presets/` 子目录已删除：两个通道会注册同一个 patch id，只保留已验证的那一个（`cordis.patch.yml`）。
- 本包**没有**块内 scoped SDK 注入（`load_sdk` / `discover_tools`），PTC 模式里仍用工具调用语法 —— 这是与 OPS 模式仅剩的一处能力差（见 docs/ops-parity.md 第五节）。

## 0.4.2 — 2026-12-08

全量测试跑绿之后我又连跑三轮：**同一份代码，单文件跑过、全量并行跑挂**。这类只在并行下出现的失败最容易被误判成「偶发」，实际是真实竞态。

### 修复
- **`resolveCommand`：把命令解析成绝对路径，消灭 Windows 上的 PATH 双探测竞态**。`hasCommand(name)` 与 `needsCmdShell(name)` 原本各自跑一次 `where`：并行测试时 `where` 偶发超时（5 秒预算），于是前者说「有」、后者判成「直跑」，`execFile("ast-grep")` 直接 ENOENT。现在 `resolveCommand` 一次解析出绝对路径（多行命中优先 `.cmd/.bat/.exe/.com`，因为 npm 全局 shim 里无扩展名的 `ast-grep` 是 bash 脚本，Windows 不能直接 spawn），`hasCommand` 复用它，`needsCmdShell` 走「路径含分隔符」分支只看扩展名 —— 不再有第二次 PATH 探测。`ultra_sense` 与 `ultra_rewrite` 的 ast-grep 调用都改用它。
- **`ultra_sense` / `ultra_rewrite` 的 `backend` 回显被路径污染**：`backend: bin` 原本等于 `"ast-grep"`，改成绝对路径后变成 `"C:\\Users\\...\\ast-grep.cmd"`，调用方按 backend 判分支的断言 `["ast-grep","ripgrep"].includes(r.backend)` 失败。新增 `backendName(bin)` 剥离目录与扩展名，对外仍是语义名。

### 测试
- `test/ops-parity.mjs` 新增 1 条：`resolveCommand("ast-grep")` 在 Windows 上必须返回**绝对路径且以 `.cmd/.bat/.exe/.com` 结尾**（无扩展名 shim 不可直跑）。**97 项对齐断言全过**。
- `npm test` **119 项全过**，且是在全量并行下过的（`work/tmp/n5.log`）；单文件 `node --test test/core.test.mjs` 与 `test/second.test.mjs` 也各自全过（`work/tmp/c5.log`、`work/tmp/s2.log`）。
- 排障记录：失败当场是 `work/tmp/n4.log` 的 `✖ sense: 搜索自身源码能命中 tools.register 且标注后端`，而单文件 `work/tmp/s2.log` 为 13/13 通过 —— 两个日志的差异就是「并行 vs 单文件」，据此定位到 PATH 探测竞态，而不是「ast-grep 装坏了」。

## 0.4.1 — 2026-12-08

对照 `dsh-ops` 自己的契约文档（`docs/文件读写契约.md`、`docs/结果预算.md`），找到两处我此前漏掉的语义。这两条不是「补功能凑数」—— 它们是 OPS 文档里明写的契约，而我原来的实现从根上没有。

### 新增
- **`ultra_glob` 的 `kind: "file" | "directory" | "all"`**：`directory` 只列目录、`all` 混合列出；`details` 模式下目录项带 `kind: "directory"`，`bytes` 为 `null`（目录字节数只是元数据，不是递归大小）。为什么必须真走一遍目录而不是从文件索引推：空目录里没有任何文件，索引里根本不存在它。新增 `lib/core/scan.js` 的 `collectDirs`，跳过规则（隐藏目录、`SKIP_DIRS`、符号链接）与 `collectFiles` 完全一致，并且同样吃 glob 的固定前缀裁剪。
- **`ultra_stat` 的大文件流式哈希**：`hash:true` 改为 `sha256FileSync` 分块（默认 1 MiB）同步 feed，内存恒定。原来整读进堆，几百 MB 的文件足以把 Electron 主进程顶到上限 —— 这是 OPS 用 Rust 流式 SHA-256 换来的优势，纯 Node 也能做到。

### 修复
- **`globAction` 的 `skipped` 在 `kind=directory` 下直接崩**：该分支不跑 `collectFiles`，`scan` 为 `null`，仍读 `scan.skipped` → `TypeError: Cannot read properties of null (reading 'skipped')`。改为两侧合并计数（`dirs`/`links`/`unreadable` 三项相加）。

### 测试
- `test/ops-parity.mjs` 新增 5 条：`kind=directory` 能列到空目录（fixture 里真的建了 `sub/empty`）、目录项带 `kind`、非法 `kind` 被拒、`kind=all` 文件与目录都在、3 MiB 文件的哈希与整读结果逐字节相等。**96 项对齐断言全过**，`npm test` **119 项全过**。

## 0.4.0 — 2026-12-08

补齐 `dsh-ops` 卸载后的全部缺口：**12 个新工具，36 个工具总量**，与 `dsh-ops@0.5.7` 的 20 个工具逐条对照（见 [docs/ops-parity.md](docs/ops-parity.md)：18 项用户能力全部有对应实现，余 2 项是它自身 PTC/发现架构的内部工具）。仍然零依赖 —— 不 import `dsh-ops` 任何一行。

### 新增
- **`ultra_write`**：`content` 整体写入（`files` 一次写多个）与 `edits` 精确替换合一，任一处 `find` 未命中或命中不唯一即整体失败（不写半截）；`expectedRevision` 写前校验磁盘内容哈希，不匹配或要求 `absent` 而文件已存在就拒写 —— 这是比写者锁更硬的防覆盖手段，锁拦不住不查锁的写入方，哈希校验能。
- **`ultra_files` / `ultra_stat` / `ultra_diff`**：多文件分段读（含 hex 视图、编码探测、revision）、元数据（lstat 语义 + 可选 sha256）、两文件或两段文本的 diff（unified + 带行号 hunk + `approximate` 标记）。
- **`ultra_pathop` / `ultra_batch`**：多路径 copy/move/remove；批量操作 plan 落盘、resume 才执行，预检覆盖源不存在、目标冲突、保护前缀、重复目标。
- **`ultra_grep` / `ultra_glob` / `ultra_replace`**：五档输出与前后文、glob 数组与 `!` 排除、字面量或正则替换（编码保真，GB18030 默认拒写）。
- **`ultra_table` / `ultra_result` / `ultra_sh`**：CSV/TSV 直读（RFC4180 引号、字段内换行、GBK 自动识别）、大结果引用分页、命令与后台作业（大输出落盘只回头尾）。

### 修复（本轮实测抓到的真问题，不是推测）
- **`ultra_sh` 默认 shell 让宿主崩**：默认写死 `pwsh`，而这台机器没有 PowerShell 7（只有 5.1），`spawn` 直接 ENOENT，且后台分支没有 `error` 监听 —— unhandled `error` 事件会把整个 Node 进程打崩。现在按 PATH × PATHEXT 自己找绝对路径（pwsh→powershell→cmd→bash），并给 `spawn` 挂 error 兜底，找不到就如实报「这台机器上可用的是哪些」。
- **`ultra_files` 的 hex `limit` 被当成字节数**：`limit:1` 只返回 1 个字节（半个码元）。改为与文本视图一致的行语义，1 行 = 16 字节。
- **`ultra_stat` 的哈希字段名只有一个**：断言与调用方读 `hash` 时拿到 `undefined`。现在 `sha256` 与 `hash` 都写。
- **`ultra_diff` 的 unified 上下文行前缀是 `=`**：不是 unified 规范的空格，粘给 `patch` 会直接失败。已改为空格，并同时输出 `oldStart/newStart` 与 `aStart/bStart` 两套字段名。
- **`ultra_glob` 为找一个子目录先把整个工作区走一遍**：`lib/**/*.js` 实测走了 3,822 个目录。新增「按 glob 固定前缀裁剪遍历起点」（排除项不参与裁剪），同一查询降到 3 个目录，`startDir` 现在出现在结果里。

### 测试
- **119 项单元断言全过**，**91 项 OPS 语义对齐断言全过**（`node test/ops-parity.mjs`）。对齐断言不是「调通就算过」，每条钉一个行为：revision 不匹配拒写、命中不唯一整体失败、dryRun 不碰磁盘、预检拦下已存在/同目标/相对 root、前缀裁剪只走子目录、GB18030 默认拒写、UTF-16 不当文本解码、大输出 spill 只回头尾。
- 修正两处测试自身的问题：GBK 夹具被前一条 replace 用例真写脏（改用独立夹具 `gbk2.csv`）；「跳过 GBK 文件」的断言对象错了（实际跳过原因是二进制判定，改为断言 `binary >= 1`）。

## 0.3.1 — 2026-12-07

两条「不会崩、但会让结论出错」的问题。

### 修复
- **`ultra_env` 在 Windows 上不再展开 `$VAR`**：`$VAR` 是 POSIX shell 语义，而 Windows 的 PATH 段里 `$` 是字面字符 —— `C:\$Recycle.Bin`、`C:\Windows\$PatchCache$` 都是真实目录。原来照 shell 展开，未定义的变量变成空串，目录被改写成 `C:\.Bin`，于是「这个目录不存在」这条结论本身就是错的。现在 Windows 只展开 `%NAME%`。
- **`ultra_encoding` 的采样不再整文件读入**：原来 `stat` 得到的尺寸 ≤256KB 时直接 `readFileSync`。`stat` 与实际读取之间文件被别的进程写大（日志、正在构建的产物）时会把整个文件塞进内存 —— 而 >4MB 的文件本来就该走采样。现在固定只读 `min(size, SAMPLE_BYTES)`。

### 测试
- **119 项断言全过**（新增「Windows 的 PATH 段里 $ 是字面量，不做变量展开」—— 这条在修复前会失败，因为 `$Recycle` 被当成未定义变量抹掉）。
## 0.3.0 — 2026-12-07

第 24 个工具：`ultra_test`。测试挂了，但日志几万行看不完 —— 这个工具只回「共几个、过几个、挂几个」，以及每个失败用例在哪个文件哪一行、报错首行是什么。

### 新增
- **`ultra_test`**：跑测试或构建并压缩输出。认得出 node --test（含 TAP 报告）、jest、vitest、pytest、cargo test、go test 六种汇总格式；失败详情优先从「failing tests」段取，能给出文件与行号，同一用例的重复行按标题去重并保留带位置的那条。认不出框架时退回按关键字挑行，并在 `note` 里明说「没认出汇总行」。不传 `command` 时按 `package.json` 的 test 脚本 / `Cargo.toml` / `go.mod` / `pyproject.toml` / `pytest.ini` / `tests` 目录自动选，都猜不出就明确要 command，而不是随便跑一个。

### 修复
- **执行器新增 `omitEnv`**：`options.env` 只能覆盖、不能删除，而「设为空串」在 Node 里不等于「不存在」。在 `node --test` 里调用本插件时，继承的 `NODE_TEST_CONTEXT` 会让内层测试运行器切换成 TAP 报告给父进程、不再写自己的 stdout，汇总行整段消失 —— 这是本次实测抓到的真问题，不是推测。现在按名单 delete。
- **`writeAtomic` 补 fsync**：原来写完临时文件直接 rename，掉电后可能留下空文件或半截内容。现在写后 fsync 再 rename。
- **Python 绝对导入的根查找加缓存**：每条 import 都向上最多 8 层、每层 3 次 existsSync，3000 个 .py 文件约 72 万次同步 stat。改为按目录缓存，`graphAction` 开头清空。

### 测试
- **118 项断言全过**（新增 `test/tools-test.test.mjs` 4 项：全通过的项目、有失败的项目、认不出项目时明确报错、显式命令的退出码透传）。
- `npm run smoke:all`：24 个工具 **21 PASS / 2 预期不可用 / 1 跳过 / 0 失败**。
## 0.2.8 — 2026-12-07

第三轮加固：三个只读审查员各审一个模块（encoding / graph / env），共 **16 条 P1** 全部修掉，逐条配回归测试。核心变化是「报告里不再有说不清的空白」—— 每一处被截断、被跳过、被拒绝的路径都带上原因字段。

### ultra_encoding
- **UTF-32 的换行被按单字节拆**：`0D 00 00 00 0A 00 00 00` 被数成 cr+1、lf+1，整库 UTF-32 文件系统性误报 mixed。改按码元解析（4 字节取一个大端/小端整数，CR 后跟 LF 算一对）。
- **`plan.to.eol` 谎报归一化**：mixed 文件只传 `encoding` 转换时，返回 `to.eol: "crlf"` 但磁盘仍是 mixed。改为用 `inspectBuffer` 的真实结论，mixed 就如实回 mixed；顺带删除因此失去作用的 `dominantEol`。
- **目录数没有上限**：只限文件数时，10 万个空目录的树会把插件单线程卡住。新增 `MAX_DIRS = 5000`，返回 `truncatedBy: "files" | "dirs"` 与 `dirsVisited`，note 分两路说明是文件数到顶还是目录数到顶。
- **符号链接被 rename 替换**：`insideBase` 是词法判断，目标为指向外部的软链时返回 `applied:true` 但真实文件没改、链接本身被换成普通文件。改为 lstat 先判，遇软链直接拒绝并说明原因。
- 顺带：`limit:0` / `show:0` 不再被 `|| 默认值` 静默放大成全库扫描。

### ultra_graph
- **多行 import 整条漏边**：正则里 `[^'"\n]*?` 禁止换行，prettier 折行的 `import {` + 多行名字 + `} from "./x"` 产生 0 入边，被引用的文件误报孤儿、环断开。改为允许跨行但以语句分界符（`;` `=` `(`）收口。
- **大小写不一致产出幽灵键**：`import "./utils"` 而磁盘是 `Utils.js` 时，Windows 上 `existsSync` 命中但键名仍是 `utils`，真实文件被误报孤儿。新增 `realPathOf` 逐段比对目录项取磁盘真实名。
- **悬挂边**：`edges.to` 指向不在 nodes 里的文件时（limit 截断场景）仍参与边计数。改为过滤并上报 `danglingEdges`。
- **环数达上限静默截断**：`maxCycles` 到顶时不作声，读者会把 10 个环当全集。新增 `cycleLimitReached` + `cycleLimit`，note 明示。
- **读失败被报成孤儿**：EACCES 或扫描中被删的文件原来静默 `continue`，却仍在 nodes 里 → 报成孤儿。改为记录 `readFailedCount` / `readFailedSample` 并从孤儿集里剔除。
- **目录数没有上限**：与 encoding 同一套 `MAX_DIRS` + `skippedDirs`（读不了的目录带错误码）。
- 顺带：Python 首行带 BOM 时 `^[ \t]*from` 失配丢边（等长替换成空格保行号）；`require` 与动态 `import(` 补左边界，`myrequire("./x")` 不再凭空多边。

### ultra_env
- **`limit` 把索引一起裁了**：limit 只该影响返回的 `pathDirs`，原来会让第 5 个之后的目录里的命令统统报 missing。改为索引覆盖全部 PATH 段，新增 `pathIndexed` 与 `notIndexedDirs`。
- **同名候选超上限静默丢弃**：每名最多留 8 个候选，撞上限时不作声。改为 `truncated` 布尔 + 顶层 `truncatedNames`。
- **大小写折叠不分平台**：只有 Windows 大小写不敏感，POSIX 上 `Grep` 与 `grep` 是两个程序。改为按平台决定 `indexKey`。
- **PATH 里的相对段被原样拼接**：现在用 `path.resolve(currentBase(), dir)` 解析，返回的 found 全是绝对路径。
- **POSIX 未校验可执行位**：补 `(mode & 0o111) !== 0`，不可执行候选进 `probes[i].skipped`，找不到时 `reason: "not-executable"`。
- **UNC 段会拖到 SMB 超时**：`\\host\share\bin` 在 PATH 里时原来的 stat/readdir 可能阻塞数秒。现在一律不访问，记为 `indexSkipped: [{dir, reason: "unc-network"}]`；实测 3 ms 返回。

### 测试
- **114 项断言全过**（本轮新增 `test/review-fixes.test.mjs` 8 项与 `test/env-fix.test.mjs` 3 项，并补齐此前手工验证的场景）。
- `npm run smoke:all`：23 个工具 **20 PASS / 2 预期不可用 / 1 跳过 / 0 失败**。

### 已知局限
- `ultra_encoding` 的 inspect 与 `ultra_graph` 仍是同步 IO，靠采样 + 文件数/目录数上限把最坏耗时压在秒级，返回值给 `elapsedMs` 让成本可见。
- `ultra_graph` 不识别正则字面量，含 import 字样的正则体会被当代码；JSX 撇号与 Python f-string 同种引号嵌套也可能提前收尾 —— 词法级缺失，取向是宁可少报边也不误报。
- `ultra_env` 仍有若干 P2 未做（Windows 下 `$VAR` 会误展开 `C:\$Recycle.Bin` 这类路径、`names.slice(0, 20)` 静默截断、索引仍全量 readdirSync）。
## 0.2.7 — 2026-12-07

第二次审查后的语义版：不只是「能跑」，而是让结论本身可信 —— 幽灵依赖边、编码误判、遍历偏置逐条修掉。

### 修复
- **依赖图把注释和字符串里的 import 当成真实依赖**（幽灵边）：`// import x from './y'`、块注释、字符串字面量、Python docstring 都会凭空造出一条边，连带把干净的仓库报成有循环、有未解析。新增单遍状态机把注释与字符串内容替换成**等长空格**后再匹配（索引不变，行号仍按原文算），覆盖 JS 的 `//`、`/* */`、单/双引号（含转义）、模板串，以及 Python 的 `#` 与三引号。
- **行号计算是 O(imports × 文件行数)**：每条 import 都从文件头重数一遍。改为开始时一次建行首偏移表 + 二分查找：200 条 import 的 219KB 文件从 197.3 ms 降到 6.4 ms。
- **`from . import a, b` 整段丢弃**：这条语句原来只产生一条指回 `__init__.py` 的边，逗号后的子模块名全丢。现在按名字展开 `.a` / `.b` 边（去括号、剥 `as`、校验标识符），并用 `optional:true` 让包内符号解析失败时不计入 `unresolved`。点数语义（`.` 当前包、`..` 上一级）核对 CPython 行为后确认原本正确，未改。
- **UTF-32 文件被当 UTF-16 解**：`FF FE 00 00` 会先命中 UTF-16LE 的 `FF FE`，解出 U+0000 开头的乱码。BOM 判定改为 UTF-32 优先；`convert` 对 UTF-32 明确拒绝改写（强行按 UTF-16 写会破坏字节序）。
- **二进制判定看不住真实图片**：原阈值「NUL 占比 > 10%」对真实 PNG（NUL 约 0.4%）无效。改为三路：常见魔数（PNG/JPEG/GIF/ZIP/PDF/ELF/7z/gzip/bzip2/xz）｜ NUL > 2% ｜ NUL+C0 控制符 > 5%，且 UTF-16/32 跳过比例判定（这些编码里 0x00 是正常高位字节）。
- **`ultra_encoding` 的 inspect 与 convert 各读一遍文件**：两次读之间文件可能被改（TOCTOU），且 convert 用的是相对宽松的第二套判定。改为 convert 全文只读一次、与 inspect 共用同一份 `inspectBuffer`。
- **只改行尾时会把 UTF-16BE 悄悄转成 LE**：原来凡是 UTF-16 输出都按 LE 写（BOM 换成 `FF FE`）。现在保留源字节序，BE 写 `FE FF` 并交换字节；`encodeUtf16` 的 endian 判定补上 `be` 别名（此前传 `be` 不交换，测试解出 `愀਀戀਀`）。
- **目录遍历是深度优先，样本严重偏置**：`limit` 卡在 2000 个文件时，深度优先会把名额全给最深的一条链。改广度优先；点目录默认跳过（保留 `.github`/`.storybook`/`.config` 这类放源码的），读不了的目录在 `skipped` 里如实上报而不是静默跳过。
- **`ultra_env` 的 PATH 探测是 20×200×6 次 stat**：每个 probe 遍历每个 PATH 目录、每个扩展名。改为每目录 `readdirSync` 一次建索引表，命中后才 stat；目录条目数超过 2000 即停并标 `capped`（不再把 System32 几千条读进内存）。
- **`ultra_env` 把 `.ps1` 当可执行**：实际调用会失败。改为遵从 `PATHEXT`（默认 `.COM;.EXE;.BAT;.CMD`），支持 `$VAR` / `%VAR%` 展开、带引号的 PATH 段保留原文、绝对路径 probe 直查不拼 PATH。
- **`ultra_env` 默认把家目录与 AppData 全路径写进返回值**：现在默认只报 `{set, chars}`，`verbose:true` 才给全路径；新增 `processCwd` 与 `cwd` 同值并列，避免读者把插件进程目录当工作区。
- **`safeTool` 只在根 ctx 上找宿主服务**：`workingDirectory` / `sandboxPolicy` 若挂在 scoped 容器上会恒取不到，所有工具的相对路径静默退回进程 cwd。改为 scoped 优先、根 ctx 兜底。异常返回新增 `errorCode` 与 `stackTop`，能区分「工具抛错」与「业务失败」。

### 测试
- **102 项断言全过**（新增 9 项：魔数判 PNG、UTF-32 识别与拒绝、UTF-16BE 保留字节序、截断必须带 note、点目录策略、env 绝对路径 probe、env 默认脱敏、注释/字符串不产生幽灵边、真实相对导入解析为内部边）。
- `npm run smoke:all`：23 个工具 **20 PASS / 2 预期不可用 / 1 跳过 / 0 失败**。

### 已知局限
- 依赖图不识别正则字面量：含 import 字样的正则体内容会被当代码，正则里的 `//`、`/*` 还会被当注释吞掉该行剩余内容。JSX 里的撇号与 Python f-string 的同种引号嵌套也可能提前收尾。已写进 `work/refs/graph-semantics.md` —— 属于词法级缺失，取向是宁可少报边也不误报。
- `ultra_encoding` 的 inspect 与 `ultra_graph` 仍是同步 IO（见 0.2.6 的取舍说明）。

## 0.2.6 — 2026-12-07

代码审查后的加固版：把审查发现的写盘边界、编码判定与内存上限逐条修掉。

### 修复
- **写操作默认不得越出工作区**：`ultra_encoding` 的 `convert` 与 `ultra_graph` 的根目录原来接受 `../../` 与任意绝对路径 —— 一次 `confirm:true` 就能改到工作区外，或者拿 `C:\` 当根全盘扫描。现在统一校验，越界返回明确拒绝；确需越界时显式传 `allowOutside:true`。
- **UTF-16 的换行统计原来是错的**：`0D 00 0A 00` 按字节扫会数成两个换行，导致所有 UTF-16 的 CRLF 文件被判成 `mixed`。改为按码元解析，CRLF / LF / CR 都准确。
- **UTF-16 解码没有 fatal 标记**：坏字节会被静默替换成 `U+FFFD` 然后写回磁盘。现在与 UTF-8 分支一致，非法序列直接拒绝改写。
- **同一秒内二次转换会覆盖上一次的备份**：备份名精确到秒且没有排他创建。改为精确到毫秒 + 避重 + `COPYFILE_EXCL`，原始内容不会被自己的第二次转换吃掉。
- **`ultra_graph` 的边与未解析项原先无界**：一次全量大仓库能让进程吃掉数百 MB。现在内部上限 20000 条边 / 500 条未解析，返回里用 `edgesOverflow` 与 `unresolvedCount` 如实报总数。
- **依赖链超过 12 层时静默漏掉环**：原来直接返回，会输出「无循环依赖」这种错误结论。现在用 `depthLimited: true` 明示可能漏检。
- **超过 1MB 的源文件被静默跳过**：现在计入 `skippedLarge` 并写进 `note`。
- **内部 import 解析到工作区外仍算内部边**：改为归入 `unresolved` 并写明目标路径。
- **基准目录解析失败时可能改到插件自己的文件**：`safeTool` 现在检测基准是否落在 `.dsh/profiles` 内，写类工具直接拒绝执行。
- `ultra_encoding` 的 `inspect` 改为只采样文件头部 256KB：全库扫描最坏 IO 从 GB 级降到百 MB 级，返回值带 `sampled` 与 `sampleBytes` 标明这是采样结论；`convert` 仍全文读写，超过 4MB 直接拒绝。
- 二进制判定从「NUL 占比 > 10%」改为「NUL + C0 控制符占比 > 5%」：真实 PNG 的 NUL 只有约 0.4%，原阈值判不出来，只有测试里那个 89% NUL 的假样本能过。

### 测试
- **93 项断言全过**（新增 7 项：工作区外拒绝改写 / UTF-16 CRLF 判定 / 备份不覆盖 / 采样标记 / graph 越界拒绝 / 大文件跳过计数 / 深层环标记）。
- `npm run smoke:all` 仍是 23 个工具 **20 PASS / 2 预期不可用 / 1 跳过 / 0 失败**。

### 已知取舍
- `inspect` 与 `graph` 仍是同步 IO：靠采样与文件数上限把最坏耗时压到秒级，没有改成异步并发池 —— 换来的复杂度与回归面不值得。返回值带 `elapsedMs` 便于判断成本。

## 0.2.5 — 2026-12-07

能力补全版：三个 OPS 与 VS Code 桥都覆盖不到的能力。

### 新增
- `ultra_env`：环境与 PATH 诊断。逐条 PATH 目录报告是否存在、里面有多少可执行文件，按名字在 PATH 中定位命令的绝对路径（自身进程目录也参与），并给出关键环境变量、家目录、临时目录与磁盘余量。直接回答「为什么这个进程找不到 rg」——本机实测宿主进程与 shell 的 PATH 就不同。
- `ultra_encoding`：编码与行尾。探测 BOM / utf8 / utf16le / utf16be / non-utf8 / binary 与 crlf / lf / cr / mixed，汇总成报告；`convert` 把单个文件统一成 lf 或 crlf、在 utf8 与 utf16le 间转换，默认只预览，`confirm:true` 才写盘并留备份，非 UTF-8 一律拒绝改写。
- `ultra_graph`：模块依赖图。静态提取 JS/TS/Python 的 import/require/from，解析成仓库内文件之间的边，识别循环依赖、无人引用的孤儿文件、枢纽文件与外部包统计。只读源码，不执行、不装依赖。

### 结果
- **84 项断言全过**；`npm run smoke:all` 覆盖 23 个工具：**20 PASS / 2 预期不可用 / 1 跳过 / 0 失败**。
- 开发期修掉一个真实缺陷：二进制文件被算进换行统计，PNG 签名里自带 `0D 0A 1A 0A` 会把 `mixed` 误报成 1。

## 0.2.4 — 2026-12-07

基准目录修复版：工具的相对路径不再落到 DSH profile 目录。

### 修复
- **插件进程的 cwd 不是用户的工作区**：DSH 以 `~/.dsh/profiles/desktop` 为 cwd 加载插件，`ultra_regex` / `ultra_json` / `ultra_watch` / `ultra_git` 等用相对路径时全部指向错误位置（实测报 `...\.dsh\profiles\desktop\projects\ops-ultra\...` 不存在）。
- 改为每次调用向宿主取根：`workingDirectory`（跟随用户 cd）→ `sandboxPolicy.workspaceRoot` → `process.cwd()` 三级兜底，用 `AsyncLocalStorage` 传给工具内部；`ultra_doctor` 回显当前 `baseDir` 便于自查。
- 7 个模块里共 15 处 `process.cwd()` 全部替换（lock / audit / govern / sense / structured / regex / git）。

### 测试
- **77 项断言全过**（新增 6 项基准目录回归：注入生效、绝对 cwd 优先、async 传递、异常后还原、错误信息指向注入的根、doctor 回显）。
- `npm run smoke` 真机通过：caps 检出 node/python/git/rg/ast-grep/tar。

## 0.2.3 — 2026-12-06

验证闭环版：在宿主重启之前就能证明 20 个工具都能产出结构化结果。

### 新增
- `test/smoke-all.mjs`（`npm run smoke:all`）：遍历 `TOOLS`，用预置样例逐个调用 `execute`，打印 PASS / EXPECTED-MISS / SKIP 表。自带本地 HTTP 服务，不依赖外网；预期内不可用（缺 tesseract、文档格式不支持）单独归类，不冒充失败。

### 结果（本机 Windows，2026-12-06）
- **17 PASS / 2 EXPECTED-MISS / 1 SKIP / 0 FAIL**。SKIP 是 `ultra_notify`（会弹系统通知，冒烟不打扰人）。

### 修复
- **netstat 解析抽成纯函数**（`parseNetstat` / `filterPorts`）并补固定样本断言：原集成测试依赖临时监听端口，netstat 的采样时序会让它偶发失败（实测连跑两次出现一次失败）。

## 0.2.2 — 2026-12-06

审查修复版（第二轮，也是把审查报告清空的一轮）：修掉 3 个会**损坏数据**的缺陷、19 处「不报错但结果不对」的问题，测试从 48 项增到 71 项。

### 数据安全（三条，都有可复现的破坏证据）
- **YAML 改值会把文件写坏**：`ultra_json set` 的 python 输出走了默认 24000 字符裁剪，中间插入「…[省略 N 字符]…」后被原样写回，7000 项 YAML 改一个值就变成无法解析的文件。现在桥接调用一律 `clip:false` + 64MB 缓冲，并改为经 stdin 传载荷 —— 43KB 的 YAML 原先会因为命令行超长直接 `spawn ENAMETOOLONG`。
- **非 UTF-8 文件被静默转码**：`ultra_regex` 用 UTF-8 读写一切文本，GBK 文件里的中文替换后全部变成 U+FFFD，原始字节永久丢失。现在读取先做编码判定（UTF-16 BOM / 二进制 / 严格 UTF-8 解码），不是合法 UTF-8 就跳过并在 `skipped` 里列明原因，文件字节不动。
- **Office/PDF 抽取在 24KB 处被截断**：`ultra_doc` 的大文档 JSON 输出同样被裁剪后交给 `JSON.parse`，直接解析失败。已改为 `clip:false`。

### 执行器（Windows 命令行）
- **参数里的成对 `%NAME%` 会被 cmd.exe 展开**：实测 `100%PATH%` 会被替换成完整 PATH，且 PATH 里的空格把参数撕成多段。`%%` 与 `^%` 都无法阻止展开，改为环境变量间接传递（命令行只留 `%OPS_ULTRA_ARGn%`）；值同时含空白或 cmd 元字符时明确拒绝并说明替代写法，而不是静默传错。
- `clip(text, 0)` 曾返回尾段而不是空串。
- 输出超过 maxBuffer 时曾误报为「超时」，现在如实区分。
- 新增 `decode:"auto"`：中文 Windows 的 CLI 常输出 GBK，先严格按 UTF-8 解、失败再退 GBK（默认关闭，避免半截字符误判）。

### 路径与数据库
- **`cwd` 参数被忽略**：多个工具声明了 `cwd` 却仍按进程 cwd 解析相对路径，`ultra_archive({file:"package.json", cwd:repo})` 会去仓库外找文件。新增 `lib/core/paths.js` 统一解析，覆盖 db/archive/hash/doc/ocr/watch。
- `ultra_db` 的 `query` 在写语句 + `allowWrite` 时掉进「未知 action」黑洞；现在直接说明「写语句请用 exec 且 confirm:true」。
- `ultra_db` 的 `limit` 未下推：20000 行表取 3 行也会整表进内存。现在用 `iterate()` 逐行计数、只物化前 limit 行，`rowCount` 报真实总数并给 `truncated`。
- `ultra_db` 的 `exec` 无事务：多语句中最后一句语法错时前面的写入已经生效。现在自动 BEGIN/COMMIT，异常 ROLLBACK 并返回 `rolledBack`。
- `ultra_db` 的 schema 查询把表名拼进 SQL（注入面）；改用 `pragma_table_info(?)` 参数绑定。
- `isInside` 把同级的 `..foo` 误判成越界；解压前只查条目名不查符号链接 linkname。两处都修了，符号链接越界默认拒绝解压。

### 进程、端口、锁
- `ultra_hash` 传空路径会把 cwd 当文件读，直接 `EISDIR` 抛异常；传目录同样 reject。现在都返回结构化失败。
- `ultra_net` 的 `portProbe({port:70000})` 会 `ERR_SOCKET_BAD_PORT` 抛出；现在校验 1-65535。`portList` 的 filter 里有死代码，`httpProbe` 不读正文时不取消 body。
- **写者锁的互斥范围错了**：锁目录跟着调用方 cwd 走，同一文件从不同 cwd 抢锁互不排斥。现在锁目录跟着目标文件走；抢锁改用 `open(wx)` 原子独占（旧实现是读-判-写，有竞态窗口）；匿名持有者从统一的 `"unknown"` 改为 `pid-<pid>`；锁目录建不出来时返回 `no-dir` 而不是抛异常。

### 其余一致性
- `ultra_doctor force:true` 只重置时间戳，不重置命令探测缓存 —— 刚装完 ast-grep 仍报 `present:false`。
- `ultra_search` 在没有 ast-grep 时降级到 ripgrep，但 `language`/`glob` 被静默忽略（等于扫全树）。现在映射为 `--type`/`--glob`，无对应类型时在 note 里说明。
- `ultra_json` 的 `pointerSet` 允许写 `__proto__`/`constructor`/`prototype`（可污染同进程原型链）；现在直接拒绝。`.tsv` 支持 set 写回。
- 工具执行统一兜底（`safeTool`）：任何未捕获异常转成 `{ ok:false, reason }`，不再让调用方只看到「tool threw」；返回 `undefined` 也不会被宿主判成非法 JSON。
- `ultra_watch` 提前返回时未撤销窗口定时器；`ultra_clip`/`ultra_notify` 的截断会切坏 emoji；`ultra_git` 的 `truncated` 与实际输出上限不一致；审计查询补 `total`/`returned` 语义；doctor 的安装建议补 `ast-grep` 键。

### 测试
- 新增 `test/third.test.mjs` 与 `test/fourth.test.mjs`：23 项回归，逐条对应上面的真实缺陷（GBK 字节不变、4000 项 YAML 不被截断、tsv 写回、`__proto__` 拒绝、schema 注入不执行、limit 下推、事务回滚、符号链接越界拦截、hash/端口越界、跨 cwd 锁互斥、safeTool、GBK 解码、审计语义、status 截断标记、emoji 截断、端口过滤）。合计 **71 项全过**。

## 0.2.1 — 2026-12-06

审查修复版：对 0.2.0 新增的五个工具做了一轮边界审查，修掉八处「不报错但结果不对」的问题。测试从 40 项增到 48 项。

### 修复
- **`ultra_regex` 的 `y`（sticky）标志会让扫描错乱**：`exec` 循环只在 `lastIndex` 处匹配，命中数会远少于实际。标志白名单改为只留 `gimsu`。
- **`ultra_regex` 替换会丢掉文件的 UTF-8 BOM**：带 BOM 的源文件替换后 BOM 消失，等于静默改了文件编码约定。现在读取时记录、写回时还原。
- **`ultra_regex` 预览数量与实际替换数量不一致时没有任何提示**：单文件命中超过 `limit` 时预览只显示前几条，而 `replace` 作用于全文。现在每条预览带 `totalHits` 与 `hitsTruncated`；达文件数上限时返回 `partial` 与 `previewNote`。
- **`ultra_json` 的多段通配符错位**：`a[*].b[*].c` 里第二段通配符会拿到错误的剩余路径（实现用 `indexOf` 取位置）。改用下标循环。
- **`ultra_json` 的非法索引静默返回 null**：`a[x]` 会变成 `NaN` 索引并返回 `null`，现在直接报错。
- **`ultra_proc` 的 `tree` 参数没有生效**：`tree:false` 时也带 `/T` 杀整棵子树。现在按参数走。
- **`ultra_proc` 的 `children` 类型不固定**：有子节点给数组、没子节点给数字，调用方必须先判类型。现在恒为数组，数量放 `childCount`；父进程互指成环时也能列出根节点。
- **`ultra_watch` 的非法 `filter` 正则直接抛异常**：现在结构化返回失败原因；事件数封顶 500 条并记 `dropped`；递归监听降级归入 `notes`，不再把 `ok` 判成 false。

### 测试
- 8 项新断言（BOM 保留、sticky 剔除、预览总数、partial 标记、多段通配符、非法索引、tree 形状、非法 filter），合计 48 项全过。

## 0.2.0 — 2026-12-06

能力扩展版：工具从 15 个增到 20 个，测试从 25 项增到 40 项，并修掉一个会毁掉所有结构化输出的通用缺陷。

### 新增工具（5）
- `ultra_regex`：跨文件正则搜索与替换，默认预览、`confirm:true` 才落盘，写盘走临时文件 + rename，异常不会把文件写空。
- `ultra_json`：JSON / YAML / CSV 的点路径取值（支持 `[*]` 通配）、列键、语法校验、改值、格式互转；YAML 走本机 PyYAML，缺失时给安装命令。
- `ultra_proc`：进程列表、按名与命令行查找、进程树、端口占用者、终止进程（系统关键进程与本进程一律拒绝）。
- `ultra_watch`：窗口期内监听文件变更并返回事件列表，不常驻、不留后台进程。
- `ultra_tls`：TLS 证书 CN / 签发者 / 剩余天数 / SAN / 证书链 / 协议版本，以及 A/AAAA/MX/TXT/CNAME 解析。

### 修复
- **执行器默认截断会毁掉结构化输出**：`run()` 原先对所有 stdout 一律 `clip`。`ultra_proc` 解析几百个进程的 JSON 时，省略标记被插到 JSON 中间，`JSON.parse` 必然失败。现在支持 `clip:false`，由需要完整输出的调用方自己决定截断时机（解析之后、返回之前）。
- **DNS 查不存在的域名返回空成功**：`ENOTFOUND` 被当作「无记录」忽略，现在明确返回 `ok:false` 与原因。
- **`.yaml` 扩展名被误判为不支持**：`extOf` 只认 `.yml`，补上 `.yaml`。

### 测试
- 新增 15 项：regex 的命中 / 零宽 / 空替换 / 写盘 / glob 过滤，structured 的取值 / 校验 / CSV 引号 / set 确认 / YAML，proc 的危险参数拦截与列表形状，watch 的缺失路径与真实捕获，tls 的参数校验，exec 的完整输出对比。合计 40 项全过。

## 0.1.1 — 2026-12-06

真机验收版：在 DeepSeekRuntime 里把 15 个工具逐个实跑，修掉四个只有跑起来才暴露的问题。

### 修复
- **工具一个都注册不上**：宿主对每个工具强制校验 `output` 必须同时声明 `schema` 与 `render`；原先只给了 `schema`，`register` 抛错又被 `try/catch` 吞掉，表现为「插件加载了但工具全不在」。现已补齐 `render`，并把注册失败改为写 stderr。
- **`ultra_git` 返回值被宿主拒收**（`value is not lossless JSON`）：成功时 `detail` 是 `undefined`，宿主不认。改为 `null`，`ultra_rewrite` 同一处一并修正。
- **`ultra_search` / `ultra_rewrite` 的相对路径无法解析**：ast-grep 拿到相对路径时工作目录不在预期位置。现在先 `path.resolve(cwd, target)` 再执行。
- **`ultra_db` 的 `exec` 只执行第一条语句**：`prepare().run()` 不支持多语句，改为 `db.exec()`，并保留 `changes` / `lastInsertRowid` 兼容字段。

### 测试
- 新增「所有工具返回值必须是无损 JSON（递归检查 undefined）」与「exec 支持多语句」两项，合计 25 项全过。

## 0.1.0 — 2026-12-06

首个可用版本。

### 新增工具（15）
- 结构化：`ultra_search`、`ultra_rewrite`（ast-grep 优先，ripgrep 降级）
- 版本控制：`ultra_git`
- 网络：`ultra_http`、`ultra_net`
- 数据：`ultra_db`（node:sqlite）、`ultra_archive`（zip-slip 防护）、`ultra_hash`
- 文档：`ultra_doc`、`ultra_ocr`
- 桌面：`ultra_clip`、`ultra_notify`
- 治理：`ultra_lock`、`ultra_audit`、`ultra_doctor`

### 工程细节
- Windows 下 npm 全局 CLI 是 `.cmd` shim，`execFile` 不解析 PATHEXT：统一走 `cmd.exe /d /c` 并启用 `windowsVerbatimArguments`，避免 Node 对参数二次转义引号。
- `ast-grep --lang ts` 会过滤掉 `.js` 文件：语言为空时不传 `--lang`，交给扩展名自动推断。
- 归档解压前先列成员并校验路径，越界条目默认拒绝（可用 `allowTraversal:true` 显式放行）。
- 所有写类工具自动写审计日志，落盘位置 `<项目>/.ops-ultra/`。
