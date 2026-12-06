// 治理工具：写者锁、审计查询，以及给其他工具套用的自动审计。
import * as lock from "../core/lock.js";
import * as audit from "../core/audit.js";
import { currentBase } from "../core/paths.js";

export function lockAction(params = {}) {
  const action = String(params.action || "status");
  const cwd = params.cwd || currentBase();
  if (action === "acquire") return { ...lock.acquire({ ...params, cwd }), action };
  if (action === "release") return { ...lock.release({ ...params, cwd }), action };
  if (action === "status") return { ...lock.status({ ...params, cwd }), action };
  if (action === "list") return { ...lock.list({ ...params, cwd }), action };
  return { ok: false, reason: "未知 action：" + action + "（可选 acquire/release/status/list）" };
}

export function auditAction(params = {}) {
  const action = String(params.action || "query");
  const cwd = params.cwd || currentBase();
  if (action === "query") {
    const r = audit.query({ ...params, cwd });
    return { ...r, action };
  }
  if (action === "record") {
    if (params.confirm !== true) return { ok: false, reason: "手工记账需 confirm:true（工具内部记账自动完成）。" };
    const r = audit.record({ ...params, cwd });
    return { ...r, action };
  }
  return { ok: false, reason: "未知 action：" + action + "（可选 query/record）" };
}

const WRITE_TOOLS = new Set(["ultra_rewrite", "ultra_regex", "ultra_json", "ultra_db", "ultra_archive", "ultra_clip", "ultra_doc", "ultra_proc"]);

export function withAudit(name, fn) {
  return async function wrapped(params = {}) {
    const started = Date.now();
    let result;
    try {
      result = await fn(params);
    } catch (e) {
      result = { ok: false, reason: String((e && e.message) || e) };
    }
    if (WRITE_TOOLS.has(name)) {
      const touched = params.file || params.path || params.db || params.out || null;
      audit.record({
        cwd: params.cwd,
        tool: name,
        action: String(params.action || "default"),
        path: touched ? String(touched) : null,
        ok: result && result.ok !== false,
        ms: Date.now() - started,
        detail: result && result.reason ? String(result.reason) : null,
      });
    }
    return result;
  };
}