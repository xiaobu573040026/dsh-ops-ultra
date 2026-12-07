# review: lib/tools/env.js

| 严重度 | 文件:行号 | 问题 | 触发条件（什么输入会踩到） | 建议修法 |
|---|---|---|---|---|
| P1 | env.js:184,188,192-194 | `limit` 同时限制"返回的 PATH 目录数"与"参与 probe 建索引的目录数"；被截掉的目录里的命令一律报 missing，返回值只有 `pathIndexed`/`pathEntries` 两个数字暗示 | `{probe:["rg"], limit:4}` 且 PATH 有 20 条、`rg` 只存在于第 10 条目录 → `probes[0].found` 为空数组，调用方据此判定"没装 rg" | 索引永远用完整 `dirs`，`limit` 只截 `pathDirs` 输出；另返回 `notIndexedDirs` 计数 |
| P1 | env.js:117 | `INDEX_HITS_PER_NAME=8` 跨目录累积，第 9 个同名候选被静默丢弃，且没有 capped 标记 | PATH 中 ≥8 个目录含同名文件（多套工具链副本、`/usr/bin`+`/usr/local/bin`+`/opt/*/bin` 叠加），目标命令在第 9 个之后的目录 → `found: []` 或缺正确路径 | 到上限置 `truncated:true` 并在返回值里上报 |
| P1 | env.js:114,138 | 无条件 `.toLowerCase()` 建索引与查找，POSIX 大小写敏感文件系统上把 `Node` 与 `node` 混为一谈 | Linux/macOS 上 `/usr/local/bin/Node` 存在而 `node` 不存在，`probe:["node"]` → `found:[{path:"/usr/local/bin/Node"}]`，调用方以为 `node` 可用，执行得 ENOENT | 仅 `WIN` 时 lowerCase；POSIX 用原名精确匹配 |
| P1 | env.js:117,129 | 相对 PATH 段（`.`、`bin`、`.\bin`）没先 `path.resolve`，`path.join(dir,name)` 产出相对路径，`statSync` 相对插件进程 cwd（DSH profile）解析 | POSIX `PATH=.:/usr/bin`、用户 shell cwd 里有 `./foo`，`probe:["foo"]` → `found: []` 误报 missing；`found[].path` 还是相对路径 `foo`，无法直接复制执行 | `buildIndex` 入口对每个 dir 做 `path.resolve`（相对段以 `currentBase()` 为基准） |
| P1 | env.js:144-145 | 只判 `st.isFile()`，不判可执行位（POSIX），把"存在但不是命令"报成 found | `PATH=/tmp`、`/tmp/x` 权限 0644、`probe:["x"]` → `found:[{path:"/tmp/x",bytes:N}]`，实际执行 Permission denied | POSIX 上追加 `(st.mode & 0o111) !== 0`，不满足时记 `reason:"not-executable"` |
| P1 | env.js:84,112,154 | `statSync`/`readdirSync`/`statfsSync` 全同步，对不可达 UNC 或断开映射盘会阻塞整个事件循环到 SMB 超时 | Windows `PATH` 含 `\\deadhost\share\bin`（断网的企业映射盘），或 `base` 落在断开的网络盘 → `envAction` 数秒到数十秒无返回，整个插件卡住 | UNC/网络路径先白名单跳过或加超时包装；目录探测改异步 `Promise.race` |
| P2 | env.js:112 | `readdirSync` 失败（变量拼错、权限、符号链接环 ELOOP）直接 `continue`，索引少一整个目录且无汇总字段 | `PATH=%NOPE%\bin;...`（变量名拼错，`expandEnv` 保留字面量）→ 该目录 `pathDirs[].error="ENOENT"`，但 `probes` 结果里没有任何"已跳过 N 个目录"的信息 | 收集 `indexSkipped:[{dir,reason}]` 一并返回 |
| P2 | env.js:71,95 | POSIX 上 `isExecName` 恒 `true`，`count` 退化为"目录条目总数"，与 76 行注释"有多少可执行文件"不符 | Linux `PATH=/usr/bin` → `pathDirs[0].count` 是 /usr/bin 前 2000 项的全部文件数（含 .so、man 页、子目录），不是可执行文件数 | POSIX 上按 `mode & 0o111` 计数，或字段改名 `entries` 并另给 `execCount` |
| P2 | env.js:134,23 | `stem` 剥离列表含 `ps1`，但 `EXTS` 由 `PATHEXT` 生成、默认不含 `.ps1`，显式 probe 带 `.ps1` 的名字永远查不到 | `probe:["deploy.ps1"]`、PATH 目录里有 `deploy.ps1` → `found: []` | probe 名本身带扩展名时先原样查一次索引；或 `.ps1` 不进剥离列表 |
| P2 | env.js:44 | `EXPAND_RE` 在 Windows 上也匹配目录名里的 `$`，`$Recycle.Bin`、`C:\Windows\$PatchCache$` 这类合法目录被当变量展开 | Windows `PATH=C:\$Recycle.Bin;C:\Windows\$PatchCache$`，且进程环境恰好有 `Recycle`/`PatchCache` 变量 → 目录被改写成别的路径，索引与 `pathDirs` 指向错误位置 | Windows 上只保留 `%VAR%` 展开，禁用 `$VAR` 规则 |
| P2 | env.js:57 | 按 `;`/`:` 无条件 split，引号内的分隔符也被拆断 | Windows `PATH=dir1;"C:\a;b";dir3`（引号本就是为了容纳特殊字符）→ 得到 `"C:\a`、`b"` 两个坏目录，`pathDirs` 报 ENOENT | 先做引号感知分割（状态机），再逐段去引号 |
| P2 | env.js:194 | `names.slice(0,20)` 静默截断 `p.probe`，无 `truncated` 标记 | `probe` 传 30 个名字 → 只探前 20 个，第 21 个起 `probes` 无对应条目，调用方无法区分"没找到"与"没查" | 返回 `probesTruncated`/`probedNames`，或到上限直接报错 |
| P2 | env.js:204-205 | `process.cwd()` 在 POSIX 上 cwd 已被删除时抛 ENOENT，整个 `envAction` 崩溃 | Linux 上插件进程的工作目录被外部递归删除后调用 → 抛 ENOENT，连一个字段都返回不了 | `let cwd; try { cwd = process.cwd() } catch { cwd = null }` |
| P2 | env.js:86 | 路径存在但不是目录时返回 `exists:false`，字段语义与事实相反 | `PATH=C:\Windows\notepad.exe`（把文件误写进 PATH）→ `pathDirs[0]` 为 `{exists:false,isDirectory:false,error:"不是目录"}`，调用方按 `exists` 判断会以为路径不存在 | 拆成 `exists`（stat 成功）与 `isDirectory`，`error` 只放异常文本 |
| P2 | env.js:6,112 | 注释称"不把 System32 几千项全读进内存"，但 `buildIndex` 对每个 PATH 目录全量 `readdirSync`，与 `dirInfo` 的流式计数自相矛盾 | `PATH` 含 `C:\Windows\System32` 且 200 条长 PATH → 每次调用把所有目录全量读一遍，峰值内存/耗时远高于注释描述 | 与 `dirInfo` 共用一次 `opendirSync` 流式遍历，边读边建索引 |

**结论**：无 P0；能发版，但不能默认信任 `probes` 的空结果——`limit` 截断（184）、8 候选上限（117）、POSIX 大小写（114）这三条静默路径会让"没装某命令"的结论直接错，发版前至少把这三处改成"截断必须上报"。