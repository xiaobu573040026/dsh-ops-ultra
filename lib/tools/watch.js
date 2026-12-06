// 文件变更监听：在窗口期内收集 fs.watch 事件，用于「改完东西等构建产出」这类场景。
// 不常驻、不留后台进程：调用在 durationMs 后返回。
import fs from "node:fs";
import path from "node:path";
import { resolvePath } from "../core/paths.js";

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function watchAction(params = {}) {
  const p = params || {};
  const target = resolvePath(p.cwd, String(p.path || ".").trim());
  const durationMs = clampInt(p.durationMs, 5000, 500, 120000);
  const wantRecursive = p.recursive !== false;
  // filter 是用户输入的正则：编译失败必须结构化返回，不能让整个工具调用抛异常（宿主只会看到 tool threw）
  let pattern = null;
  if (p.filter) {
    try { pattern = new RegExp(String(p.filter)); } catch (e) {
      return Promise.resolve({ ok: false, reason: "filter 不是合法正则：" + String((e && e.message) || e), events: [] });
    }
  }
  const events = [];
  const seen = new Map();
  const failures = [];
  const notes = [];
  let dropped = 0;

  let stat;
  try { stat = fs.statSync(target); } catch (e) {
    return Promise.resolve({ ok: false, reason: "路径不存在：" + target, events: [] });
  }

  return new Promise((resolve) => {
    let watcher = null;
    let settled = false;
    let timer = null;
    const finish = (reason) => {
      if (settled) return;
      settled = true;
      // 提前返回（stopOnFirst）时必须撤掉窗口定时器，否则进程被挂到 durationMs
      if (timer) { clearTimeout(timer); timer = null; }
      try { if (watcher) watcher.close(); } catch { /* ignore */ }
      resolve({
        ok: failures.length === 0,
        target,
        kind: stat.isDirectory() ? "directory" : "file",
        recursive: wantRecursive,
        durationMs,
        count: events.length,
        uniqueFiles: seen.size,
        events: events.slice(0, 200),
        truncated: events.length > 200,
        dropped,
        failures,
        notes,
        reason: reason || null,
      });
    };

    const onEvent = (eventType, filename) => {
      const name = filename ? String(filename) : "";
      if (pattern && name && !pattern.test(name)) return;
      const key = eventType + "|" + name;
      const now = Date.now();
      const last = seen.get(key);
      if (last && now - last < 250) return;
      seen.set(key, now);
      // 上限 500 条：高变更目录在长窗口下能把内存吃满，超出只记丢弃计数
      if (events.length >= 500) { dropped++; return; }
      events.push({ type: eventType, file: name, at: new Date(now).toISOString() });
      if (p.stopOnFirst === true && events.length >= 1) finish("命中第一个事件，提前返回");
    };

    try {
      watcher = fs.watch(target, { recursive: wantRecursive && stat.isDirectory(), persistent: false }, onEvent);
      watcher.on("error", (e) => failures.push({ reason: String((e && e.message) || e) }));
    } catch (e) {
      if (wantRecursive) {
        try {
          watcher = fs.watch(target, { persistent: false }, onEvent);
          // 降级不是失败：记进 notes，不要污染 ok 与 failures
          notes.push({ kind: "degraded", reason: "递归监听不可用，已退化为非递归：" + String((e && e.message) || e) });
        } catch (e2) {
          failures.push({ reason: "无法监听：" + String((e2 && e2.message) || e2) });
          finish("监听失败");
          return;
        }
      } else {
        failures.push({ reason: "无法监听：" + String((e && e.message) || e) });
        finish("监听失败");
        return;
      }
    }
    timer = setTimeout(() => finish(null), durationMs);
  });
}
