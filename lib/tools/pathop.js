// 路径操作与批量计划：copy / move / remove，以及「先预检、再执行、可恢复」的批处理。
// OPS 的 ops_batch 是真需求：一次改 30 个文件时，最贵的不是快，而是「改到一半发现第 17 个是目标目录」。
// 所以这里默认 no-follow（符号链接不跟进去）、存在即拒（不静默覆盖）、保护路径前缀拒绝。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { currentBase } from "../core/paths.js";

const MAX_OPS = 512;
const MAX_PROTECT = 128;
const BATCH_DIR = ".ops-ultra/batches";

function baseDir(cwd) {
  return path.resolve(currentBase(), String(cwd || "."));
}

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function exists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function protectHit(abs, protectList, root) {
  for (const raw of protectList) {
    const p = path.resolve(root, String(raw));
    const rel = path.relative(p, abs);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return p;
  }
  return null;
}

/** 单条操作：返回结构化结果，永不抛。dryRun 只预检。 */
export function executeOp(op, root, opts = {}) {
  const kind = String(op && op.op || "").toLowerCase();
  const rel = String((op && (op.path || op.from)) || "");
  const abs = path.resolve(root, rel);
  const toRel = op && op.to !== undefined && op.to !== null ? String(op.to) : "";
  const result = { op: kind || null, path: rel, abs, to: toRel || null, ok: false, effect: "none" };

  if (!["copy", "move", "remove"].includes(kind)) return { ...result, reason: "未知 op：" + String(op && op.op) + "（copy/move/remove）" };
  if (!rel) return { ...result, reason: "缺少 path" };
  if (protectHit(abs, opts.protect || [], root)) return { ...result, reason: "命中保护路径：" + protectHit(abs, opts.protect || [], root) };

  let st;
  try { st = fs.lstatSync(abs); } catch (e) {
    return { ...result, reason: e && e.code === "ENOENT" ? "源不存在" : String((e && e.message) || e) };
  }
  if (st.isSymbolicLink() && opts.followSymlinks !== true) {
    return { ...result, reason: "源是符号链接；默认不跟随。确需操作链接指向的对象请传 followSymlinks:true", effect: "none" };
  }
  if (st.isDirectory() && kind !== "remove" && opts.recursive !== true) {
    return { ...result, reason: "源是目录；目录 copy/move 需 recursive:true", effect: "none" };
  }

  if (kind === "remove") {
    if (opts.dryRun === true) return { ...result, ok: true, effect: "none", preview: "将删除", bytes: st.isDirectory() ? null : st.size };
    // 目录删除必须显式 recursive，且不接受空路径以外的隐式危险（"".remove 会删整个工作区）
    if (st.isDirectory() && opts.recursive !== true) return { ...result, reason: "删除目录需 recursive:true" };
    try {
      fs.rmSync(abs, { recursive: st.isDirectory(), force: false });
      return { ...result, ok: true, effect: "removed", bytes: st.isDirectory() ? null : st.size };
    } catch (e) {
      return { ...result, reason: "删除失败：" + String((e && e.message) || e) };
    }
  }

  if (!toRel) return { ...result, reason: kind + " 缺少 to" };
  const toAbs = path.resolve(root, toRel);
  let toStat = null;
  try { toStat = fs.lstatSync(toAbs); } catch { /* 不存在是正常情况 */ }
  let finalTarget = toAbs;
  if (toStat && toStat.isDirectory() && !st.isDirectory()) {
    // 目标是已存在目录：按「放进去」处理（与 cp -t 一致），而不是报一个含糊的 EISDIR
    finalTarget = path.join(toAbs, path.basename(abs));
  }
  if (exists(finalTarget) && opts.overwrite !== true) {
    return { ...result, to: path.relative(root, finalTarget), ok: false, reason: "目标已存在：" + path.relative(root, finalTarget) + "；覆盖请传 overwrite:true", effect: "none" };
  }
  if (opts.dryRun === true) {
    return { ...result, to: path.relative(root, finalTarget), ok: true, effect: "none", preview: kind === "copy" ? "将复制" : "将移动" };
  }
  try {
    if (kind === "copy") {
      fs.cpSync(abs, finalTarget, { recursive: st.isDirectory(), force: opts.overwrite === true, errorOnExist: opts.overwrite !== true, dereference: opts.followSymlinks === true });
      return { ...result, to: path.relative(root, finalTarget), ok: true, effect: "copied", bytes: st.isDirectory() ? null : st.size };
    }
    // move：同一分区 rename 是原子且快；跨设备 EXDEV 回退成 copy+remove
    try {
      fs.mkdirSync(path.dirname(finalTarget), { recursive: true });
      fs.renameSync(abs, finalTarget);
      return { ...result, to: path.relative(root, finalTarget), ok: true, effect: "moved", bytes: st.isDirectory() ? null : st.size };
    } catch (e) {
      if (e && e.code === "EXDEV") {
        fs.cpSync(abs, finalTarget, { recursive: st.isDirectory(), force: opts.overwrite === true, dereference: opts.followSymlinks === true });
        fs.rmSync(abs, { recursive: st.isDirectory(), force: false });
        return { ...result, to: path.relative(root, finalTarget), ok: true, effect: "moved-cross-device", bytes: st.isDirectory() ? null : st.size };
      }
      throw e;
    }
  } catch (e) {
    return { ...result, to: path.relative(root, finalTarget), reason: kind + " 失败：" + String((e && e.message) || e) };
  }
}

export function pathopAction(params = {}) {
  const p = params || {};
  const root = baseDir(p.cwd);
  const action = String(p.action || "copy").toLowerCase();
  if (!["copy", "move", "remove"].includes(action)) return { ok: false, reason: "未知 action：" + action + "（copy/move/remove）", results: [] };
  const list = Array.isArray(p.paths) ? p.paths : (p.path ? [p.path] : []);
  if (!list.length) return { ok: false, reason: "缺少 paths（数组）或 path", results: [] };
  if (list.length > 256) return { ok: false, reason: "一次最多 256 项；超过请用 ultra_batch", results: [] };
  if (action !== "remove" && !p.to) return { ok: false, reason: action + " 需要 to（目标文件或目录）", results: [] };
  const opts = {
    overwrite: p.overwrite === true,
    recursive: p.recursive === true,
    dryRun: p.dryRun === true,
    followSymlinks: p.followSymlinks === true,
    protect: Array.isArray(p.protect) ? p.protect : [],
  };
  const multi = list.length > 1;
  if (multi && action !== "remove") {
    // 多源 + 文件型目标 = 必然覆盖同一路径，这是那种「不报错但只剩一个」的经典事故
    if (!isDir(path.resolve(root, String(p.to)))) return { ok: false, reason: "多源操作时 to 必须是已存在目录；" + String(p.to) + " 不是目录", results: [] };
  }
  const results = [];
  for (const item of list) {
    const op = { op: action, path: item, to: action === "remove" ? undefined : (multi ? path.join(String(p.to), path.basename(String(item))) : String(p.to)) };
    results.push(executeOp(op, root, opts));
  }
  const okCount = results.filter((r) => r.ok).length;
  return {
    ok: okCount === results.length,
    action,
    dryRun: opts.dryRun,
    root,
    requested: results.length,
    succeeded: okCount,
    failed: results.length - okCount,
    results,
    reason: okCount === results.length ? null : (results.length - okCount) + " 项失败；逐项看 results[].reason",
  };
}

function batchDir(root) {
  return path.join(root, BATCH_DIR);
}

function planPath(root, id) {
  // id 只允许安全字符：它来自调用方，直接拼进路径就是一次目录穿越
  const safe = String(id || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return path.join(batchDir(root), safe + ".json");
}

function preflight(ops, root, opts) {
  const rows = [];
  const seen = new Map();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i] || {};
    const kind = String(op.op || "").toLowerCase();
    const rel = String(op.path || op.from || "");
    const abs = path.resolve(root, rel);
    const row = { index: i, op: kind || null, path: rel, to: op.to ? String(op.to) : null, ok: true, warnings: [], errors: [] };
    if (!["copy", "move", "remove"].includes(kind)) row.errors.push("未知 op：" + String(op.op));
    if (!rel) row.errors.push("缺少 path");
    if (kind !== "remove" && !op.to) row.errors.push(kind + " 缺少 to");
    if (row.errors.length === 0) {
      const hit = protectHit(abs, opts.protect || [], root);
      if (hit) row.errors.push("命中保护路径：" + hit);
      let st = null;
      try { st = fs.lstatSync(abs); } catch { row.errors.push("源不存在"); }
      if (st && st.isSymbolicLink() && opts.followSymlinks !== true) row.errors.push("源是符号链接（默认不跟随）");
      if (st && st.isDirectory() && opts.recursive !== true && kind !== "remove") row.errors.push("目录 copy/move 需 recursive:true");
      if (st && st.isDirectory() && kind === "remove" && opts.recursive !== true) row.errors.push("删除目录需 recursive:true");
      if (kind !== "remove" && op.to) {
        let toAbs = path.resolve(root, String(op.to));
        // 预检就要算出「最终落点」：目标是目录时会被重定向为 to/basename，否则检查的是错的路径
        try { if (fs.lstatSync(toAbs).isDirectory()) toAbs = path.join(toAbs, path.basename(abs)); } catch { /* 不存在就用原名 */ }
        row.finalTo = path.relative(root, toAbs);
        if (exists(toAbs) && opts.overwrite !== true) row.errors.push("目标已存在：" + row.finalTo);
        // 同目标冲突：后一项直接拦下，前一项加 warning —— 让人看到「这两个操作在抢同一个文件」，
        // 而不是只看到最后一项报错、以为改掉它就行
        const key = toAbs.toLowerCase();
        if (seen.has(key)) {
          row.errors.push("本轮多个操作指向同一目标：" + row.finalTo);
          const prevIdx = seen.get(key);
          const prevRow = rows[prevIdx];
          if (prevRow && !prevRow.errors.some((e) => /同一目标/.test(e))) prevRow.warnings.push("本轮另有操作也指向 " + row.finalTo + "（先到先得）");
        } else {
          seen.set(key, i);
        }
        if (protectHit(toAbs, opts.protect || [], root)) row.errors.push("目标命中保护路径");
      }
    }
    row.ok = row.errors.length === 0;
    rows.push(row);
  }
  return rows;
}

export function batchAction(params = {}) {
  const p = params || {};
  const action = String(p.action || "").toLowerCase();
  if (!["plan", "run", "resume"].includes(action)) return { ok: false, reason: "未知 action：" + action + "（plan/run/resume）" };
  const root = p.root ? path.resolve(currentBase(), String(p.root)) : baseDir(p.cwd);
  if (p.root && !path.isAbsolute(String(p.root))) return { ok: false, reason: "root 必须是绝对路径（收到 " + String(p.root) + "）" };
  const protect = Array.isArray(p.protect) ? p.protect.slice(0, MAX_PROTECT) : [];
  const opts = {
    overwrite: p.overwrite === true,
    recursive: p.recursive === true,
    dryRun: p.dryRun === true,
    followSymlinks: p.followSymlinks === true,
    protect,
  };

  if (action === "resume") {
    if (!p.id) return { ok: false, reason: "resume 需要 id（plan 返回的那个）" };
    const file = planPath(root, p.id);
    let plan;
    try { plan = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) {
      return { ok: false, reason: "读不到计划 " + file + "：" + String((e && e.message) || e), planFile: file };
    }
    if (plan.status && plan.status !== "planned") return { ok: false, reason: "计划状态是 " + plan.status + "，不能 resume；要重跑请用 run", planFile: file, status: plan.status };
    const rows = Array.isArray(plan.operations) ? plan.operations : [];
    if (!rows.length) return { ok: false, reason: "计划里没有 operations" };
    const results = [];
    for (const op of rows) results.push(executeOp(op, path.resolve(plan.root || root), opts));
    const okCount = results.filter((r) => r.ok).length;
    plan.status = okCount === results.length ? "done" : okCount === 0 ? "failed" : "partial";
    plan.ranAt = new Date().toISOString();
    plan.results = results.map((r) => ({ op: r.op, path: r.path, to: r.to, ok: r.ok, effect: r.effect, reason: r.reason || null }));
    try { fs.writeFileSync(file, JSON.stringify(plan, null, 2)); } catch { /* 结果仍然要返回 */ }
    return {
      ok: okCount === results.length, action, id: p.id, planFile: file, status: plan.status,
      requested: results.length, succeeded: okCount, failed: results.length - okCount, results,
    };
  }

  const ops = Array.isArray(p.operations) ? p.operations : [];
  if (!ops.length) return { ok: false, reason: action + " 需要 operations（数组，≤" + MAX_OPS + " 项）" };
  if (ops.length > MAX_OPS) return { ok: false, reason: "operations 超过 " + MAX_OPS + " 项（收到 " + ops.length + "）" };
  // operationsRef：允许直接引用审计里的历史结果，省一次重复传参（OPS 也有这个字段）
  let list = ops;
  if (p.operationsRef) {
    const refFile = path.resolve(root, String(p.operationsRef));
    try {
      list = JSON.parse(fs.readFileSync(refFile, "utf8"));
      if (!Array.isArray(list)) return { ok: false, reason: "operationsRef 指向的 JSON 不是数组：" + refFile };
    } catch (e) {
      return { ok: false, reason: "operationsRef 读取失败：" + String((e && e.message) || e) };
    }
  }
  const rows = preflight(list, root, opts);
  const bad = rows.filter((r) => !r.ok);

  if (action === "plan") {
    const id = "b-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
    const plan = {
      id, createdAt: new Date().toISOString(), root, status: "planned",
      options: { overwrite: opts.overwrite, recursive: opts.recursive, followSymlinks: opts.followSymlinks, protect },
      operations: list, preflight: rows,
    };
    const dir = batchDir(root);
    let planFile = planPath(root, id);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(planFile, JSON.stringify(plan, null, 2));
    } catch (e) {
      return { ok: false, reason: "计划写入失败：" + String((e && e.message) || e), planFile: null, preflight: rows };
    }
    return {
      ok: bad.length === 0, action: "plan", id, planFile, root,
      operations: list.length, ready: rows.length - bad.length, blocked: bad.length,
      preflight: rows,
      hint: bad.length ? "有 " + bad.length + " 项预检不过，修正后用 plan 重出计划；或确认无害后用 run 直接执行（run 会跳过失败项并如实报告）" : "预检通过；执行：action=resume, id=" + id,
    };
  }

  // run：跳过预检失败的项（不静默执行，也不让整批因为一项坏掉而全废）
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const row = rows[i];
    if (!row.ok) { results.push({ op: list[i].op || null, path: String(list[i].path || ""), ok: false, effect: "none", reason: "预检不通过：" + row.errors.join("；") }); continue; }
    results.push(executeOp(list[i], root, opts));
  }
  const okCount = results.filter((r) => r.ok).length;
  return {
    ok: okCount === results.length, action: "run", root,
    requested: results.length, succeeded: okCount, failed: results.length - okCount,
    skippedByPreflight: bad.length,
    results, preflight: rows,
    reason: okCount === results.length ? null : (results.length - okCount) + " 项未完成；逐项看 results[].reason",
  };
}
