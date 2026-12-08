// 结构化搜索与重写：ast-grep 优先，ripgrep 降级但明确标注不是结构化。
import path from "node:path";
import { run, resolveCommand, hasCommand } from "../core/exec.js";
import { currentBase } from "../core/paths.js";

const MAX_MATCHES = 200;

// ast-grep 语言名 → ripgrep --type 值。降级路径必须尊重 language/glob，
// 否则用户以为限定了范围，实际整棵树都被扫（旧实现的静默忽略）。
const RG_TYPES = {
  js: "js", javascript: "js", jsx: "jsx", ts: "ts", typescript: "ts", tsx: "tsx",
  py: "py", python: "py", go: "go", rust: "rust", rs: "rust", java: "java",
  c: "c", cpp: "cpp", "c++": "cpp", cs: "cs", csharp: "cs", rb: "rb", ruby: "rb",
  php: "php", kotlin: "kotlin", swift: "swift", scala: "scala", lua: "lua",
  yaml: "yaml", yml: "yaml", json: "json", html: "html", css: "css",
};

function toInt(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function summarize(stdout, limit) {
  const lines = String(stdout || "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  return { matchCount: lines.length, matches: lines.slice(0, limit), truncated: lines.length > limit };
}

/** 解析器先找 ast-grep（新名），再退到 sg（旧名）。
 * 返回**绝对路径**而不是裸名：Windows 上 npm 全局装的 `ast-grep` 是无扩展名的 bash shim，
 * 裸名 spawn 会 ENOENT；拿到 `...\ast-grep.cmd` 后 needsCmdShell 只看扩展名就走 cmd.exe。 */
async function astGrepBin() {
  return (await resolveCommand("ast-grep")) ?? (await resolveCommand("sg")) ?? null;
}

/** 执行用的是绝对路径，对外报告的 backend 必须是语义名（ast-grep / sg），
 * 不能是 C:\Users\...\ast-grep.cmd —— 否则调用方无法用 backend 判分支。 */
function backendName(bin) {
  return path.basename(String(bin)).replace(/\.(cmd|bat|exe|com)$/i, "");
}

/** 结构化搜索：按 AST 节点匹配，正则做不到的形态（重复条件、跨节点结构）在这里。 */
export async function structuredSearch(params = {}) {
  const pattern = String(params.pattern || "").trim();
  if (!pattern) return { ok: false, reason: "缺少 pattern", hint: "示例：$A && $A（找重复条件）、console.log($$$)（找调试日志）" };
  const language = String(params.language || "").trim();
  const base = params.cwd ? String(params.cwd) : currentBase();
  const target = path.resolve(base, String(params.path || ".").trim());
  const limit = toInt(params.limit, 60, 1, MAX_MATCHES);
  const bin = await astGrepBin();

  if (bin) {
    const args = ["run", "-p", pattern];
    if (language) args.push("--lang", language);
    if (params.glob) args.push("--globs", String(params.glob));
    args.push(target);
    const r = await run(bin, args, { timeoutMs: 60000, cwd: params.cwd });
    const noMatch = r.exitCode === 1 && !String(r.stderr || "").trim();
    if (r.ok || noMatch) {
      const s = summarize(r.stdout, limit);
      return { ok: true, backend: backendName(bin), structured: true, pattern, language: language || null, path: target, ...s };
    }
    return {
      ok: false, backend: backendName(bin), reason: "结构化搜索执行失败",
      detail: (r.stderr || r.error || "").slice(0, 1200),
      hint: "常见原因：pattern 不是合法节点（调用写 $A.fn($$$ARGS）、语句写完整形态）；指定了 --lang 时只会扫该语言的扩展名（.js 请用 js，不要用 ts）。",
    };
  }

  if (await hasCommand("rg")) {
    const args = ["--line-number", "--no-heading", "--color", "never", "-m", String(limit)];
    let rgType = null;
    if (language) {
      rgType = RG_TYPES[language.toLowerCase()] || null;
      if (rgType) args.push("--type", rgType);
    }
    if (params.glob) args.push("--glob", String(params.glob));
    args.push("--", pattern, target);
    const r = await run("rg", args, { timeoutMs: 60000, cwd: params.cwd });
    if (r.ok || r.exitCode === 1) {
      const s = summarize(r.stdout, limit);
      const notes = ["本机没装 ast-grep，已降级为文本正则匹配：结果可能包含注释与字符串里的误报。"];
      if (language && !rgType) notes.push("language=" + language + " 在 ripgrep 里没有对应类型，本次只按 glob/扩展名过滤。");
      return { ok: true, backend: "ripgrep", structured: false, pattern, language: language || null, rgType, path: target, ...s, note: notes.join(" ") };
    }
    return { ok: false, backend: "ripgrep", reason: "ripgrep 执行失败", detail: (r.stderr || r.error || "").slice(0, 800) };
  }

  return { ok: false, backend: "none", reason: "既没有 ast-grep 也没有 ripgrep", hint: "npm i -g @ast-grep/cli" };
}

/** 结构化重写：默认只预览，confirm=true 才落盘。 */
export async function structuredRewrite(params = {}) {
  const pattern = String(params.pattern || "").trim();
  const replacement = String(params.replacement ?? "");
  if (!pattern) return { ok: false, reason: "缺少 pattern" };
  if (!replacement && params.allowEmpty !== true) return { ok: false, reason: "缺少 replacement", hint: "要删除匹配内容请显式传 allowEmpty: true" };
  const bin = await astGrepBin();
  if (!bin) return { ok: false, reason: "结构化重写需要 ast-grep", hint: "npm i -g @ast-grep/cli" };

  const language = String(params.language || "").trim();
  const baseDir = params.cwd ? String(params.cwd) : currentBase();
  const target = path.resolve(baseDir, String(params.path || ".").trim());
  const dryRun = params.confirm !== true;

  const base = ["run", "-p", pattern, "-r", replacement];
  if (language) base.push("--lang", language);
  if (params.glob) base.push("--globs", String(params.glob));
  base.push(target);

  if (dryRun) {
    const r = await run(bin, base, { timeoutMs: 60000, cwd: params.cwd });
    const noMatch = r.exitCode === 1 && !String(r.stderr || "").trim();
    const s = summarize(r.stdout, toInt(params.limit, 40, 1, 200));
    return { ok: r.ok || noMatch, backend: backendName(bin), dryRun: true, applied: false, pattern, replacement, ...s, hint: "确认无误后传 confirm: true 才会真正写盘。" };
  }

  const r = await run(bin, [...base, "--update-all"], { timeoutMs: 120000, cwd: params.cwd });
  return {
    ok: r.ok, backend: backendName(bin), dryRun: false, applied: r.ok, pattern, replacement,
    output: (r.stdout || "").slice(0, 4000),
    detail: r.ok ? null : (r.stderr || r.error || "").slice(0, 1200),
  };
}