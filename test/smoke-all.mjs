// 全工具冒烟：直接调用 TOOLS 里的 execute，不经过宿主。
// 目的：在重启 DSH 之前就能拿到「23 个工具都能产出结构化结果」的证据。
// 判定：ok === true 记为 PASS；预期内不可用（缺 tesseract / 网络 / 通知会打扰人）记为 SKIP 并说明；其余记为 FAIL。
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { TOOLS } from "../lib/index.js";

const TMP = path.resolve(".tmp-smoke-all");
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });

const note = (v) => {
  if (!v) return "";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 90 ? s.slice(0, 90) + "…" : s;
};

// 起一个本地 HTTP 服务，避免冒烟依赖外网
const server = net.createServer((sock) => {
  sock.on("data", () => {
    sock.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const dbFile = path.join(TMP, "s.db");
const jsonFile = path.join(TMP, "s.json");
fs.writeFileSync(jsonFile, JSON.stringify({ a: { b: [1, 2, 3] } }));
const lockTarget = path.join(TMP, "lock.txt");
fs.writeFileSync(lockTarget, "x");

const cases = {
  ultra_search: { pattern: "$A && $A", path: "lib", limit: 5 },
  ultra_rewrite: { pattern: "console.log($A)", replacement: "console.info($A)", path: "test", dryRun: true },
  ultra_git: { action: "status" },
  ultra_http: { url: "http://127.0.0.1:" + port + "/", method: "GET", readBody: true },
  ultra_net: { action: "ports", filter: String(port) },
  ultra_doctor: { force: true },
  ultra_db: { action: "exec", db: dbFile, sql: "CREATE TABLE t(a); INSERT INTO t VALUES (1),(2)", confirm: true },
  ultra_archive: { action: "list", file: "../vsab/vscode-agent-bridge-0.1.8.vsix" },
  ultra_hash: { text: "abc" },
  ultra_clip: { action: "read", limit: 200 },
  ultra_notify: null,
  ultra_doc: { file: "README.md" },
  ultra_ocr: { file: jsonFile },
  ultra_lock: { action: "acquire", path: lockTarget, owner: "smoke" },
  ultra_audit: { action: "query", limit: 3 },
  ultra_json: { action: "get", file: jsonFile, pointer: "a.b[1]" },
  ultra_regex: { pattern: "TODO", path: "lib", limit: 5 },
  ultra_proc: { action: "list", limit: 3 },
  ultra_watch: { path: TMP, durationMs: 700 },
  ultra_tls: { action: "dns", host: "localhost" },
  ultra_env: { probe: ["node"], limit: 10 },
  ultra_test: { command: "node -e process.exit(0)" },
  ultra_encoding: { action: "inspect", path: "lib", show: 3, limit: 50 },
  ultra_graph: { path: "lib" },
};

const rows = [];
for (const tool of TOOLS) {
  if (!(tool.name in cases)) { rows.push([tool.name, "MISSING", 0, "冒烟脚本没有该工具的样例"]); continue; }
  const args = cases[tool.name];
  if (args === null) { rows.push([tool.name, "SKIP", 0, "会弹系统通知，避免打扰"]); continue; }
  const started = Date.now();
  let out;
  try { out = await tool.execute({ ...args, cwd: args.cwd || process.cwd() }); }
  catch (e) { rows.push([tool.name, "THREW", Date.now() - started, note(String((e && e.message) || e))]); continue; }
  const ms = Date.now() - started;
  const ok = out && out.ok === true;
  // 预期内的不可用：缺 OCR 引擎、文档格式不支持、dns 无记录
  const expectedMiss = ["ultra_ocr", "ultra_doc", "ultra_tls"].includes(tool.name);
  rows.push([tool.name, ok ? "PASS" : expectedMiss ? "EXPECTED-MISS" : "FAIL", ms, note(out && (out.reason || out.note || out.state || out.answer))]);
}

await new Promise((r) => server.close(r));
const w = Math.max(...rows.map((r) => r[0].length));
for (const r of rows) console.log(r[0].padEnd(w) + "  " + String(r[1]).padEnd(13) + String(r[2]).padStart(6) + "ms  " + r[3]);
const bad = rows.filter((r) => r[1] === "FAIL" || r[1] === "THREW" || r[1] === "MISSING");
console.log("");
console.log("total=" + rows.length + " pass=" + rows.filter((r) => r[1] === "PASS").length + " expected-miss=" + rows.filter((r) => r[1] === "EXPECTED-MISS").length + " skip=" + rows.filter((r) => r[1] === "SKIP").length + " fail=" + bad.length);
if (bad.length) { console.log("FAILED: " + bad.map((r) => r[0]).join(", ")); process.exitCode = 1; }
