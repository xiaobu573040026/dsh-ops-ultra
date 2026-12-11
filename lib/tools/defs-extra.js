// 新增工具定义（覆盖 OPS 的那 12 个）。定义与实现分离，index.js 只负责 import + 展开。
// 这些工具的名字刻意与 ultra_* 原有的一批并列：同一个前缀，用户在工具表里看到的就是一组，而不是两套体系。
import { filesAction, writeAction, statAction, diffAction } from "./files.js";
import { pathopAction, batchAction } from "./pathop.js";
import { replaceAction } from "./replace.js";
import { globAction, grepAction } from "./globgrep.js";
import { tableAction } from "./table.js";
import { shAction } from "./sh.js";
import { resultAction } from "./result.js";
import { codec } from "./codec.js";

const renderValue = (_args, value) => {
  let text;
  try { text = typeof value === "string" ? value : JSON.stringify(value, null, 2); } catch { text = String(value); }
  if (typeof text !== "string") text = String(text);
  if (text.length > 12000) text = text.slice(0, 9000) + "\n…[已截断]…\n" + text.slice(-2500);
  return [{ type: "text", text }];
};

const OUTPUT = { schema: { type: "object", additionalProperties: true }, render: renderValue };
const s = (props, required = []) => ({ type: "object", additionalProperties: false, properties: props, required });
const str = (d) => ({ type: "string", description: d });
const num = (d) => ({ type: "number", description: d });
const bool = (d) => ({ type: "boolean", description: d });
const strArr = (d) => ({ type: "array", items: { type: "string" }, description: d });

export const EXTRA_TOOLS = [
  {
    name: "ultra_write",
    description: "写文件：content 模式整体写入（可用 files 一次写多个），edits 模式做精确字符串替换（任一处未命中或命中不唯一即整体失败，不写半截），expectedRevision 在写前校验磁盘内容哈希前缀，不匹配或要求 \"absent\" 时文件已存在就拒写 —— 这是防并发覆盖的硬办法。替代 OPS 的 ops_write_file / ops_edit_file，并加多重文件与 stale-write 检查。",
    parameters: s({
      path: str("单文件路径（相对 cwd）"),
      content: str("content 模式：整体写入的文本（空字符串即清空文件）"),
      edits: { type: "array", items: { type: "object", additionalProperties: true }, description: "edits 模式：[{find, replace, all?}]；all 不为 true 时要求 find 在文件里唯一" },
      files: { type: "array", items: { type: "object", additionalProperties: true }, description: "一次写多个：[{path, content?, edits?, expectedRevision?}]；最多 32 个，逐项独立成败" },
      expectedRevision: str("写前校验：磁盘内容的 revision 必须等于它；传 \"absent\" 表示要求文件不存在"),
      backup: bool("写盘前把原文件复制到 <root>/.ops-ultra/backups/，返回 backupPath；新建文件不产生备份"),
      dryRun: bool("true 只预演不落盘，返回 revisionBefore / revisionAfter 与 effect（create/modify/no-change）"),
      createDirs: bool("自动创建父目录，默认 true"),
      cwd: str("工作目录"),
    }),
    output: OUTPUT,
    execute: (args) => writeAction(args),
  },
  {
    name: "ultra_files",
    description: "一次读多个文件：每文件独立 offset/limit，自动探测编码（UTF-8/UTF-16LE/BE/GB18030）并报告 revision（内容哈希前缀）与行数。view:\"hex\" 时给十六进制视图，用于看不清编码或要数尾部字节的场合。替代 OPS 的 ops_read_files / ops_inspect_local_file。",
    parameters: s({
      files: { type: "array", items: { type: "object", additionalProperties: true }, description: "文件数组，每项 {path, offset?, limit?, view?: \"hex\"}；最多 32 个" },
      maxTotalBytes: num("所有文件合计读取上限，默认 262144，上限 4194304"),
      cwd: str("工作目录"),
    }, ["files"]),
    output: OUTPUT,
    execute: (args) => filesAction(args),
  },
  {
    name: "ultra_stat",
    description: "文件/目录元数据：类型、字节数、修改与变更时间（毫秒）、权限位、符号链接目标，hash:true 时给 sha256。lstat 语义 —— 不跟随链接，报告链接本身。替代 OPS 的 ops_stat。",
    parameters: s({
      paths: strArr("要 stat 的路径数组（≤64）"),
      hash: bool("true 时计算 sha256（只对文件）"),
      cwd: str("工作目录"),
    }, ["paths"]),
    output: OUTPUT,
    execute: (args) => statAction(args),
  },
  {
    name: "ultra_diff",
    description: "文本 diff：给两个文件或两段文本，返回 added/removed/same 统计、unified 补丁与结构化 hunk（带行号）。先裁公共前后缀再对中段做 LCS，中段过大时退化为逐行比较并标 approximate。替代 OPS 的 ops_diff。",
    parameters: s({
      fileA: str("第一个文件（相对 cwd）"),
      fileB: str("第二个文件"),
      textA: str("第一段文本（与 fileA 二选一，二者都给时 text 优先）"),
      textB: str("第二段文本"),
      ignoreWhitespace: bool("忽略空白差异"),
      ignoreCase: bool("忽略大小写"),
      ignoreCR: bool("忽略行尾 CR（CRLF vs LF 不算差异，默认 true）"),
      context: num("hunk 上下文行数，默认 3"),
      maxHunks: num("最多返回多少个 hunk，默认 200"),
      cwd: str("工作目录"),
    }),
    output: OUTPUT,
    execute: (args) => diffAction(args),
  },
  {
    name: "ultra_pathop",
    description: "路径操作：copy / move / remove 多路径一次做完。默认不跟随符号链接、目标存在即拒（不静默覆盖）、目录操作必须显式 recursive、dryRun 只预检。替代 OPS 的 ops_copy / ops_move / ops_remove。",
    parameters: s({
      action: { type: "string", enum: ["copy", "move", "remove"], description: "要执行的操作" },
      paths: strArr("源路径数组（≤256）"),
      to: str("目标：copy/move 必填。多源时必须是已存在目录；单源时可给文件路径或目录"),
      overwrite: bool("目标已存在时覆盖，默认 false（拒绝）"),
      recursive: bool("目录 copy/move/remove 必须显式 true"),
      dryRun: bool("true 只预检不落盘"),
      followSymlinks: bool("跟随符号链接（默认否）"),
      cwd: str("工作目录"),
    }, ["action", "paths"]),
    output: OUTPUT,
    execute: (args) => pathopAction(args),
  },
  {
    name: "ultra_batch",
    description: "批量路径操作的计划与执行：action=plan 先预检全部项（源存在、目标冲突、保护路径、重复目标）并存成计划文件，action=resume + id 才真正执行，action=run 立即执行并跳过预检失败项。替代 OPS 的 ops_batch —— 差别是计划落盘在 .ops-ultra/batches 里，事后能查「当时为什么这么改」。",
    parameters: s({
      action: { type: "string", enum: ["plan", "run", "resume"], description: "plan 出计划 / run 立即执行 / resume 按计划执行" },
      operations: { type: "array", items: { type: "object", additionalProperties: true }, description: "操作数组（≤512），每项 {op:\"copy\"|\"move\"|\"remove\", path, to?}" },
      operationsRef: str("从 JSON 文件读 operations（省一次重复传参）"),
      id: str("resume 时的计划 id"),
      root: str("操作根目录，必须是绝对路径；省略则用 cwd"),
      protect: strArr("保护路径前缀（命中即拒），≤128"),
      overwrite: bool("允许覆盖"),
      recursive: bool("允许目录操作"),
      dryRun: bool("只预检（run 也可配合 dryRun 看结果）"),
      followSymlinks: bool("跟随符号链接"),
      cwd: str("工作目录"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => batchAction(args),
  },
  {
    name: "ultra_replace",
    description: "批量替换：字面量（默认，不用转义）或正则模式，单文件上限 32 MiB，编码保真（UTF-8/UTF-16 原编码回写；GB18030 默认拒写而不是悄悄改成 UTF-8），默认 dryRun 只预览。替代 OPS 的 ops_replace。",
    parameters: s({
      pattern: str("要替换的文本；regex:true 时是正则"),
      replacement: str("替换成什么，默认为空（删除）。正则模式支持 $1/$&"),
      regex: bool("true 用正则解释 pattern"),
      flags: str("正则标志，默认 g"),
      path: str("目录或单文件，默认当前目录"),
      glob: str("文件过滤，可给数组；例 src/**/*.js"),
      dryRun: bool("默认 true 只预览；传 false 才写盘"),
      maxReplacements: num("替换次数总上限，默认 2000，上限 100000"),
      maxFiles: num("最多扫描文件数，默认 20000"),
      includeHidden: bool("包含点文件"),
      includeIgnored: bool("包含 .git/node_modules 等默认跳过目录"),
      allowReencode: bool("允许把 GB18030 文件转成 UTF-8 写回"),
      cwd: str("工作目录"),
    }, ["pattern"]),
    output: OUTPUT,
    execute: (args) => replaceAction(args),
  },
  {
    name: "ultra_glob",
    description: "按 glob 找文件或目录：pattern 可给数组（支持 ! 排除、** 递归、{a,b} 展开），kind=directory 只列目录（含空目录，OPS 同语义），outputMode=details 带字节数与修改时间，sort 可按 path/modified/size，分页 offset/limit。替代 OPS 的 ops_glob。",
    parameters: s({
      pattern: { type: "array", items: { type: "string" }, description: "glob 数组，可含 ! 排除项；不含 / 的按文件名匹配" },
      path: str("搜索起点目录，默认当前目录"),
      outputMode: { type: "string", enum: ["paths", "details", "both"], description: "paths 只给路径 / details 带大小与时间" },
      sort: { type: "string", enum: ["path", "modified", "size"], description: "排序方式" },
      offset: num("从第几条开始，1-based"),
      limit: num("返回多少条，默认 200，上限 10000"),
      kind: { type: "string", enum: ["file", "directory", "all"], description: "要列什么：file 仅文件（默认）/ directory 仅目录（含空目录）/ all 两都列" },
      includeHidden: bool("包含点文件/点目录"),
      includeIgnored: bool("包含 node_modules 等默认跳过目录"),
      followSymlinks: bool("跟随符号链接"),
      cwd: str("工作目录"),
    }, ["pattern"]),
    output: OUTPUT,
    execute: (args) => globAction(args),
  },
  {
    name: "ultra_grep",
    description: "正则搜内容：outputMode 五档（files_with_matches / content / count / summary / definitions），definitions 只回声明行，content 可选前后文（contextBefore/After），exactTotal:false 时提前停并给 matchedLowerBound 下界与 scanComplete。替代 OPS 的 ops_grep。",
    parameters: s({
      pattern: str("正则（JS RegExp 语法）"),
      path: str("搜索起点，默认当前目录"),
      glob: { type: "array", items: { type: "string" }, description: "文件过滤数组，支持 ! 排除" },
      outputMode: { type: "string", enum: ["files_with_matches", "content", "count", "summary", "definitions"], description: "输出形态，默认 content" },
      regexFlags: str("正则标志，例 i、u、m"),
      contextBefore: num("命中行前文行数，默认 0，上限 50"),
      contextAfter: num("命中行后文行数，默认 0，上限 50"),
      exactTotal: bool("默认 true 精确总数；false 时提前停并给下界（快但不知道总量）"),
      offset: num("从第几个命中开始，1-based"),
      limit: num("返回多少条命中，默认 200，上限 10000"),
      maxFileBytes: num("单文件读取上限，默认 8MB"),
      maxFiles: num("最多扫多少文件，默认 20000"),
      includeHidden: bool("包含点文件"),
      includeIgnored: bool("包含 node_modules 等"),
      cwd: str("工作目录"),
    }, ["pattern"]),
    output: OUTPUT,
    execute: (args) => grepAction(args),
  },
  {
    name: "ultra_table",
    description: "表格直读：CSV/TSV/分号/竖线分隔，RFC4180 引号与字段内换行，分隔符自动探测，列选择与值裁剪，按行分页，自动探测编码（GBK 导出的 CSV 也能读）。替代 OPS 的 ops_read_table。xlsx/pptx/docx 仍用 ultra_doc。",
    parameters: s({
      path: str("表格文件路径"),
      text: str("直接给表格文本（与 path 二选一）"),
      delimiter: str("分隔符；省略或 auto 则自动探测"),
      header: bool("首行是否表头，默认 true（首行全是数字时自动按无表头处理）"),
      offset: num("从第几行数据开始，1-based，默认 1"),
      limit: num("返回多少行，默认 200，上限 5000"),
      columns: strArr("只取这些列（列名或 0 起的索引）"),
      maxCellChars: num("单元格最大字符数，默认 200"),
      cwd: str("工作目录"),
    }),
    output: OUTPUT,
    execute: (args) => tableAction(args),
  },
  {
    name: "ultra_sh",
    description: "命令执行与后台作业：action=run 跑命令或脚本（shell 可选 pwsh/powershell/cmd/bash），超时 1s–600s；大输出落盘 spill 并回「头尾 + 行数 + 全量路径」，stdout 是 JSON 时给结构化形状摘要；background:true 交后台，再用 list/logs/wait/kill 回收。替代 OPS 的 ops_bash。",
    parameters: s({
      action: { type: "string", enum: ["run", "list", "logs", "kill", "wait"], description: "run 执行 / list 列作业 / logs 增量取日志 / kill 杀进程树 / wait 等到退出" },
      shell: str("pwsh | powershell | cmd | bash | sh，默认按平台"),
      command: str("命令行"),
      script: str("脚本内容（多行优先用这个，落临时文件执行）"),
      cwd: str("工作目录"),
      env: { type: "object", additionalProperties: true, description: "追加环境变量" },
      timeoutMs: num("超时毫秒，默认 120000，上限 600000"),
      background: bool("true 放后台，返回 jobId"),
      jobId: str("list/logs/kill/wait 的作业 id"),
      offset: num("logs 的字节偏移，默认 0"),
      maxBytes: num("logs 单次最多取多少字节，默认 65536"),
      maxOutputBytes: num("内存里保留的输出上限，默认 524288"),
      inlineLimitBytes: num("返回值里 stdout 的字符上限，默认 65536"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => shAction(args),
  },
  {
    name: "ultra_result",
    description: "有界结果引用：put 把大结果存成引用（≤10000 项、≤10MB），page 按字节预算分页取回，release 删除，list/prune 管理过期。用于「一次读 30 个文件」或「4000 条命中」之后还要逐页看的情形。替代 OPS 的 ops_result。",
    parameters: s({
      action: { type: "string", enum: ["put", "page", "release", "list", "prune"], description: "put 存 / page 取 / release 删 / list 列 / prune 清过期" },
      id: str("结果 id（page/release 用）"),
      items: { description: "要存的数据（数组或对象）" },
      fields: strArr("只保留这些字段（≤32），省体积"),
      offset: num("page 从第几项开始，1-based"),
      limit: num("page 最多返回几项，默认 64（与 OPS 同默认值），上限 1000"),
      maxBytes: num("page 单次字节预算，默认 16384（与 OPS 同默认值与下限 512），上限 65536"),
      ttlMs: num("存活毫秒，默认 24h，上限 7 天"),
      cwd: str("工作目录"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => resultAction(args),
  },
  {
    name: "ultra_codec",
    description: "文本编解码：base64 / base64url / url / hex / uuid。encode 把字符串编码，decode 还原；uuid 只生成不改入。严格校验（base64 长度与字符集、hex 偶数长度），非法输入直接报错而不是静默丢字符。不读写文件、不联网。",
    parameters: s({
      action: { type: "string", enum: ["encode", "decode"], description: "encode 编码 / decode 解码" },
      format: { type: "string", enum: ["base64", "base64url", "url", "hex", "uuid"], description: "编解码格式" },
      input: str("要编码或解码的文本（uuid 不需要）"),
    }, ["action", "format"]),
    output: OUTPUT,
    execute: (args) => codec(args),
  },
];
