// 路径解析：所有工具统一走这里。
// 关键约束：插件进程的 process.cwd() 是 DSH profile 目录（~/.dsh/profiles/desktop），
// 不是用户看到的工作区。宿主在每次调用时注入真实基准（工作区根 / 用户 cd 到的目录），
// 没注入时（离线测试、脚本调用）才退回进程 cwd。
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage();

/** 在 root 下执行 fn：期间所有相对路径都以 root 为基准。 */
export function withBase(root, fn) {
  const value = typeof root === "string" && root !== "" ? path.resolve(root) : process.cwd();
  return store.run(value, fn);
}

/** 当前基准目录：宿主注入的根优先，否则退回进程工作目录。 */
export function currentBase() {
  const root = store.getStore();
  return typeof root === "string" && root !== "" ? root : process.cwd();
}

/** 基准目录：给了 cwd 就相对它，否则相对当前基准。 */
export function baseDirOf(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

/** 解析参数里的路径；绝对路径原样保留。 */
export function resolvePath(cwd, p) {
  return path.resolve(baseDirOf(cwd), String(p === undefined || p === null ? "" : p));
}

/**
 * 目标是否落在当前基准目录内。
 * 写操作必须先过这一关：工具默认基准是工作区根，而传入的路径可能带 ../../ 或另一个盘的绝对路径。
 */
export function insideBase(target) {
  const base = currentBase();
  const abs = path.resolve(base, String(target === undefined || target === null ? "" : target));
  const rel = path.relative(base, abs);
  if (rel === "") return true;
  if (rel === "..") return false;
  if (rel.startsWith(".." + path.sep)) return false;
  return !path.isAbsolute(rel);
}

/** 越界时的统一拒绝结果；allowOutside:true 显式放行。 */
export function guardInside(target, allowOutside, what) {
  const abs = path.resolve(currentBase(), String(target === undefined || target === null ? "" : target));
  if (allowOutside === true || insideBase(abs)) return { ok: true, abs };
  return {
    ok: false,
    abs,
    reason: (what || "路径") + "在工作区外：" + abs + "；确需操作请显式传 allowOutside:true",
  };
}
