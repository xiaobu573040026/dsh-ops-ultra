# 更新日志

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
