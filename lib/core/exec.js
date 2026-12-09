// 统一执行器：所有外部命令都从这里出去。
// 关键难点：Windows 上 npm 全局安装的 CLI 是 .cmd shim，execFile 直接调用会 ENOENT，
// 必须经 cmd.exe；而 cmd 会解释 && | ( ) 等字符，所以参数必须逐个加引号。
import { execFile } from "node:child_process";

export const DEFAULT_TIMEOUT_MS = 30000;
export const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;
export const DEFAULT_CLIP = 24000;

export function clip(text, max = DEFAULT_CLIP) {
  const s = typeof text === "string" ? text : String(text ?? "");
  if (max <= 0) return "";
  if (s.length <= max) return s;
  const headLen = Math.floor(max * 0.7);
  const tailLen = Math.max(0, max - headLen);
  const omitted = s.length - headLen - tailLen;
  return s.slice(0, headLen) + "\n…[省略 " + omitted + " 字符]…\n" + s.slice(-tailLen);
}

/** 子进程环境：继承当前环境，按 options.env 覆盖，再按 options.omitEnv 删除（空串不等于不存在）。 */
function buildEnv(options) {
  const env = { ...process.env, ...(options.env ?? {}) };
  for (const k of options.omitEnv ?? []) delete env[k];
  return env;
}

function rawExec(file, args, options) {
  const started = Date.now();
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(file, args, {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        windowsHide: true,
        encoding: options.decode === "auto" ? "buffer" : "utf8",
        env: buildEnv(options),
        shell: false,
        windowsVerbatimArguments: options.verbatim === true,
      }, (error, stdout, stderr) => {
        // 中文 Windows 的 CLI 常用 GBK/GB18030：先严格按 UTF-8 解，失败再退 GBK。
        // 只在 options.decode === "auto" 时走 Buffer 路径（严格解码会因半截字符误判，默认不开）。
        const decode = (b) => {
          if (!Buffer.isBuffer(b)) return String(b ?? "");
          try { return new TextDecoder("utf-8", { fatal: true }).decode(b); }
          catch { try { return new TextDecoder("gbk").decode(b); } catch { return b.toString("utf8"); } }
        };
        const out = decode(stdout);
        const err = decode(stderr);
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve({
          ok: !error,
          exitCode: code,
          signal: error?.signal ?? null,
          timedOut: Boolean(error && error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"),
          // 默认截断保护；需要完整输出再自行解析的调用方传 clip:false，否则截断标记会破坏 JSON。
          stdout: options.clip === false ? out : clip(out, options.clipChars ?? DEFAULT_CLIP),
          stderr: options.clip === false ? err : clip(err, options.clipChars ?? DEFAULT_CLIP),
          ms: Date.now() - started,
          error: error ? String(error.message || error) : null,
        });
      });
    } catch (error) {
      resolve({ ok: false, exitCode: null, signal: null, timedOut: false, stdout: "", stderr: "", ms: Date.now() - started, error: String(error.message || error) });
      return;
    }
    if (options.input != null && child?.stdin) child.stdin.end(String(options.input));
  });
}

/** cmd.exe 参数引用：含空格或 cmd 元字符时加双引号，引号内 && | < > ( ) 不再被解释。 */
export function winQuote(s) {
  const v = String(s);
  if (v.length === 0) return '""';
  if (!/[\s"&|<>^()]/.test(v)) return v;
  return '"' + v.replace(/"/g, '\\"') + '"';
}

const PAIR_PERCENT = /%[^%\r\n]+%/;

/**
 * 生成 cmd.exe 命令行上的单个参数。
 * 成对 %NAME% 会被 cmd 展开，且 %% 与 ^% 实测都无法阻止展开（见 work/refs/ANCHORS.md A-275），
 * 所以这里改用环境变量间接传递：命令行只留 %OPS_ULTRA_ARGn%，值放在 env 里，
 * cmd 对展开结果不再二次扫描，因此 %PATH% 能原样到达目标进程。
 * 前提是值不含空白与 cmd 元字符（展开后的空格会被重新分词）。那种情况返回 blocked，
 * 由调用方明确报错，而不是静默传错参。
 */
function quoteArg(value, ctx) {
  const v = String(value);
  if (!PAIR_PERCENT.test(v)) return { token: winQuote(v) };
  if (/[\s"&|<>^()]/.test(v)) return { blocked: v };
  const name = "OPS_ULTRA_ARG_" + ctx.seq++;
  ctx.env[name] = v;
  return { token: "%" + name + "%" };
}

const shellCache = new Map();
async function needsCmdShell(file) {
  if (process.platform !== "win32") return false;
  if (/[\\/]/.test(file)) return /\.(cmd|bat)$/i.test(file);
  if (/\.(exe|com)$/i.test(file)) return false;
  if (shellCache.has(file)) return shellCache.get(file);
  const probe = await rawExec("where", [file], { timeoutMs: 20000 });
  const hit = probe.ok && /\.(cmd|bat)\b/i.test(probe.stdout);
  shellCache.set(file, hit);
  return hit;
}

/**
 * 执行外部命令，返回结构化结果，永不抛错。
 * 自动处理 Windows 的 .cmd/.bat shim。
 */
export async function run(file, args = [], options = {}) {
  const useShell = options.shell === true ? true : options.shell === false ? false : await needsCmdShell(file);
  if (!useShell) return rawExec(file, args, options);
  const ctx = { env: {}, seq: 0 };
  const parts = [file, ...args].map((x) => quoteArg(x, ctx));
  const bad = parts.find((p) => p.blocked !== undefined);
  if (bad) {
    return {
      ok: false, exitCode: null, signal: null, timedOut: false, stdout: "", stderr: "", ms: 0,
      error: "参数 " + JSON.stringify(bad.blocked) + " 同时含成对百分号 %NAME% 与空白/cmd 元字符，经 cmd.exe 无法安全传递；请改用不含 % 的等价写法（例如正则里的 % 用 \\x25）。",
    };
  }
  const line = parts.map((p) => p.token).join(" ");
  return rawExec("cmd.exe", ["/d", "/c", line], { ...options, verbatim: true, env: { ...(options.env ?? {}), ...ctx.env } });
}

const commandCache = new Map();
/** resolveCommand 的 Promise 缓存：并行测试里同一命令会被并发解析 N 次，每次一条 where，必然被饿死。 */
const resolveCache = new Map();

/**
 * 把命令名解析成可执行文件的**绝对路径**（Windows 走 where，其它走 which），找不到返回 null。
 *
 * 为什么不只用 hasCommand 的布尔值：hasCommand 与 needsCmdShell 是两次独立的 PATH 探测，
 * 并行测试里 where 偶发超时会让两次结果不一致 —— hasCommand 说有、needsCmdShell 却判成直跑 ——
 * 于是 execFile("ast-grep") 在 Windows 上 ENOENT。2026-12-08 实测：`npm test` 并行时复现，
 * 单文件 `node --test test/second.test.mjs` 不复现。解析出绝对路径后 needsCmdShell 走
 * 「路径含分隔符」分支只看扩展名，不再依赖第二次探测，整类竞态消失。
 *
 * 多行命中时优先 .cmd/.exe/.com：npm 全局装的 shim 里 `ast-grep`（无扩展名）是 bash 脚本，
 * 在 Windows 上不能直接 spawn。
 */
export async function resolveCommand(name) {
  const key = String(name);
  if (resolveCache.has(key)) return resolveCache.get(key);
  const pending = (async () => {
    const probe = process.platform === "win32" ? "where" : "which";
    // 20s 而不是 5s：并行跑 119 个测试文件时 where 要排队，5s 会把「命令存在」误判成不存在，
    // 随后整条降级链走错（ast-grep 退到已废弃的 sg：打印 deprecation warning 且「无匹配」退出码语义不同）。
    const r = await rawExec(probe, [key], { timeoutMs: 20000 });
    if (!r.ok) return null;
    const lines = String(r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (lines.length === 0) return null;
    return lines.find((p) => /\.(cmd|bat|exe|com)$/i.test(p)) ?? lines[0];
  })();
  resolveCache.set(key, pending);
  return pending;
}

export async function hasCommand(name) {
  if (commandCache.has(name)) return commandCache.get(name);
  const found = (await resolveCommand(name)) !== null;
  commandCache.set(name, found);
  return found;
}

export function resetCommandCache() { commandCache.clear(); resolveCache.clear(); shellCache.clear(); }