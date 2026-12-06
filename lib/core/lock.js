// 文件级写者锁：跨工具（OPS / VS Code / 外部脚本）协调「谁在写这个文件」。
// 诚实边界：锁只在自愿使用者之间有效，无法阻止不查锁的写入方。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { currentBase } from "./paths.js";

const DIR = ".ops-ultra";
const SUB = "locks";

export function lockDir(cwd) { return path.join(cwd || currentBase(), DIR, SUB); }

/** 锁目录跟着目标走：同一目标无论从哪个 cwd 调用，锁文件都只有一个。 */
function lockDirFor(target) { return path.join(path.dirname(target), DIR, SUB); }

function key(abs) { return crypto.createHash("sha256").update(abs).digest("hex").slice(0, 16); }

function lockFileFor(target) { return path.join(lockDirFor(target), key(target) + ".json"); }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function isExpired(rec) {
  if (!rec || typeof rec.at !== "number") return true;
  const ttl = Number(rec.ttlSec) > 0 ? Number(rec.ttlSec) : 600;
  return Date.now() - rec.at > ttl * 1000;
}

export function acquire(params = {}) {
  const cwd = params.cwd || currentBase();
  const target = path.resolve(cwd, String(params.path || "."));
  // 匿名持有者为每个进程各自标识：旧实现统一叫 "unknown"，两个匿名调用者会互相认作同一持有者
  const owner = String(params.owner || ("pid-" + process.pid));
  const ttlSec = Math.min(Math.max(Number(params.ttlSec) || 600, 5), 86400);
  const dir = lockDirFor(target);
  const file = lockFileFor(target);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { ok: false, state: "no-dir", path: target, lockFile: file, reason: "无法创建锁目录：" + String((e && e.message) || e) };
  }
  const rec = { path: target, owner, tool: String(params.tool || "ultra_lock"), pid: process.pid, at: Date.now(), ttlSec };
  let prev = readJson(file);
  if (prev && !isExpired(prev)) {
    if (prev.owner === owner) {
      try {
        fs.writeFileSync(file, JSON.stringify({ ...prev, at: Date.now(), ttlSec }, null, 2));
        return { ok: true, state: "renewed", path: target, holder: prev, lockFile: file };
      } catch (e) {
        return { ok: false, state: "write-failed", path: target, lockFile: file, reason: String((e && e.message) || e) };
      }
    }
    return { ok: false, state: "busy", path: target, holder: prev, lockFile: file, hint: "该文件正被 " + prev.owner + " 持有；先 release 或等 ttl 过期（" + prev.ttlSec + "s）。" };
  }
  if (prev) { try { fs.unlinkSync(file); } catch { /* 别人刚清掉 */ } }
  // 独占创建替代「读-判-写」：抢锁成败由 open(wx) 一次原子决定，没有竞态窗口
  try {
    const fd = fs.openSync(file, "wx");
    try { fs.writeSync(fd, JSON.stringify(rec, null, 2)); } finally { fs.closeSync(fd); }
    return { ok: true, state: prev ? "took-over-expired" : "acquired", path: target, holder: rec, lockFile: file };
  } catch (e) {
    if (e && e.code === "EEXIST") {
      return { ok: false, state: "busy", path: target, holder: readJson(file), lockFile: file, hint: "另一个调用者刚抢到该锁；稍后重试或先 release。" };
    }
    return { ok: false, state: "write-failed", path: target, lockFile: file, reason: String((e && e.message) || e) };
  }
}

export function release(params = {}) {
  const cwd = params.cwd || currentBase();
  const target = path.resolve(cwd, String(params.path || "."));
  const owner = String(params.owner || ("pid-" + process.pid));
  const file = lockFileFor(target);
  const prev = readJson(file);
  if (!prev) return { ok: true, state: "free", path: target };
  if (prev.owner !== owner && params.force !== true) {
    return { ok: false, state: "not-owner", path: target, holder: prev, hint: "锁由 " + prev.owner + " 持有；force:true 可强制释放。" };
  }
  try { fs.unlinkSync(file); } catch { /* already gone */ }
  return { ok: true, state: "released", path: target };
}

export function status(params = {}) {
  const cwd = params.cwd || currentBase();
  const target = path.resolve(cwd, String(params.path || "."));
  const prev = readJson(lockFileFor(target));
  if (!prev) return { ok: true, state: "free", path: target };
  return { ok: true, state: isExpired(prev) ? "expired" : "locked", path: target, holder: prev };
}

export function list(params = {}) {
  const cwd = params.cwd || currentBase();
  // 给了 path 就列该目标所在目录的锁，否则列当前 cwd 的
  const dir = params.path ? lockDirFor(path.resolve(cwd, String(params.path))) : lockDir(cwd);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return { ok: true, count: 0, locks: [], dir }; }
  const locks = [];
  for (const f of files) {
    const rec = readJson(path.join(dir, f));
    if (rec) locks.push({ ...rec, expired: isExpired(rec), file: path.join(dir, f) });
  }
  return { ok: true, count: locks.length, locks, dir };
}