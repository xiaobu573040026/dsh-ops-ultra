// 能力探测：一次问清本机装了什么，供所有工具做降级决策。
import { run, hasCommand, resetCommandCache } from "./exec.js";

export const PROBES = [
  { key: "node", cmd: "node", args: ["--version"], why: "运行本插件" },
  { key: "python", cmd: "python", args: ["--version"], why: "文档抽取与 OCR 后备" },
  { key: "git", cmd: "git", args: ["--version"], why: "Git 语义工具" },
  { key: "docker", cmd: "docker", args: ["--version"], why: "容器工具" },
  { key: "rg", cmd: "rg", args: ["--version"], why: "结构化搜索的降级后端" },
  { key: "ast-grep", cmd: "ast-grep", args: ["--version"], why: "结构化搜索与重写" },
  { key: "sqlite3", cmd: "sqlite3", args: ["--version"], why: "SQLite 查询" },
  { key: "7z", cmd: "7z", args: [], why: "归档解压（zip/tar 之外的格式）" },
  { key: "tar", cmd: "tar", args: ["--version"], why: "tar 归档" },
  { key: "tesseract", cmd: "tesseract", args: ["--version"], why: "图片 OCR" },
  { key: "ffmpeg", cmd: "ffmpeg", args: ["-version"], why: "音视频探测" },
  { key: "pandoc", cmd: "pandoc", args: ["--version"], why: "文档格式转换" },
];

const state = { loadedAt: 0, items: [] };

export async function probeCapabilities(force = false) {
  // force 必须连命令缓存一起重置，否则刚装的 CLI 仍报 present:false（hasCommand 有独立缓存）
  if (force) resetCommandCache();
  const fresh = force || Date.now() - state.loadedAt > 60000;
  if (!fresh && state.items.length > 0) return state.items;
  // 并发探测：串行 12 条 ×(where + --version) 在并行测试里会互相排队到分钟级，
  // 而 present 判定一旦撞上超时就会把「装了」误报成「没装」。
  const items = await Promise.all(
    PROBES.map(async (p) => {
      const present = await hasCommand(p.cmd);
      let version = null;
      if (present) {
        const r = await run(p.cmd, p.args, { timeoutMs: 20000 });
        const text = (r.stdout || r.stderr || "").trim().split(/\r?\n/)[0] || "";
        version = text.slice(0, 120) || null;
      }
      return { key: p.key, command: p.cmd, present, version, why: p.why };
    }),
  );
  state.loadedAt = Date.now();
  state.items = items;
  return items;
}

export async function capabilityReport(force = false) {
  const items = await probeCapabilities(force);
  const present = items.filter((i) => i.present).map((i) => i.key);
  const missing = items.filter((i) => !i.present).map((i) => i.key);
  return { present, missing, items, platform: process.platform, arch: process.arch, node: process.version };
}