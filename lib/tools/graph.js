// 模块依赖图：回答「改这个文件会影响谁」「有没有循环依赖」「哪个文件是枢纽」。
// 只做静态 import 提取，不执行代码；解析不了的外部包单独归类，不伪装成内部边。
import fs from "node:fs";
import path from "node:path";
import { currentBase, insideBase } from "../core/paths.js";

const MAX_FILE_BYTES = 1024 * 1024;
// 只限文件数时，几十万个空目录的树永远到不了上限，同步遍历照样把插件线程占满
const MAX_DIRS = 5000;
const MAX_EDGES = 20000;
const MAX_UNRESOLVED = 500;
const JS_EXTS = [".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"];
const PY_EXTS = [".py"];
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "target", ".next", ".nuxt", ".cache",
  "coverage", ".venv", "venv", "env", "__pycache__", ".ops-ultra", ".idea", ".gradle",
  ".terraform", ".svn", ".hg", "vendor", "obj", "bin", ".mypy_cache", ".pytest_cache",
]);

const ENTRY_RE = /(^|\/)(index|main|__init__|__main__)\.[a-z]+$|(^|\/)(vite|webpack|rollup|esbuild|tsup|jest|vitest|playwright|tailwind|postcss)\.config\.[a-z]+$|\.(test|spec)\.[a-z]+$/i;

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function langOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (JS_EXTS.includes(ext)) return "js";
  if (PY_EXTS.includes(ext)) return "py";
  return null;
}

function collect(root, maxFiles) {
  const files = [];
  const skippedDirs = [];
  const stack = [root];
  let truncatedBy = null;
  let dirsVisited = 0;
  while (stack.length) {
    if (dirsVisited >= MAX_DIRS) { truncatedBy = truncatedBy || "dirs"; break; }
    const dir = stack.pop();
    dirsVisited += 1;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      // 权限拒绝 / 路径过长 / 扫描中被删：静默跳过会让「依赖图完整」变成假话
      if (skippedDirs.length < 100) skippedDirs.push({ dir, code: String((e && e.code) || e) });
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (!langOf(full)) continue;
      if (files.length >= maxFiles) { truncatedBy = "files"; break; }
      files.push(full);
    }
    if (truncatedBy !== null) break;
  }
  return { files, truncated: truncatedBy !== null, truncatedBy, dirsVisited, skippedDirs };
}

// 行起点数组：一次扫描记下每个 \n 之后的 index。行号改二分查找——原实现每提取一条 import
// 就从文件头重数换行，1MB 文件 × 200 条 import 相当于两亿次字符扫描。
function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineOfIndexed(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

const BACKTICK = String.fromCharCode(96);

// 把注释与字符串内容等长替换成空格（换行原样保留），index 与原文一一对应，行号换算不受影响。
// 单遍状态机：注释连定界符一起抹掉；字符串只抹内容、保留引号——import/require 的正则仍能命中
// 真实语句的结构，而被注释掉、或只出现在字符串示例里的 import 不会再变成幽灵边。
// 已知局限（有意不处理，改之前先读）：
//  1) 不识别正则字面量：/import x from "y"/ 里的内容会被当代码；含 // 或 /* 的正则
//     （如 /a\/\/b/）可能被误判成注释，吞掉该行剩余内容。
//  2) JSX/HTML 文本里的引号（<div>Don't</div>）会被当作字符串开头；单/双引号字符串遇到
//     未转义换行即强制结束，把误判范围限制在一行内。
//  3) Python f-string 的表达式按普通字符串整体抹除，表达式内含同种引号时会提前收尾。
//  4) 模板字符串的 ${...} 内部按代码保留（其中若真有 import() 会照常提取）。
function stripCommentsAndStrings(source, lang) {
  const src = String(source);
  const n = src.length;
  const out = new Array(n);
  const py = lang === "py";
  const exprStack = [];            // 模板字符串 ${...} 的花括号嵌套深度（仅 JS）
  let mode = "code";               // code | line | block | single | double | template | triple
  let triple = "";                 // Python 三引号定界符
  let i = 0;

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];

    // 换行一律原样保留：行号靠 \n 的 index 计算，抹掉会让后面所有 line 错位。
    if (c === "\n") {
      out[i] = "\n";
      if (mode === "line" || mode === "single" || mode === "double") mode = "code";
      i += 1;
      continue;
    }

    if (mode === "line") { out[i] = " "; i += 1; continue; }

    if (mode === "block") {
      if (c === "*" && d === "/") { out[i] = " "; out[i + 1] = " "; i += 2; mode = "code"; continue; }
      out[i] = " "; i += 1; continue;
    }

    if (mode === "single" || mode === "double") {
      const quote = mode === "single" ? "'" : '"';
      if (c === "\\" && i + 1 < n) { out[i] = " "; out[i + 1] = src[i + 1] === "\n" ? "\n" : " "; i += 2; continue; }
      if (c === quote) { out[i] = quote; i += 1; mode = "code"; continue; }
      out[i] = " "; i += 1; continue;
    }

    if (mode === "triple") {
      if (c === "\\" && i + 1 < n) { out[i] = " "; out[i + 1] = src[i + 1] === "\n" ? "\n" : " "; i += 2; continue; }
      if (src.startsWith(triple, i)) {
        out[i] = triple[0]; out[i + 1] = triple[0]; out[i + 2] = triple[0];
        i += 3; mode = "code"; continue;
      }
      out[i] = " "; i += 1; continue;
    }

    if (mode === "template") {
      if (c === "\\" && i + 1 < n) { out[i] = " "; out[i + 1] = src[i + 1] === "\n" ? "\n" : " "; i += 2; continue; }
      if (c === BACKTICK) { out[i] = BACKTICK; i += 1; mode = "code"; continue; }
      if (c === "$" && d === "{") { out[i] = " "; out[i + 1] = " "; i += 2; exprStack.push(0); mode = "code"; continue; }
      out[i] = " "; i += 1; continue;
    }

    // mode === "code"
    if (!py && c === "/" && d === "/") { out[i] = " "; out[i + 1] = " "; i += 2; mode = "line"; continue; }
    if (!py && c === "/" && d === "*") { out[i] = " "; out[i + 1] = " "; i += 2; mode = "block"; continue; }
    if (py && c === "#") { out[i] = " "; i += 1; mode = "line"; continue; }
    if (c === "'" || c === '"') {
      if (py && src[i + 1] === c && src[i + 2] === c) {
        triple = c + c + c;
        out[i] = c; out[i + 1] = c; out[i + 2] = c;
        i += 3; mode = "triple"; continue;
      }
      out[i] = c; i += 1; mode = c === "'" ? "single" : "double"; continue;
    }
    if (!py && c === BACKTICK) { out[i] = BACKTICK; i += 1; mode = "template"; continue; }
    if (exprStack.length) {
      if (c === "{") {
        exprStack[exprStack.length - 1] += 1;
      } else if (c === "}") {
        if (exprStack[exprStack.length - 1] === 0) { exprStack.pop(); out[i] = " "; i += 1; mode = "template"; continue; }
        exprStack[exprStack.length - 1] -= 1;
      }
    }
    out[i] = c; i += 1; continue;
  }
  return out.join("");
}

function extractJs(text) {
  const out = [];
  const starts = buildLineStarts(text);
  // 先在「注释与字符串内容已抹成空格」的镜像上匹配：幽灵边在这一步消失，index 与原文一致。
  const stripped = stripCommentsAndStrings(text, "js");
  const patterns = [
    // 原来禁止换行：prettier 折行的 import {\n a,\n b\n} from "./x" 整条漏边，被引用的文件
    // 反而被报成孤儿。允许跨行但不许穿过 ; = ( 等语句分界符，避免吃掉下一条语句的字符串。
    /(?:^|[^.\w$])import\s+(?:[\w*{}\s,$]{0,400}?\bfrom\s+)?["']([^"']+)["']/g,
    /(?:^|[^.\w$])export\s+(?:[\w*{}\s,$]{0,400}?\bfrom\s+)?["']([^"']+)["']/g,
    // 补左边界：myrequire("./x")、loader.import("./x") 原来会凭空多出两条边
    /(?:^|[^.\w$])require\s*\(\s*["']([^"']+)["']\s*\)/g,
    /(?:^|[^.\w$])import\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  // 镜像里引号内容变成空格，spec 必须回原文同一区间再匹配一次才能拿到真实路径。
  const local = patterns.map((re) => new RegExp(re.source));
  for (let k = 0; k < patterns.length; k += 1) {
    const re = patterns[k];
    const once = local[k];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(stripped)) !== null) {
      if (m.index === re.lastIndex) re.lastIndex += 1;
      const hit = once.exec(text.slice(m.index, m.index + m[0].length));
      // 前缀分支会把换行/空白算进匹配，行号必须落在 import/export/require 关键字上，否则会差一行
      const kwAt = m[0].search(/\b(?:import|export|require)\b/);
      if (hit && hit[1]) out.push({ spec: hit[1].trim(), line: lineOfIndexed(starts, m.index + (kwAt > 0 ? kwAt : 0)) });
    }
  }
  return out;
}

// 从 from-import 的尾巴里取名字列表：去括号、去 as 别名，只留合法标识符。
function pyImportNames(body) {
  return String(body || "").replace(/[()]/g, " ").split(",")
    .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
    .filter((s) => /^[A-Za-z_]\w*$/.test(s));
}

function extractPy(text) {
  const out = [];
  const starts = buildLineStarts(text);
  // 首行 BOM 会让 ^[ \t]*from 失配，文件第一条 import 直接丢边；等长换成空格，行号不受影响
  const bomless = text.charCodeAt(0) === 0xfeff ? " " + text.slice(1) : text;
  // Python 同样先抹注释（#）与字符串（含三引号、docstring），docstring 里的 import 示例不再成边。
  const stripped = stripCommentsAndStrings(bomless, "py");
  const fromRe = /^[ \t]*from\s+([.\w]+)\s+import\s*([^\n]*)/gm;
  let m;
  while ((m = fromRe.exec(stripped)) !== null) {
    const mod = m[1];
    let body = (m[2] || "").replace(/#.*$/, "");
    // from . import (\n a, b \n) 这种括号跨行写法：把括号内内容补齐，最多向后看 400 字符。
    if (body.includes("(") && !body.includes(")")) {
      const close = stripped.indexOf(")", fromRe.lastIndex);
      if (close > fromRe.lastIndex && close - fromRe.lastIndex < 400) body += stripped.slice(fromRe.lastIndex, close);
    }
    if (/^\.+$/.test(mod)) {
      // from . import a, b：模块名只有点，点只是包锚点；真实依赖是名字列表里的子模块（.a / ..b）。
      // 原实现把整条语句解析成包自身（__init__.py），a.py 这条边完全丢失。
      for (const name of pyImportNames(body)) out.push({ spec: mod + name, line: lineOfIndexed(starts, m.index), kind: "from-name", optional: true });
      // 包初始化本身也是真实依赖（Python 会先导入包），保留一条点锚点边，与名字边并存。
      out.push({ spec: mod, line: lineOfIndexed(starts, m.index), kind: "from" });
      continue;
    }
    out.push({ spec: mod, line: lineOfIndexed(starts, m.index), kind: "from" });
  }
  const importRe = /^[ \t]*import\s+([\w., \t]+)$/gm;
  while ((m = importRe.exec(stripped)) !== null) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) out.push({ spec: name, line: lineOfIndexed(starts, m.index), kind: "import" });
    }
  }
  return out;
}

// Windows 文件系统大小写不敏感：statSync("./Utils") 会命中磁盘上的 `Utils.js`，返回的却是
// 候选拼串 "./Utils"。拿它当图节点键，真实文件就会被当成另一个节点：幽灵键 + 真实文件孤儿。
const realNameCache = new Map();
function realPathOf(abs) {
  const root = path.parse(abs).root;
  if (!root) return abs;
  let cur = root;
  for (const seg of abs.slice(root.length).split(path.sep).filter(Boolean)) {
    let entries = realNameCache.get(cur);
    if (!entries) {
      try { entries = fs.readdirSync(cur); } catch { return abs; }
      realNameCache.set(cur, entries);
    }
    const exact = entries.includes(seg) ? seg : entries.find((n) => n.toLowerCase() === seg.toLowerCase());
    if (!exact) return abs;
    cur = path.join(cur, exact);
  }
  return cur;
}

function tryCandidates(cands) {
  for (const c of cands) {
    try {
      const st = fs.statSync(c);
      if (st.isFile()) return realPathOf(c);
    } catch { /* 下一个候选 */ }
  }
  return null;
}

function resolveJs(fromFile, spec) {
  const dir = path.dirname(fromFile);
  const bare = spec.split("?")[0].split("#")[0];
  if (!bare.startsWith(".") && !path.isAbsolute(bare)) return { kind: "external", pkg: pkgOf(bare) };
  const target = path.resolve(dir, bare);
  const cands = [target];
  for (const ext of JS_EXTS) cands.push(target + ext);
  // TS 的 ESM 写法常带 .js 后缀却指向 .ts 源文件
  if (bare.endsWith(".js")) cands.push(target.slice(0, -3) + ".ts", target.slice(0, -3) + ".tsx");
  for (const ext of JS_EXTS) cands.push(path.join(target, "index" + ext));
  const hit = tryCandidates(cands);
  return hit ? { kind: "internal", file: hit } : { kind: "unresolved", reason: "相对路径找不到文件：" + bare };
}

const pyRootCache = new Map();
// 同一目录下几十条 import 会重复向上找根（每层 3 次 existsSync），缓存一次即可
function pyRootOf(dir) {
  const hit = pyRootCache.get(dir);
  if (hit !== undefined) return hit;
  let root = dir;
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(root, ".git")) || fs.existsSync(path.join(root, "package.json")) || fs.existsSync(path.join(root, "pyproject.toml"))) break;
    const up = path.dirname(root);
    if (up === root) break;
    root = up;
  }
  pyRootCache.set(dir, root);
  return root;
}

function resolvePy(fromFile, spec, scanRoot) {
  const dir = path.dirname(fromFile);
  if (spec.startsWith(".")) {
    const dots = spec.length - spec.replace(/^\.+/, "").length;
    const rest = spec.slice(dots).replace(/\./g, path.sep);
    let parent = dir;
    for (let i = 1; i < dots; i += 1) parent = path.dirname(parent);
    const target = rest ? path.join(parent, rest) : parent;
    const cands = [target + ".py", path.join(target, "__init__.py")];
    const hit = tryCandidates(cands);
    return hit ? { kind: "internal", file: hit } : { kind: "unresolved", reason: "相对导入找不到模块：" + spec };
  }
  // 绝对导入：只有在仓库根下真的存在同名模块时才算内部边
  const root = pyRootOf(dir);
  // 扫描根下的同名模块优先算内部：仓库里没有 .git/package.json 标记时，
  // 只靠标记找根会一路升到盘符根，把自家模块误判成第三方包。
  const rel = spec.replace(/\./g, path.sep);
  const cands = [];
  if (scanRoot && path.isAbsolute(scanRoot)) cands.push(path.join(scanRoot, rel + ".py"), path.join(scanRoot, rel, "__init__.py"));
  cands.push(path.join(root, rel + ".py"), path.join(root, rel, "__init__.py"));
  const hit = tryCandidates(cands);
  if (hit) return { kind: "internal", file: hit };
  return { kind: "external", pkg: spec.split(".")[0] };
}

function pkgOf(spec) {
  const clean = spec.split("?")[0].split("#")[0];
  const parts = clean.split("/");
  if (clean.startsWith("@") && parts.length >= 2) return parts[0] + "/" + parts[1];
  return parts[0];
}

function buildGraph(files, root) {
  const rel = (f) => path.relative(root, f).replace(/\\/g, "/");
  const edges = [];
  const external = new Map();
  const unresolved = [];
  let unresolvedTotal = 0;
  let edgesTotal = 0;
  let edgesOverflow = 0;
  let skippedLarge = 0;
  let readFailed = 0;
  const readFailedFiles = [];
  const readFailedSample = [];

  for (const file of files) {
    let text;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_FILE_BYTES) { skippedLarge += 1; continue; }
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      // 读失败的文件出边未知、入边也未必为 0：静默 continue 会把它误报成孤儿
      readFailed += 1;
      const name = rel(file);
      readFailedFiles.push(name);
      if (readFailedSample.length < 10) readFailedSample.push({ file: name, code: String((e && e.code) || e) });
      continue;
    }
    const lang = langOf(file);
    const specs = lang === "js" ? extractJs(text) : extractPy(text);
    for (const s of specs) {
      const r = lang === "js" ? resolveJs(file, s.spec) : resolvePy(file, s.spec, root);
      if (r.kind === "internal") {
        const relTarget = path.relative(root, r.file);
        if (relTarget === ".." || relTarget.startsWith(".." + path.sep) || path.isAbsolute(relTarget)) {
          unresolvedTotal += 1;
          if (unresolved.length < MAX_UNRESOLVED) unresolved.push({ from: rel(file), specifier: s.spec, line: s.line, reason: "解析到工作区外：" + r.file });
          continue;
        }
        edgesTotal += 1;
        if (edges.length < MAX_EDGES) edges.push({ from: rel(file), to: rel(r.file), specifier: s.spec, line: s.line });
        else edgesOverflow += 1;
      } else if (r.kind === "external") {
        external.set(r.pkg, (external.get(r.pkg) || 0) + 1);
      } else if (s.optional === true) {
        // from . import name：name 可能只是包内符号，已有点锚点边兜底，解析不到不算缺失模块
        continue;
      } else {
        unresolvedTotal += 1;
        if (unresolved.length < MAX_UNRESOLVED) unresolved.push({ from: rel(file), specifier: s.spec, line: s.line, reason: r.reason });
      }
    }
  }
  // >1MB 被跳过的文件仍是边的目标，但它不在 nodes 里：不清掉就会得到 fanIn 与 files 数对不上的悬挂节点
  const nodeSet = new Set(files.map(rel));
  const kept = edges.filter((e) => nodeSet.has(e.from) && nodeSet.has(e.to));
  const danglingEdges = edges.length - kept.length;
  return { edges: kept, edgesTotal: edgesTotal - danglingEdges, edgesOverflow, external, unresolved, unresolvedTotal, skippedLarge, readFailed, readFailedFiles, readFailedSample, danglingEdges, rel };
}

function findCycles(nodes, edges, limit) {
  const adj = new Map();
  for (const n of nodes) adj.set(n, []);
  for (const e of edges) {
    if (e.from !== e.to && adj.has(e.from)) adj.get(e.from).push(e.to);
  }
  const cycles = [];
  const seenKey = new Set();
  const color = new Map();
  const stack = [];
  const depthState = { limited: false };
  let limitReached = false;

  const visit = (n, depth) => {
    if (cycles.length >= limit) { limitReached = true; return; }
    if (depth > 12) { depthState.limited = true; return; }
    color.set(n, 1);
    stack.push(n);
    for (const next of adj.get(n) || []) {
      if (cycles.length >= limit) break;
      const c = color.get(next);
      if (c === 1) {
        const at = stack.indexOf(next);
        if (at >= 0) {
          const ring = stack.slice(at).concat(next);
          const key = ring.slice(0, -1).slice().sort().join("|");
          if (!seenKey.has(key)) {
            seenKey.add(key);
            cycles.push(ring);
          }
        }
      } else if (c === undefined) {
        visit(next, depth + 1);
      }
    }
    stack.pop();
    color.set(n, 2);
  };

  for (const n of nodes) {
    // 满了也继续扫：只要还有没访问过的节点，就说明「环数不止 limit 个」，不能报成全集
    if (cycles.length >= limit) { if (color.get(n) === undefined) limitReached = true; continue; }
    if (color.get(n) === undefined) visit(n, 0);
    if (adj.get(n) && adj.get(n).length === 0) color.set(n, 2);
  }
  return { cycles, depthLimited: depthState.limited, limitReached };
}

export function graphAction(params) {
  const p = params || {};
  // 目录内容可能在两次调用之间变化，缓存不能跨调用留
  realNameCache.clear();
  pyRootCache.clear();
  const root = path.resolve(baseDir(p.cwd), String(p.path || "."));
  if (p.allowOutside !== true && !insideBase(root)) {
    return { ok: false, root, reason: "路径在工作区外：" + root + "；确需分析请显式传 allowOutside:true" };
  }
  let st;
  try { st = fs.statSync(root); } catch { return { ok: false, reason: "路径不存在：" + root }; }
  if (!st.isDirectory()) return { ok: false, reason: "path 必须是目录：" + root };

  const maxFiles = Math.min(20000, Math.max(1, Math.trunc(Number(p.limit) || 3000)));
  const { files, truncated, truncatedBy, dirsVisited, skippedDirs } = collect(root, maxFiles);
  if (files.length === 0) {
    // 空目录也要把字段补齐：缺键会让下游读到 undefined，JSON 里直接消失
    return {
      ok: true, root, truncated, truncatedBy, dirsVisited,
      skippedDirs: skippedDirs.length, skippedSample: skippedDirs.slice(0, 5),
      files: 0, edgeCount: 0, edgesShown: 0, edgesOverflow: 0, danglingEdges: 0,
      externalCount: 0, unresolvedCount: 0, cycleCount: 0, cycleLimitReached: false,
      cycleLimit: 0, depthLimited: false, skippedLarge: 0, readFailedCount: 0, readFailedSample: [],
      orphanCount: 0, edges: [], external: [], unresolved: [], cycles: [], orphans: [],
      topFanIn: [], topFanOut: [],
      note: truncatedBy === "dirs" ? "目录数达到上限(" + MAX_DIRS + ")，未发现源文件" : "目录内没有 js/ts/py 源文件",
    };
  }

  const { edges, edgesTotal, edgesOverflow, external, unresolved, unresolvedTotal, skippedLarge, readFailed, readFailedFiles, readFailedSample, danglingEdges, rel } = buildGraph(files, root);
  const nodes = files.map(rel);

  const fanIn = new Map();
  const fanOut = new Map();
  for (const n of nodes) { fanIn.set(n, 0); fanOut.set(n, 0); }
  for (const e of edges) {
    fanIn.set(e.to, (fanIn.get(e.to) || 0) + 1);
    fanOut.set(e.from, (fanOut.get(e.from) || 0) + 1);
  }
  const top = (map, k) => Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, k).map(([file, count]) => ({ file, count }));

  // 读失败的文件出边未知，不能当孤儿报（否则「谁是死代码」的结论直接错）
  const readFailedSet = new Set(readFailedFiles);
  const orphans = nodes.filter((n) => (fanIn.get(n) || 0) === 0 && !ENTRY_RE.test("/" + n) && !readFailedSet.has(n));
  const cycleLimit = Math.min(20, Math.max(1, Math.trunc(Number(p.maxCycles) || 10)));
  const cyc = p.cycles === false ? { cycles: [], depthLimited: false, limitReached: false } : findCycles(nodes, edges, cycleLimit);
  const cycles = cyc.cycles;
  const externals = Array.from(external.entries()).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([pkg, count]) => ({ pkg, count }));

  const edgeLimit = Math.min(5000, Math.max(1, Math.trunc(Number(p.maxEdges) || 500)));
  return {
    ok: true,
    root,
    truncated,
    files: files.length,
    edgeCount: edgesTotal,
    edgesShown: Math.min(edges.length, edgeLimit),
    edgesOverflow,
    externalCount: external.size,
    unresolvedCount: unresolvedTotal,
    cycleCount: cycles.length,
    cycleLimitReached: cyc.limitReached,
    cycleLimit,
    depthLimited: cyc.depthLimited,
    skippedLarge,
    readFailedCount: readFailed,
    readFailedSample,
    danglingEdges,
    truncatedBy,
    dirsVisited,
    skippedDirs: skippedDirs.length,
    skippedSample: skippedDirs.slice(0, 5),
    orphanCount: orphans.length,
    edges: edges.slice(0, edgeLimit),
    external: externals,
    unresolved: unresolved.slice(0, 50),
    cycles,
    orphans: orphans.slice(0, 50),
    topFanIn: top(fanIn, 10),
    topFanOut: top(fanOut, 10),
    note: [
      truncatedBy === "dirs" ? "目录数达到上限(" + MAX_DIRS + ")，依赖图可能不完整" : truncated ? "文件数达到 limit，依赖图可能不完整" : null,
      skippedDirs.length ? skippedDirs.length + " 个目录无法读取，依赖图不完整" : null,
      readFailed ? readFailed + " 个文件读取失败，其依赖未知" : null,
      danglingEdges ? danglingEdges + " 条边的目标未参与分析（文件过大或读取失败）" : null,
      cyc.limitReached ? "环数达到 maxCycles(" + cycleLimit + ")，可能还有未列出的环" : null,
      cyc.depthLimited ? "依赖链超过 12 层，深层的环可能没统计到" : null,
      skippedLarge ? skippedLarge + " 个文件超过 1MB 未参与分析" : null,
      edgesOverflow ? edgesOverflow + " 条边超出内存上限未保留" : null,
    ].filter(Boolean).join("；") || null,
  };
}
