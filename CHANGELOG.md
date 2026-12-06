# 更新日志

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
