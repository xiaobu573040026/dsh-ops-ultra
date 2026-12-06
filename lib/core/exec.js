// 统一执行器：所有外部命令都从这里出去。
// 关键难点：Windows 上 npm 全局安装的 CLI 是 .cmd shim，execFile 直接调用会 ENOENT，
// 必须经 cmd.exe；而 cmd 会解释 && | ( ) 等字符，所以参数必须逐个加引号。
import { execFile } from "node:child_process";

export const DEFAULT_TIMEOUT_MS = 30000;
export const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;
export const DEFAULT_CLIP = 24000;

export function clip(text, max = DEFAULT_CLIP) {
  const s = typeof text === "string" ? text : String(text ?? "");
  if (s.length <= max) return s;
  const headLen = Math.floor(max * 0.7);
  const tailLen = Math.max(0, max - headLen);
  const omitted = s.length - headLen - tailLen;
  return s.slice(0, headLen) + "\n…[省略 " + omitted + " 字符]…\n" + s.slice(-tailLen);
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
        encoding: "utf8",
        env: { ...process.env, ...(options.env ?? {}) },
        shell: false,
        windowsVerbatimArguments: options.verbatim === true,
      }, (error, stdout, stderr) => {
        const out = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const err = typeof stderr === "string" ? stderr : String(stderr ?? "");
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve({
          ok: !error,
          exitCode: code,
          signal: error?.signal ?? null,
          timedOut: Boolean(error && error.killed),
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

const shellCache = new Map();
async function needsCmdShell(file) {
  if (process.platform !== "win32") return false;
  if (/[\\/]/.test(file)) return /\.(cmd|bat)$/i.test(file);
  if (/\.(exe|com)$/i.test(file)) return false;
  if (shellCache.has(file)) return shellCache.get(file);
  const probe = await rawExec("where", [file], { timeoutMs: 5000 });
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
  const line = [winQuote(file), ...args.map(winQuote)].join(" ");
  return rawExec("cmd.exe", ["/d", "/c", line], { ...options, verbatim: true });
}

const commandCache = new Map();
export async function hasCommand(name) {
  if (commandCache.has(name)) return commandCache.get(name);
  const probe = process.platform === "win32" ? "where" : "which";
  const r = await rawExec(probe, [name], { timeoutMs: 5000 });
  const found = r.ok && r.stdout.trim().split(/\r?\n/)[0].length > 0;
  commandCache.set(name, found);
  return found;
}

export function resetCommandCache() { commandCache.clear(); shellCache.clear(); }