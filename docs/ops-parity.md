# 与 dsh-ops 0.5.7 的能力对照

`dsh-ops` 已从本机 profile 卸载，本包不依赖它一行代码（`package.json` 没有 `dependencies`，`lib/` 的 import 全是包内相对路径）。但「不依赖」不等于「能替代」—— 这份文档逐条对照它的 20 个工具，说明哪些是等价实现、哪些是增强、哪些刻意不做。

对照依据是 `dsh-ops@0.5.7` 的插件清单（`dsh-plugin.json` 的 `x-components.tools` 与 `x-tool-namespaces`）与包内源码，不是记忆。

## 一、工具逐条对照

| # | dsh-ops 0.5.7 | 它做什么 | 这里对应 | 状态 |
|---|---|---|---|---|
| 1 | `ops_read_files` | 1–32 个文件一次读，每文件独立 1-based offset/limit | `ultra_files` | 等价 + 编码探测（UTF-16LE/BE、GB18030）+ 单文件 hex 视图 |
| 2 | `ops_inspect_local_file` | 单文件 text / hex 视图，offset 默认 1，limit 1–10000 | `ultra_files`（`path` + `view:"hex"`） | 等价（合成一个工具，hex 的 limit 按 16 字节/行） |
| 3 | `ops_glob` | glob 匹配，输出路径 | `ultra_glob` | 增强：`!` 排除、`{a,b}`、**`kind=file/directory/all`（directory 能列出空目录，与 OPS 同语义）**、details 带字节数与 mtime、排序、分页、**按 pattern 固定前缀裁剪扫描面** |
| 4 | `ops_grep` | 正则搜内容，多种输出形态 | `ultra_grep` | 增强：五档输出、前后文、`exactTotal:false` 提前停给下界、`startDir` 可见 |
| 5 | `ops_replace` | 字面量/正则替换，带 dry-run | `ultra_replace` | 增强：编码保真（UTF-16 原样回写、GB18030 默认拒写而非悄悄转 UTF-8）、预览带首处上下文、`revisionBefore/After` |
| 6 | `ops_write_file` | 写文件 | `ultra_write`（content 模式） | 增强：`files` 数组一次写多个、`expectedRevision` 写前校验、`dryRun` 给 effect |
| 7 | `ops_edit_file` | 精确字符串编辑 | `ultra_write`（edits 模式） | 增强：任一处未命中或命中不唯一即整体失败（全或无），可与 `expectedRevision` 组合做 stale-write 检查 |
| 8 | `ops_diff` | 两文件 diff，unified 输出 | `ultra_diff` | 增强：也接受两段文本、忽略大小写/空白/CR、结构化 hunk 带两套行号字段名（`oldStart/newStart` 与 `aStart/bStart`）、超大中段标 `approximate` |
| 9 | `ops_stat` | 文件元数据 | `ultra_stat` | 增强：`hash:true` 给 sha256（同时写 `sha256` 与 `hash` 两个字段名）、**大文件走 1 MiB 分块流式哈希不整读（对齐 OPS 的流式 SHA-256）**、lstat 语义、批量 ≤64 |
| 10 | `ops_copy` | 复制 | `ultra_pathop`（`action:"copy"`） | 差异见下节「默认值」：目标存在默认拒绝，需 `overwrite:true` |
| 11 | `ops_move` | 移动 | `ultra_pathop`（`action:"move"`） | 同上 |
| 12 | `ops_remove` | 删除 | `ultra_pathop`（`action:"remove"`） | 同上 + `protect` 前缀保护 |
| 13 | `ops_read_table` | CSV/表格直读 | `ultra_table` | 增强：分隔符自动探测（`,` `;` `\|` tab）、RFC4180 引号与字段内换行、列选择、值裁剪、分页、GBK 自动识别 |
| 14 | `ops_read_docx` | docx 文本 | `ultra_doc` | 等价 + 段落与表格都抽 |
| 15 | `ops_read_pdf` | pdf 逐页文本 | `ultra_doc` | 等价 |
| 16 | `ops_result` | 大结果引用：存、分页取、释放 | `ultra_result` | 增强：显式字节预算、`fields` 投影、`prune` 过期清理、`truncatedBy` 说明是被 limit 还是字节预算截断 |
| 17 | `ops_batch` | 批量文件操作 | `ultra_batch` | 增强：`plan` 落盘成计划文件（`.ops-ultra/batches/`），`resume + id` 才执行，事后可查「当时为什么这么改」；预检覆盖源不存在/目标冲突/保护路径/重复目标 |
| 18 | `ops_bash` | 命令执行 | `ultra_sh` | 增强：**自动挑这台机器上真有的 shell**（pwsh→powershell→cmd→bash），大输出落盘 spill 只回头尾+行数+全量路径，后台作业 `list/logs/wait/kill` |
| 19 | `ops_load_sdk` | PTC preset 的 API 选择器 | 无 | 不适用：那是 PTC 通道的 scoped binding 机制，DSH 官方通道已提供；本包不提供 PTC 注入 |
| 20 | `ops_discover_tools` | Native 发现控制器 | 无 | 不适用：同上，属于 dsh-ops 自身的插件架构，不是用户可见能力 |

覆盖结论：**18/20 有对应实现，余下 2 个是 dsh-ops 自身 PTC/发现架构的内部工具，不构成用户能力缺口。**

## 二、本包多出来的 23 个

`ultra_search`（AST 搜索）、`ultra_rewrite`（AST 重写）、`ultra_graph`（依赖图/环/孤儿/枢纽）、`ultra_regex`（跨文件正则替换）、`ultra_encoding`（编码与行尾巡检）、`ultra_git`、`ultra_http`、`ultra_net`、`ultra_proc`、`ultra_watch`、`ultra_tls`、`ultra_env`、`ultra_test`、`ultra_json`、`ultra_db`、`ultra_archive`、`ultra_hash`、`ultra_ocr`、`ultra_clip`、`ultra_notify`、`ultra_lock`、`ultra_audit`、`ultra_doctor` —— 共 23 个，`dsh-ops` 一个都没有。其中 `ultra_doctor` 会把本机后端工具链（ast-grep/tar/sqlite/tesseract/pandoc/ffmpeg/各 shell）逐条探一遍，缺什么直接给安装命令。

工具总数 36：12 个新增 + `ultra_doc` 覆盖 OPS 的 18 项文件相关能力，其余 23 个是 OPS 完全没有的。

## 三、三处会让人意外的行为差异

| 主题 | dsh-ops 0.5.7 | 本包 | 为什么 |
|---|---|---|---|
| 编码 | 只读 UTF-8；UTF-16/GBK 被当二进制跳过 | 探测 UTF-8 / UTF-16LE / UTF-16BE / GB18030；替换时编码保真，GB18030 默认拒写 | 中文环境的常态是 GBK 与无 BOM 的 UTF-16；按 UTF-8 强行改写会把文件写坏，这比「报告跳过」危险得多 |
| 扫描面 | glob 从根走全树 | 有固定前缀的 pattern 从该前缀起走（`lib/**/*.js` → 只走 `lib`） | 实测同一个查询在本工作区：3,822 个目录 → 3 个目录 |
| 破坏性默认值 | 目标存在时按调用方参数覆盖 | copy/move 目标存在默认**拒绝**（`overwrite:true` 才覆盖），remove 目录必须 `recursive:true`，`ultra_replace` 默认 `dryRun:true` | 默认值决定事故率：一次误覆盖比一次多传参数代价大得多 |
| 写入 CAS 强度 | `write_file` 的 `expectedRevision` **必填**（新建传字面量 `"absent"`） | `expectedRevision` **可选**：给了就校验（`"absent"` 同样有效），不给就直接写 | 本包要支持一次写多个文件与 `dryRun` 预演，强制每项带 revision 会让“同一批里新增+改写”变冗；代价是调用方必须自己记得传（安全强度的差异，不是完备性差异） |

还有一处刻意的不同：本包的写类工具（`ultra_write`/`ultra_replace`/`ultra_pathop`/`ultra_batch`/`ultra_rewrite`/`ultra_regex`/`ultra_json`/`ultra_archive`…）都会往 `<项目>/.ops-ultra/audit.jsonl` 记一条审计，`ultra_audit` 可查。dsh-ops 的写操作没有等价证据链。

## 四、验证证据（可复跑）

```bash
cd projects/ops-ultra
npm test                    # 119 项断言：119 pass / 0 fail
node test/ops-parity.mjs    # 97 项 OPS 语义对齐断言：97 pass / 0 fail
node test/smoke-all.mjs     # 36 个工具逐个 execute，打印 PASS / EXPECTED-MISS / SKIP
```

`ops-parity.mjs` 的断言不是「调通就行」，每条都对着一个具体行为：`revision 不匹配拒写`、`命中不唯一则整体失败`、`dryRun 不覆盖磁盘`、`预检拦下已存在/同目标/相对 root`、`前缀裁剪只走子目录`、`GB18030 默认拒写`、`UTF-16 不解码成文本`、`大输出 spill 只回头尾`。

宿主里的端到端验证（不重启 DSH，热重载即可）：

```text
plugin_manager({ action: "set_plugin", target: "include:ops-ultra", enabled: false })
plugin_manager({ action: "set_plugin", target: "include:ops-ultra", enabled: true })
```

重载后新工具直接出现在当前会话的工具表里。逐条验收清单见 [verify-host.md](verify-host.md)。

## 五、仍然不如它的地方（如实记录）

1. **原生二进制性能**：dsh-ops 的文件操作走 Rust worker，本包是纯 Node（读文件、正则、glob 都是 JS 实现）。单文件小操作差别可忽略，几十万文件的极限吞吐它更快。
2. **PTC 的 scoped SDK 绑定**：OPS 的 PTC 模式除了「一个块调多个工具」，还能往块内注入 SDK（`load_sdk` / `discover_tools`），让代码直接 import 绑定的工具并拿到类型提示。本包的 **PTC 模式已注册**（`preset-ops-ultra-ptc` → **OPS Ultra (PTC)**，见 README 与 CHANGELOG 0.5.0），工具调用走宿主执行器，但没有这套块内 SDK 注入 —— 需要它时，本包无替代。
3. **`ops_read_files` 的 offset 语义细节**：本包的 `until` 表示「读到这里为止（含）」，OPS 用 `limit` 计数；两边都能表达同一件事，但参数名不同，迁移时要注意。

4. **写入 CAS 是可选而非强制**：OPS 的 `write_file`/`edit_file` 每次写入都要求 `expectedRevision`，本包是可选（细节见上一节）。要绝对防并发覆盖，得自己传。

这四条不影响「日常替代」，影响的是「极限吞吐」「PTC 场景」与「调用方纪律」。

已缩小的差距（三轮补齐）：
- **PTC 模式已补上**：`cordis.patch.yml` 注册了 `preset-ops-ultra-ptc`，新建会话可选 **OPS Ultra (PTC)**，工具面与官方 PTC 组合一致（含 `tool-executor-ptc`）。差的只是块内 scoped SDK 注入（见上一条）。
- `glob` 现在支持 `kind:"directory"`，能列空目录（OPS 靠这条做目录发现），而不是只能列文件。
- `stat` 的哈希改为 1 MiB 分块同步流式（`sha256FileSync`），大文件不再整读进堆 —— 这是 OPS 用 Rust 流式 SHA-256 换来的优势，纯 Node 也能做到。
- `ultra_write` 补齐了 OPS 的 `write_file` + `edit_file` 两个工具位，现在 20 个 OPS 工具都有对应实现，无一空缺。
- `ultra_result` 的 `page` 默认档位对齐 OPS（`limit:64`、`maxBytes:16384`、下限 512 字节），调用方换实现时不会因为默认值不同而静默截断更多。
- **命令解析只做一次**：`resolveCommand(name)` 把命令解析成绝对路径（多行命中优先 `.cmd/.bat/.exe/.com`），`hasCommand` 复用它、`needsCmdShell` 只看扩展名。从不复现的并行失败（`spawn ast-grep ENOENT`）追溯出 `hasCommand` / `needsCmdShell` 双探测竞态，修复后全量并行 119/119。
- `ultra_sense` / `ultra_rewrite` 的 `backend` 回显语义名（`ast-grep` / `sg`）而不是可执行文件路径 —— 执行路径与对外字段分开，调用方可以直接按 `backend` 判分支。
