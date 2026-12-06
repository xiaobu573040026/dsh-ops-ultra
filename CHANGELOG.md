# 更新日志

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
