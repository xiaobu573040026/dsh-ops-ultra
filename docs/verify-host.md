# 宿主验收清单

仓库内的测试与宿主里的实际调用是两套证据，都要有。改完代码、重启 DSH 之后按这张表跑一遍。

## 一、仓库内（不依赖宿主）

```bash
cd projects/ops-ultra
npm test          # 期望 tests 138 / pass 138 / fail 0
npm run smoke:all # 期望 total=24 pass=21 expected-miss=2 skip=1 fail=0
```

## 二、宿主侧（重启 DeepSeekRuntime 之后）

| # | 调用 | 期望 |
|---|---|---|
| 1 | 枚举工具名 | 恰好 24 个以 `ultra_` 开头的工具 |
| 2 | `ultra_doctor({})` | `ok:true`；`baseDir` 等于工作区根；`present` 含 node / python / git / ast-grep / tar |
| 3 | `ultra_search({ pattern: "TODO", path: "projects/ops-ultra/lib" })` | 相对路径能命中；报「路径不存在」就是取根没生效 |
| 4 | `ultra_regex({ pattern: "currentBase", path: "projects/ops-ultra/lib" })` | 默认只预览：`applied:false` 且命中数 > 0 |
| 5 | `ultra_env({ probe: ["node"], limit: 10 })` | `baseDir` 是工作区根；Windows 上 `pathDirs` 里 `$Recycle.Bin` 这类段保持原样 |
| 6 | `ultra_encoding({ action: "inspect", path: "projects/ops-ultra/lib", show: 3 })` | `summary.files > 0`；二进制文件不参与换行统计 |
| 7 | `ultra_graph({ path: "projects/ops-ultra/lib" })` | `files > 0`；`cycles`、`orphans`、`topFanIn` 都有值而不是 `undefined` |
| 8 | `ultra_test({ cwd: "projects/ops-ultra" })` | `parser:"node-test"`、`summary.total` 为真实用例数、`failed:0` |

## 三、失败时先看 `baseDir`

每个工具都会在返回值里带上 `baseDir`（相对路径的解析基准）。

- 如果它是 `C:\Users\<你>\.dsh\profiles\desktop`，说明宿主没有把工作区根交下来 —— 取根的三级兜底（`workingDirectory` → `sandboxPolicy` → `process.cwd()`）全部失败。
  这时**不要**用相对路径，先用绝对路径确认工具本身是好的，再回头查宿主注入。
- 写类工具（`ultra_rewrite` / `ultra_regex` / `ultra_encoding` / `ultra_db` / `ultra_archive` / `ultra_json` / `ultra_doc` / `ultra_lock`）在基准落到 profile 目录时会**直接拒绝执行**，返回里写明原因。这是故意的：宁可拒绝，也不改到插件自己的文件。

## 四、与 VS Code 桥并存时的三条规则

1. 同一个文件，两个工具不要同时改。改之前先看 `ultra_lock status` 或 VS Code 桥返回的 `diskChanged`。
2. 外部（OPS）改了文件，VS Code 里那份缓冲不会自动重载 —— 要读之前先让它 `revert_file`。
3. 非代码文件（配置、数据、Office）走 OPS 这一侧；代码语义操作（重命名、诊断、diff 审阅）走 VS Code 桥。
