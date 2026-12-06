// 文件级写者锁：跨工具（OPS / VS Code / 外部脚本）协调「谁在写这个文件」。
// 诚实边界：锁只在自愿使用者之间有效，无法阻止不查锁的写入方。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DIR = ".ops-ultra";
const SUB = "locks";

export function lockDir(cwd) { return path.join(cwd || process.cwd(), DIR, SUB); }

function key(abs) { return crypto.createHash("sha256").update(abs).digest("hex").slice(0, 16); }

function lockFile(cwd, abs) { return path.join(lockDir(cwd), key(abs) + ".json"); }

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function isExpired(rec) {
  if (!rec || typeof rec.at !== "number") return true;
  const ttl = Number(rec.ttlSec) > 0 ? Number(rec.ttlSec) : 600;
  return Date.now() - rec.at > ttl * 1000;
}

export function acquire(params = {}) {
  const cwd = params.cwd || process.cwd();
  const target = path.resolve(cwd, String(params.path || "."));
  const owner = String(params.owner || "unknown");
  const ttlSec = Math.min(Math.max(Number(params.ttlSec) || 600, 5), 86400);
  fs.mkdirSync(lockDir(cwd), { recursive: true });
  const file = lockFile(cwd, target);
  const prev = readJson(file);
  if (prev && !isExpired(prev)) {
    if (prev.owner === owner) {
      fs.writeFileSync(file, JSON.stringify({ ...prev, at: Date.now(), ttlSec }, null, 2));
      return { ok: true, state: "renewed", path: target, holder: prev, lockFile: file };
    }
    return { ok: false, state: "busy", path: target, holder: prev, lockFile: file, hint: "该文件正被 " + prev.owner + " 持有；先 release 或等 ttl 过期（" + prev.ttlSec + "s）。" };
  }
  const rec = { path: target, owner, tool: String(params.tool || "ultra_lock"), pid: process.pid, at: Date.now(), ttlSec };
  fs.writeFileSync(file, JSON.stringify(rec, null, 2));
  return { ok: true, state: prev ? "took-over-expired" : "acquired", path: target, holder: rec, lockFile: file };
}

export function release(params = {}) {
  const cwd = params.cwd || process.cwd();
  const target = path.resolve(cwd, String(params.path || "."));
  const owner = String(params.owner || "unknown");
  const file = lockFile(cwd, target);
  const prev = readJson(file);
  if (!prev) return { ok: true, state: "free", path: target };
  if (prev.owner !== owner && params.force !== true) {
    return { ok: false, state: "not-owner", path: target, holder: prev, hint: "锁由 " + prev.owner + " 持有；force:true 可强制释放。" };
  }
  try { fs.unlinkSync(file); } catch { /* already gone */ }
  return { ok: true, state: "released", path: target };
}

export function status(params = {}) {
  const cwd = params.cwd || process.cwd();
  const target = path.resolve(cwd, String(params.path || "."));
  const prev = readJson(lockFile(cwd, target));
  if (!prev) return { ok: true, state: "free", path: target };
  return { ok: true, state: isExpired(prev) ? "expired" : "locked", path: target, holder: prev };
}

export function list(params = {}) {
  const cwd = params.cwd || process.cwd();
  const dir = lockDir(cwd);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return { ok: true, count: 0, locks: [], dir }; }
  const locks = [];
  for (const f of files) {
    const rec = readJson(path.join(dir, f));
    if (rec) locks.push({ ...rec, expired: isExpired(rec), file: path.join(dir, f) });
  }
  return { ok: true, count: locks.length, locks, dir };
}