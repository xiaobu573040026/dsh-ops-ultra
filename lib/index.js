// dsh-ops-ultra —— 在 OPS 之上补齐「结构、语义、系统、治理」四类手脚。
import { structuredSearch, structuredRewrite } from "./tools/sense.js";
import { gitAction } from "./tools/git.js";
import { portList, portProbe, httpProbe } from "./tools/net.js";
import { capabilityReport } from "./core/caps.js";
import { withBase, currentBase } from "./core/paths.js";
import { dbAction, archiveAction, hashAction } from "./tools/data.js";
import { clipRead, clipWrite, notify, docExtract, ocrImage } from "./tools/desk.js";
import { lockAction, auditAction, withAudit } from "./tools/govern.js";
import { regexAction } from "./tools/regex.js";
import { structuredAction } from "./tools/structured.js";
import { procAction } from "./tools/proc.js";
import { watchAction } from "./tools/watch.js";
import { tlsAction } from "./tools/tls.js";
import { envAction } from "./tools/env.js";
import { encodingAction } from "./tools/encoding.js";
import { graphAction } from "./tools/graph.js";
import { testAction } from "./tools/test.js";
import { EXTRA_TOOLS } from "./tools/defs-extra.js";

// 宿主校验：output 必须同时声明 schema 与 render（presentationMeta 可选）。
// render 收到 (args, value)，返回 [{ type: "text", text }]。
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

export const TOOLS = [
  {
    name: "ultra_search",
    description: "结构化代码搜索：按 AST 节点匹配，而不是文本正则。能找正则做不到的形态，例如重复条件 $A && $A、未处理的空值、特定调用结构。装了 ast-grep 就用 AST，否则自动降级为 ripgrep 文本搜索并在结果里标注 structured=false。",
    parameters: s({
      pattern: str("ast-grep 模式。元变量：$A 匹配单个节点，$$$ARGS 匹配任意多个参数，$$$ 匹配任意语句。例：$A && $A"),
      language: str("语言：ts/tsx/js/jsx/py/go/rust/java/c/cpp。省略则按扩展名自动判断"),
      path: str("要搜索的目录或文件，默认当前工作目录"),
      glob: str("额外文件过滤，例：*.ts, !**/node_modules/**"),
      limit: num("最多返回多少条匹配，默认 60，上限 200"),
      cwd: str("命令工作目录"),
    }, ["pattern"]),
    output: OUTPUT,
    execute: (args) => structuredSearch(args),
  },
  {
    name: "ultra_rewrite",
    description: "结构化代码重写：按 AST 模式替换，默认只预览（dry-run），传 confirm:true 才落盘。适合批量删除调试语句、统一 API 调用形态、替换废弃写法。",
    parameters: s({
      pattern: str("ast-grep 匹配模式"),
      replacement: str("替换模板，可用 $A 引用捕获的节点。要删除匹配内容请留空并设 allowEmpty:true"),
      language: str("语言：ts/tsx/js/jsx/py/go/rust/java"),
      path: str("目标目录或文件，默认当前工作目录"),
      glob: str("文件过滤，例：src/**/*.ts"),
      confirm: bool("true 才真正写盘；默认 false 仅预览"),
      allowEmpty: bool("允许 replacement 为空（删除匹配）"),
      limit: num("预览返回条数，默认 40"),
      cwd: str("工作目录"),
    }, ["pattern"]),
    output: OUTPUT,
    execute: (args) => structuredRewrite(args),
  },
  {
    name: "ultra_git",
    description: "Git 语义操作：一次调用拿到 status/log/diff/blame/branch/show/conflict/stash/remote/tag 的结构化结果，省掉多轮 bash。合并冲突未解决时用 action=conflict 直接列出。",
    parameters: s({
      action: { type: "string", enum: ["status", "log", "diff", "blame", "branch", "show", "conflict", "stash", "remote", "tag"], description: "要执行的操作" },
      cwd: str("仓库路径，默认当前工作目录"),
      file: str("限定文件（diff/blame/show 使用）"),
      staged: bool("diff 是否看暂存区（--cached）"),
      limit: num("日志/分支条数，默认 30"),
      startLine: num("blame 起始行"),
      endLine: num("blame 结束行"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => gitAction(args),
  },
  {
    name: "ultra_http",
    description: "HTTP 探测：返回状态码、重定向目标、响应头与耗时。默认 HEAD，不拉正文；需要正文时 method:GET + readBody:true（最多 4KB 预览）。",
    parameters: s({
      url: str("完整 URL，必须带 http:// 或 https://"),
      method: { type: "string", enum: ["HEAD", "GET", "POST", "PUT", "DELETE", "OPTIONS"], description: "HTTP 方法，默认 HEAD" },
      timeoutMs: num("超时毫秒，默认 12000"),
      followRedirects: bool("是否自动跟随重定向，默认 false（返回 3xx 与 location）"),
      readBody: bool("GET 时是否读取正文预览"),
    }, ["url"]),
    output: OUTPUT,
    execute: (args) => httpProbe(args),
  },
  {
    name: "ultra_net",
    description: "本机网络视图：action=ports 列出监听端口与占用进程，action=probe 探测某个 host:port 是否能连通。用于排查端口占用、服务是否真的起来。",
    parameters: s({
      action: { type: "string", enum: ["ports", "probe"], description: "ports 列端口，probe 探连通" },
      filter: str("ports 模式下按端口号或地址过滤"),
      all: bool("ports 模式是否包含非 LISTENING 状态的连接"),
      host: str("probe 目标主机，默认 127.0.0.1"),
      port: num("probe 目标端口"),
      timeoutMs: num("probe 超时毫秒，默认 3000"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => (args.action === "probe" ? portProbe(args) : portList(args)),
  },
  {
    name: "ultra_doctor",
    description: "自检：列出本机可用的后端工具链（ast-grep/git/sqlite3/7z/tesseract/pandoc/ffmpeg 等）、缺失项与安装建议。装完新工具后调用一次即可刷新。",
    parameters: s({ force: bool("true 强制重新探测，忽略 60 秒缓存") }),
    output: OUTPUT,
    execute: async (args, _exec, svc) => {
      const report = await capabilityReport(args.force === true);
      const install = {
        sg: "npm i -g @ast-grep/cli",
        "ast-grep": "npm i -g @ast-grep/cli",
        rg: "winget install BurntSushi.ripgrep.MSVC",
        sqlite3: "winget install SQLite.SQLite",
        "7z": "winget install 7zip.7zip",
        tesseract: "winget install UB-Mannheim.TesseractOCR",
        pandoc: "winget install JohnMacFarlane.Pandoc",
        ffmpeg: "winget install Gyan.FFmpeg",
      };
      const missingAdvice = report.missing.map((k) => ({ key: k, install: install[k] || null })).filter((x) => x.install);
      // 预设 roster 只能从服务拿真值：list() 是 Remote 方法，cordis_inspect_query 只给签名。
      // 取不到服务就如实报 null —— 不能把「读不到」伪装成「没有预设」。
      let presets = null;
      let compositions = null;
      let brokenRows = null;
      let liveCompositions = null;
      let inventory = null;
      try {
        const registry = svc && typeof svc.get === "function" ? svc.get("agentPresets") : undefined;
        if (registry && typeof registry.list === "function") {
          const list = await registry.list();
          // 只回 id/name/order 等于没测：UI 到底按哪个字段过滤看不出来。
          // 这里把每个 preset 的全部键与值摘要打出来（对象只给键名，避免体积失控）。
          const describe = (v) => {
            if (v === null || v === undefined) return null;
            if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
            if (Array.isArray(v)) return { type: "array", length: v.length };
            if (typeof v === "object") return { type: "object", keys: Object.keys(v) };
            return String(v);
          };
          presets = Array.isArray(list)
            ? list.map((p) => {
                const keys = p && typeof p === "object" ? Object.keys(p) : [];
                const fields = {};
                for (const k of keys) fields[k] = describe(p[k]);
                return { id: p?.id ?? null, name: p?.name ?? null, order: p?.order ?? null, keys, fields };
              })
            : null;
          // roster 只告诉“能不能用”，compositionInventory 才告诉“卡在哪”。
          if (registry && typeof registry.compositionInventory === "function") {
            try {
              const inv = await registry.compositionInventory();
              compositions = Array.isArray(inv)
                ? inv.map((c) => {
                    const keys = c && typeof c === "object" ? Object.keys(c) : [];
                    const fields = {};
                    for (const k of keys) fields[k] = describe(c[k]);
                    // broken 只给一行结论；要判断「卡在哪个子插件」必须看每个 row 的
                    // fiberState。pending 说明该服务从未就绪，active 才是真的跑起来了。
                    // 这里只保留「有 fiberState 但不是 active(2)」的行，否则 126 行噪音会
                    // 把真正卡住的那一行淹掉；disabled 行(fiberState=null)也不进来。
                    const rows = Array.isArray(c?.rows)
                      ? c.rows
                          .map((r) => ({
                            name: String(r?.moduleName ?? r?.entryId ?? "?").replace("@deepseek-ai/", ""),
                            enabled: r?.enabled ?? null,
                            fiberState: r?.fiberState ?? null,
                          }))
                          .filter((r) => r.fiberState !== null && r.fiberState !== 2)
                      : null;
                    return { keys, fields, rows };
                  })
                : null;
              // broken 的 composition 单独把 rows 全量摊开：只回一行结论看不出
              // 是哪个子插件卡住、卡在 pending 还是从未注册。
              const brokenComp = Array.isArray(inv) ? inv.find((c) => c && typeof c.broken === "string") : null;
              brokenRows =
                brokenComp && Array.isArray(brokenComp.rows)
                  ? brokenComp.rows.map((r) => ({
                      name: String(r?.moduleName ?? r?.entryId ?? "?").replace("@deepseek-ai/", ""),
                      enabled: r?.enabled ?? null,
                      fiberState: r?.fiberState ?? null,
                    }))
                  : null;
            } catch (error) {
              compositions = { error: String(error?.message ?? error) };
            }
          }
          // compositionInventory 是启动快照；inspectCompositions 带 ctx 实时重算。
          // 两者对比能区分「真的断」与「启动时序残留」。
          if (registry && typeof registry.inspectCompositions === "function") {
            try {
              const live = await registry.inspectCompositions(svc);
              liveCompositions = Array.isArray(live)
                ? live.map((c) => {
                    const keys = c && typeof c === "object" ? Object.keys(c) : [];
                    const fields = {};
                    for (const k of keys) fields[k] = describe(c[k]);
                    return { keys, fields };
                  })
                : null;
            } catch (error) {
              liveCompositions = { error: String(error?.message ?? error) };
            }
            if (registry && typeof registry.readDocument === "function") {
              const docs = [];
              const listNow = Array.isArray(presets) ? presets : [];
              for (const p of listNow) {
                try {
                  const doc = await registry.readDocument(p.id);
                  const content = String(doc?.content ?? "");
                  docs.push({
                    id: p.id,
                    name: doc?.name ?? null,
                    bytes: content.length,
                    content: content.slice(0, 120),
                  });
                } catch (error) {
                  docs.push({ id: p.id, error: String(error?.message ?? error) });
                }
              }
              inventory = { documents: docs };
            }
          }
        } else {
          presets = { error: "agentPresets 服务未在工具作用域暴露" };
        }
      } catch (e) {
        presets = { error: String((e && e.message) || e) };
      }
      return { ok: true, baseDir: currentBase(), ...report, missingAdvice, presets, compositions, brokenRows, liveCompositions, inventory };
    },
  },
  {
    name: "ultra_db",
    description: "SQLite 直连：tables 列表、schema 看列、query 只读 SQL、exec 写入（需 confirm）。走 Node 内置 node:sqlite，不用装 CLI。",
    parameters: s({
      action: { type: "string", enum: ["query", "tables", "schema", "exec"], description: "操作类型" },
      db: str("数据库文件路径"),
      table: str("schema 模式的表名"),
      sql: str("要执行的 SQL"),
      limit: num("query 行数上限，默认 200"),
      allowWrite: bool("query 允许写语句"),
      confirm: bool("exec 必须 true"),
      cwd: str("基准目录"),
    }, ["action", "db"]),
    output: OUTPUT,
    execute: withAudit("ultra_db", (args) => dbAction(args)),
  },
  {
    name: "ultra_archive",
    description: "归档操作：list 列成员、extract 解压（默认拦 zip-slip 越界）、create 打包。用系统自带 tar，无需 7zip。",
    parameters: s({
      action: { type: "string", enum: ["list", "extract", "create"], description: "操作类型" },
      file: str("归档路径"),
      dest: str("解压目标目录"),
      from: str("打包根目录"),
      out: str("输出归档路径"),
      limit: num("成员条数上限，默认 200"),
      confirm: bool("create 必须 true"),
      allowTraversal: bool("允许越界解压"),
      cwd: str("基准目录"),
    }, ["action"]),
    output: OUTPUT,
    execute: withAudit("ultra_archive", (args) => archiveAction(args)),
  },
  {
    name: "ultra_hash",
    description: "哈希校验：对文件或字符串算 md5/sha1/sha256/sha512，返回十六进制摘要与字节数。",
    parameters: s({
      file: str("文件路径"),
      text: str("直接哈希的字符串"),
      algo: { type: "string", enum: ["md5", "sha1", "sha256", "sha512"], description: "算法，默认 sha256" },
      cwd: str("基准目录"),
    }),
    output: OUTPUT,
    execute: (args) => hashAction(args),
  },

  {
    name: "ultra_clip",
    description: "系统剪贴板读写：read 取文本（带长度与截断标记），write 写入文本。中文走 UTF-8 base64 通道，不受代码页影响。",
    parameters: s({
      action: { type: "string", enum: ["read", "write"], description: "读或写" },
      text: str("write 时写入的文本"),
      limit: num("read 字符上限，默认 20000"),
    }, ["action"]),
    output: OUTPUT,
    execute: withAudit("ultra_clip", (args) => (args.action === "write" ? clipWrite(args) : clipRead(args))),
  },
  {
    name: "ultra_notify",
    description: "弹一条 Windows 系统通知（气泡），用于长任务结束提醒。需要桌面会话。",
    parameters: s({
      title: str("标题，最多 64 字"),
      message: str("正文，最多 512 字"),
    }, ["message"]),
    output: OUTPUT,
    execute: (args) => notify(args),
  },
  {
    name: "ultra_doc",
    description: "抽取 Office 与 PDF 文本：docx 段落表格、xlsx 单元格、pptx 幻灯片、pdf 每页。依赖本机 python 与对应包，缺失时返回 pip 命令。",
    parameters: s({
      file: str("文档路径"),
      cwd: str("基准目录"),
    }, ["file"]),
    output: OUTPUT,
    execute: withAudit("ultra_doc", (args) => docExtract(args)),
  },
  {
    name: "ultra_ocr",
    description: "图片文字识别：调用本机 tesseract，默认中英双语。未安装时返回各平台安装命令。",
    parameters: s({
      file: str("图片路径"),
      lang: str("识别语言，默认 chi_sim+eng"),
      cwd: str("基准目录"),
    }, ["file"]),
    output: OUTPUT,
    execute: (args) => ocrImage(args),
  },
  {
    name: "ultra_lock",
    description: "文件级写者锁：多个工具在改同一文件前先登记，避免互相覆盖。锁只在自愿遵守者之间有效，不能阻止不查锁的写入方。",
    parameters: s({
      action: { type: "string", enum: ["acquire", "release", "status", "list"], description: "操作类型" },
      path: str("要锁定的文件或目录"),
      owner: str("持有者标识"),
      ttlSec: num("锁有效期秒，默认 600"),
      force: bool("强制解除他人锁"),
      cwd: str("项目根，锁写在 <cwd>/.ops-ultra/locks/"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => lockAction(args),
  },
  {
    name: "ultra_audit",
    description: "操作审计：查询本插件写操作的 JSONL 记录（时间/工具/动作/路径/结果/耗时），可按工具或路径过滤。",
    parameters: s({
      action: { type: "string", enum: ["query", "record"], description: "query 查询，record 手工补记" },
      tool: str("按工具名过滤"),
      path: str("按路径子串过滤"),
      limit: num("最近多少条，默认 50"),
      confirm: bool("record 需 true"),
      cwd: str("项目根"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => auditAction(args),
  },
  {
    name: "ultra_regex",
    description: "跨文件正则搜索与替换：比精确文本替换强，比 AST 重写轻。默认只预览（命中位置 + 首处前后对照），confirm:true 才落盘；写盘走临时文件 + rename，不会因异常把文件写空。自动跳过 .git/node_modules/dist 与二进制、超过 2MB 的文件。",
    parameters: s({
      pattern: str("正则表达式正文（不要斜杠包裹）。零宽匹配会被跳过以避免死循环"),
      flags: str("正则标志，默认 g；可加 i/m/s/u"),
      replacement: str("替换模板，支持 $1 / $& / $<name>。留空等于删除，必须同时传 allowEmpty:true"),
      path: str("要搜索的目录或文件，默认当前工作目录"),
      glob: str("文件过滤，例：*.ts 或 src/**/*.js"),
      confirm: bool("true 才真正写盘；默认 false 只预览"),
      allowEmpty: bool("允许空替换（即删除匹配内容）"),
      limit: num("最多返回多少条命中，默认 200，上限 2000"),
      maxFiles: num("最多扫描多少文件，默认 3000"),
      cwd: str("基准目录"),
    }, ["pattern"]),
    output: OUTPUT,
    execute: withAudit("ultra_regex", (args) => regexAction(args)),
  },
  {
    name: "ultra_json",
    description: "结构化数据查询与转换：JSON / YAML / CSV 用点路径取值（a.b[0].c、[*] 通配），列键、校验语法、改值（需 confirm）、格式互转。YAML 走本机 python 的 PyYAML，缺失时给出安装命令。比把整个文件读进来省上下文。",
    parameters: s({
      action: { type: "string", enum: ["get", "keys", "validate", "set", "convert"], description: "get 取值 / keys 列键 / validate 校验 / set 改值 / convert 转格式" },
      file: str("文件路径（扩展名决定解析器：.json .yaml .yml .csv .tsv）"),
      pointer: str("路径表达式，例：a.b[0].c 或 [2].name 或 list[*].id"),
      value: str("set 时写入的值；是 JSON 字面量则按 JSON 解析，否则当字符串"),
      to: { type: "string", enum: ["json", "yaml", "csv"], description: "convert 的目标格式" },
      out: str("convert 的输出文件；不给则只返回内容预览"),
      confirm: bool("set 会改文件，必须 true"),
      cwd: str("基准目录"),
    }, ["action", "file"]),
    output: OUTPUT,
    execute: withAudit("ultra_json", (args) => structuredAction(args)),
  },
  {
    name: "ultra_proc",
    description: "进程与端口占用者：list/find 列进程（按内存排序）、tree 看进程树、port 查某端口被谁占、kill 终止进程（需 confirm，受保护进程会拒绝）。Windows 走 PowerShell，Linux 走 ps。",
    parameters: s({
      action: { type: "string", enum: ["list", "find", "tree", "port", "kill"], description: "操作类型" },
      name: str("按进程名过滤（子串，忽略大小写，可省略 .exe）"),
      cmdline: str("按命令行子串过滤（会让查询走完整 CIM，较慢但能看到参数）"),
      pid: num("tree 的根进程 / kill 的目标进程"),
      port: num("port 模式要查的端口"),
      limit: num("返回条数上限，默认 60，最大 500"),
      confirm: bool("kill 必须 true"),
      tree: bool("kill 时一并终止子进程（taskkill /T）"),
      cwd: str("基准目录"),
    }, ["action"]),
    output: OUTPUT,
    execute: withAudit("ultra_proc", (args) => procAction(args)),
  },
  {
    name: "ultra_watch",
    description: "文件变更监听：在指定窗口期内收集 fs.watch 事件（谁被改、什么类型、何时），到点返回。用于「改完代码等构建产出」这类场景，不留后台进程。",
    parameters: s({
      path: str("要监听的目录或文件，默认当前工作目录"),
      durationMs: num("监听窗口毫秒，默认 5000，范围 500-120000"),
      recursive: bool("是否递归子目录，默认 true（Windows 支持；不支持时自动降级并在 failures 里说明）"),
      filter: str("只保留匹配该正则的相对文件名"),
      stopOnFirst: bool("收到第一个事件就提前返回"),
      cwd: str("基准目录"),
    }),
    output: OUTPUT,
    execute: (args) => watchAction(args),
  },
  {
    name: "ultra_tls",
    description: "证书与 DNS：cert 查 TLS 证书的 CN/签发者/有效期/剩余天数/SAN/证书链/协议版本，dns 解析 A/AAAA/MX/TXT/CNAME。证书检查不做信任校验，但会如实返回 authorized。",
    parameters: s({
      action: { type: "string", enum: ["cert", "dns"], description: "cert 查证书，dns 查解析记录" },
      host: str("域名，不要带协议前缀"),
      port: num("cert 模式端口，默认 443"),
      timeoutMs: num("连接超时毫秒，默认 8000"),
    }, ["action", "host"]),
    output: OUTPUT,
    execute: (args) => tlsAction(args),
  },
  {
    name: "ultra_env",
    description: "环境与 PATH 诊断：逐条列出 PATH 目录是否存在、里面有多少可执行文件，按名字在 PATH 里定位命令的绝对路径，并报告关键环境变量、家目录、临时目录与磁盘余量。用来回答「为什么这个进程找不到某条命令」。",
    parameters: s({
      probe: { type: "array", items: { type: "string" }, description: "要定位的命令名列表，默认 [node, git, rg]" },
      limit: num("最多返回多少条 PATH 目录，默认 80"),
    }),
    output: OUTPUT,
    execute: (args) => envAction(args),
  },
  {
    name: "ultra_encoding",
    description: "文件编码与行尾：探测 BOM、编码（utf8/utf16le/utf16be/non-utf8/binary）、换行（crlf/lf/cr/mixed）与行数并汇总；convert 可把单个文件统一成 lf 或 crlf、在 utf8 与 utf16le 间转换，默认只预览，confirm 才写盘并留备份。用于排查 CRLF 污染、JSON 带 BOM 解析失败、GBK 文件被按 UTF-8 写坏。",
    parameters: s({
      action: { type: "string", enum: ["inspect", "convert"], description: "inspect 只探测，convert 改写单个文件" },
      path: str("文件或目录，默认当前工作目录"),
      to: { type: "string", enum: ["lf", "crlf"], description: "convert 的目标换行" },
      encoding: { type: "string", enum: ["utf8", "utf16le"], description: "convert 的目标编码" },
      confirm: bool("convert 必须 true 才写盘"),
      backup: bool("convert 前是否备份，默认 true"),
      mixedOnly: bool("inspect 只返回换行混合的文件"),
      show: num("inspect 返回的文件明细条数，默认 50"),
      limit: num("inspect 最多扫描多少文件，默认 2000"),
      cwd: str("基准目录"),
    }, ["action"]),
    output: OUTPUT,
    execute: (args) => encodingAction(args),
  },
  {
    name: "ultra_graph",
    description: "模块依赖图：静态提取 JS/TS/Python 的 import/require/from 关系，解析成仓库内文件之间的边，识别循环依赖、无人引用的孤儿文件、被引用最多的枢纽文件，以及按包统计的外部依赖。只读源码，不执行、不装依赖。",
    parameters: s({
      path: str("要分析的目录，默认当前工作目录"),
      limit: num("最多扫描多少源文件，默认 3000"),
      cycles: bool("是否检测循环依赖，默认 true"),
      maxCycles: num("最多返回几个环，默认 10"),
      maxEdges: num("最多返回多少条边明细，默认 500"),
      cwd: str("基准目录"),
    }),
    output: OUTPUT,
    execute: (args) => graphAction(args),
  },
  {
    name: "ultra_test",
    description: "跑测试或构建，把几万行日志压成结论：认得出 node --test / jest / vitest / pytest / cargo test / go test 的汇总行与失败详情，返回「共几个、过几个、挂几个」以及每个失败用例的文件、行号、报错首行。不传 command 时按仓库标记文件自动选命令。用于「测试挂了但输出太长看不完」。",
    parameters: s({
      command: str("要执行的命令，例如 npm test 或 python -m pytest -q；省略则自动探测"),
      cwd: str("在哪个目录跑，默认工作区根"),
      timeoutMs: num("超时毫秒，默认 120000，上限 600000"),
    }),
    output: OUTPUT,
    execute: (args) => testAction(args),
  },

];

// 注册失败必须可见：try/catch 会把「一个工具都没注册上」变成静默失败。
// 宿主对每个工具强制校验 output 必须同时声明 schema 与 render。
function diag(line) {
  try { console.error("[ops-ultra] " + line); } catch { /* ignore */ }
}

// 基准目录：插件进程的 cwd 是 DSH profile 目录，不是用户的工作区，
// 因此每次调用都向宿主取真实目录（用户 cd 过的目录优先，其次工作区根）。
export function resolveBase(ctx, exec) {
  const session = exec && exec.agent && exec.agent.session;
  if (session) {
    try {
      const wd = typeof ctx?.get === "function" ? ctx.get("workingDirectory") : undefined;
      if (wd && typeof wd.get === "function") {
        const dir = wd.get(session);
        if (typeof dir === "string" && dir !== "") return dir;
      }
    } catch { /* 服务未就绪就试下一个来源 */ }
    try {
      const policy = typeof ctx?.get === "function" ? ctx.get("sandboxPolicy") : undefined;
      if (policy && typeof policy.resolve === "function") {
        const resolved = policy.resolve({ session });
        if (resolved && typeof resolved.workspaceRoot === "string" && resolved.workspaceRoot !== "") return resolved.workspaceRoot;
      }
    } catch { /* 同上 */ }
  }
  return process.cwd();
}

// 覆盖 OPS 能力面的 12 个工具（write/files/stat/diff/pathop/batch/replace/glob/grep/table/sh/result）
TOOLS.push(...EXTRA_TOOLS);

// 会改动磁盘的工具：基准目录若解析到了 DSH profile 里，宁可拒绝也不误改插件自身文件。
const WRITE_TOOL_NAMES = new Set([
  "ultra_rewrite", "ultra_regex", "ultra_encoding", "ultra_db",
  "ultra_archive", "ultra_json", "ultra_doc", "ultra_lock",
  "ultra_write", "ultra_pathop", "ultra_batch", "ultra_replace", "ultra_sh", "ultra_result",
]);
const PROFILE_DIR_RE = /[\\/]\.dsh[\\/]profiles[\\/]/;

// 执行兜底：工具内部任何未捕获异常都会让宿主只看到「tool threw」，调用方拿不到可行动的信息。
export function safeTool(tool, scoped, ctx) {
  const fn = tool.execute;
  if (typeof fn !== "function") return tool;
  // workingDirectory / sandboxPolicy 这类服务可能只挂在 scoped 容器上，
  // 只试根 ctx 会恒为 undefined，所有工具的相对路径就静默退回进程 cwd。
  const serviceCtx = {
    get(key) {
      try {
        const v = typeof scoped?.get === "function" ? scoped.get(key) : undefined;
        if (v !== undefined && v !== null) return v;
      } catch { /* 继续试根 ctx */ }
      try { return typeof ctx?.get === "function" ? ctx.get(key) : undefined; } catch { return undefined; }
    },
  };
  return {
    ...tool,
    execute: async (args, ...rest) => {
      let base = process.cwd();
      try { base = resolveBase(serviceCtx, rest[0]); } catch { /* 取不到就用进程 cwd */ }
      if (PROFILE_DIR_RE.test(base) && WRITE_TOOL_NAMES.has(tool.name)) {
        return {
          ok: false,
          tool: tool.name,
          reason: "工作区基准解析到了 DSH profile 目录（" + base + "），拒绝执行写操作 —— 否则会改到插件自身文件。请确认宿主已注入工作区根。",
          baseDir: base,
        };
      }
      try {
        const out = await withBase(base, () => fn(args, ...rest, serviceCtx));
        // 返回 undefined 会被宿主判成「not lossless JSON」，这里明确兜底
        return out === undefined ? { ok: true } : out;
      } catch (e) {
        const msg = String((e && e.message) || e);
        diag("execute threw " + tool.name + ": " + msg);
        // 「工具内部抛错」与「业务性失败」必须可区分：带上 error.code 与栈顶三帧
        const stackTop = String((e && e.stack) || "").split("\n").slice(1, 4).map((s) => s.trim()).join(" | ");
        return {
          ok: false,
          tool: tool.name,
          reason: msg,
          errorCode: (e && e.code) || null,
          stackTop: stackTop || null,
          baseDir: base,
        };
      }
    },
  };
}

export function apply(ctx) {
  if (typeof ctx?.inject !== "function") { diag("宿主没有 ctx.inject，无法注册工具"); return; }
  try {
    ctx.inject(["tools"], (scoped) => {
      if (typeof scoped?.tools?.register !== "function") {
        diag("scoped.tools.register 不可用，scoped keys=" + (scoped ? Object.keys(scoped).join(",") : "null"));
        return;
      }
      let fail = 0;
      for (const tool of TOOLS) {
        try { scoped.tools.register(safeTool(tool, scoped, ctx)); } catch (e) { fail++; diag("register fail " + tool.name + ": " + (e?.message ?? e)); }
      }
      if (fail > 0) diag("注册失败 " + fail + "/" + TOOLS.length + " 个工具，工具将不可见");
    });
  } catch (e) { diag("inject threw: " + (e?.message ?? e)); }
}

export default { name: "dsh-ops-ultra", apply };