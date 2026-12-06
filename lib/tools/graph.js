// 模块依赖图：回答「改这个文件会影响谁」「有没有循环依赖」「哪个文件是枢纽」。
// 只做静态 import 提取，不执行代码；解析不了的外部包单独归类，不伪装成内部边。
import fs from "node:fs";
import path from "node:path";
import { currentBase, insideBase } from "../core/paths.js";

const MAX_FILE_BYTES = 1024 * 1024;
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
  const stack = [root];
  let truncated = false;
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (!langOf(full)) continue;
      if (files.length >= maxFiles) { truncated = true; break; }
      files.push(full);
    }
    if (truncated) break;
  }
  return { files, truncated };
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function extractJs(text) {
  const out = [];
  const push = (spec, index) => { if (spec) out.push({ spec: spec.trim(), line: lineOf(text, index) }); };
  const patterns = [
    /(?:^|[^.\w$])import\s+(?:[^'"\n]*?\s+from\s+)?["']([^"']+)["']/g,
    /(?:^|[^.\w$])export\s+(?:[^'"\n]*?\s+)?from\s+["']([^"']+)["']/g,
    /require\s*\(\s*["']([^"']+)["']\s*\)/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      push(m[1], m.index);
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
  }
  return out;
}

function extractPy(text) {
  const out = [];
  const fromRe = /^[ \t]*from\s+([.\w]+)\s+import\b/gm;
  let m;
  while ((m = fromRe.exec(text)) !== null) out.push({ spec: m[1], line: lineOf(text, m.index), kind: "from" });
  const importRe = /^[ \t]*import\s+([\w., \t]+)$/gm;
  while ((m = importRe.exec(text)) !== null) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name) out.push({ spec: name, line: lineOf(text, m.index), kind: "import" });
    }
  }
  return out;
}

function tryCandidates(cands) {
  for (const c of cands) {
    try {
      const st = fs.statSync(c);
      if (st.isFile()) return c;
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

function resolvePy(fromFile, spec) {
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
  let root = dir;
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(root, ".git")) || fs.existsSync(path.join(root, "package.json")) || fs.existsSync(path.join(root, "pyproject.toml"))) break;
    const up = path.dirname(root);
    if (up === root) break;
    root = up;
  }
  const rel = spec.replace(/\./g, path.sep);
  const hit = tryCandidates([path.join(root, rel + ".py"), path.join(root, rel, "__init__.py")]);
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

  for (const file of files) {
    let text;
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_FILE_BYTES) { skippedLarge += 1; continue; }
      text = fs.readFileSync(file, "utf8");
    } catch { continue; }
    const lang = langOf(file);
    const specs = lang === "js" ? extractJs(text) : extractPy(text);
    for (const s of specs) {
      const r = lang === "js" ? resolveJs(file, s.spec) : resolvePy(file, s.spec);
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
      } else {
        unresolvedTotal += 1;
        if (unresolved.length < MAX_UNRESOLVED) unresolved.push({ from: rel(file), specifier: s.spec, line: s.line, reason: r.reason });
      }
    }
  }
  return { edges, edgesTotal, edgesOverflow, external, unresolved, unresolvedTotal, skippedLarge, rel };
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

  const visit = (n, depth) => {
    if (cycles.length >= limit) return;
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
    if (cycles.length >= limit) break;
    if (color.get(n) === undefined) visit(n, 0);
    if (adj.get(n) && adj.get(n).length === 0) color.set(n, 2);
  }
  return { cycles, depthLimited: depthState.limited };
}

export function graphAction(params) {
  const p = params || {};
  const root = path.resolve(baseDir(p.cwd), String(p.path || "."));
  if (p.allowOutside !== true && !insideBase(root)) {
    return { ok: false, root, reason: "路径在工作区外：" + root + "；确需分析请显式传 allowOutside:true" };
  }
  let st;
  try { st = fs.statSync(root); } catch { return { ok: false, reason: "路径不存在：" + root }; }
  if (!st.isDirectory()) return { ok: false, reason: "path 必须是目录：" + root };

  const maxFiles = Math.min(20000, Math.max(1, Math.trunc(Number(p.limit) || 3000)));
  const { files, truncated } = collect(root, maxFiles);
  if (files.length === 0) return { ok: true, root, files: 0, edges: [], external: [], unresolved: [], cycles: [], note: "目录内没有 js/ts/py 源文件" };

  const { edges, edgesTotal, edgesOverflow, external, unresolved, unresolvedTotal, skippedLarge, rel } = buildGraph(files, root);
  const nodes = files.map(rel);

  const fanIn = new Map();
  const fanOut = new Map();
  for (const n of nodes) { fanIn.set(n, 0); fanOut.set(n, 0); }
  for (const e of edges) {
    fanIn.set(e.to, (fanIn.get(e.to) || 0) + 1);
    fanOut.set(e.from, (fanOut.get(e.from) || 0) + 1);
  }
  const top = (map, k) => Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, k).map(([file, count]) => ({ file, count }));

  const orphans = nodes.filter((n) => (fanIn.get(n) || 0) === 0 && !ENTRY_RE.test("/" + n));
  const cyc = p.cycles === false ? { cycles: [], depthLimited: false } : findCycles(nodes, edges, Math.min(20, Math.max(1, Math.trunc(Number(p.maxCycles) || 10))));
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
    depthLimited: cyc.depthLimited,
    skippedLarge,
    orphanCount: orphans.length,
    edges: edges.slice(0, edgeLimit),
    external: externals,
    unresolved: unresolved.slice(0, 50),
    cycles,
    orphans: orphans.slice(0, 50),
    topFanIn: top(fanIn, 10),
    topFanOut: top(fanOut, 10),
    note: [
      truncated ? "文件数达到 limit，依赖图可能不完整" : null,
      cyc.depthLimited ? "依赖链超过 12 层，深层的环可能没统计到" : null,
      skippedLarge ? skippedLarge + " 个文件超过 1MB 未参与分析" : null,
      edgesOverflow ? edgesOverflow + " 条边超出内存上限未保留" : null,
    ].filter(Boolean).join("；") || null,
  };
}
