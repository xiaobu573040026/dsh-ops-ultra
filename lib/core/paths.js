// 路径解析：所有工具统一走这里，避免各写一份 path.resolve 导致 cwd 参数被忽略。
import path from "node:path";

/** 基准目录：给了 cwd 就相对它，否则相对进程工作目录。 */
export function baseDirOf(cwd) {
  return path.resolve(process.cwd(), String(cwd || "."));
}

/** 解析参数里的路径；绝对路径原样保留。 */
export function resolvePath(cwd, p) {
  return path.resolve(baseDirOf(cwd), String(p === undefined || p === null ? "" : p));
}
