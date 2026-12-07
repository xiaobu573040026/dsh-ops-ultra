// 测试与构建：跑命令，把几万行日志压成「哪几个用例失败、报什么错、在哪个文件哪一行」。
import fs from "node:fs";
import path from "node:path";
import { run, clip } from "../core/exec.js";
import { currentBase, resolvePath } from "../core/paths.js";

const DEFAULT_TIMEOUT = 120000;
const MAX_TIMEOUT = 600000;
const MAX_FAILURES = 20;
const MAX_MESSAGE = 400;

/** 引号感知的简单分词：支持单双引号，反斜杠不参与转义（与 cmd 行为一致）。 */
function splitArgs(s) {
  const out = [];
  let cur = "";
  let quote = null;
  for (const ch of String(s)) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur !== "") { out.push(cur); cur = ""; }
      continue;
    }
    cur += ch;
  }
  if (cur !== "") out.push(cur);
  return out;
}

/** 没有显式命令时，按仓库里的标记文件猜一个。返回 { file, args, label } 或 null。 */
function detectCommand(base) {
  const has = (p) => {
    try { return fs.existsSync(path.join(base, p)); } catch { return false; }
  };
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(base, "package.json"), "utf8"));
      if (pkg && pkg.scripts && typeof pkg.scripts.test === "string" && pkg.scripts.test.trim() !== "") {
        return { file: "npm", args: ["test"], label: "package.json 的 test 脚本" };
      }
    } catch { /* 解析失败就继续往下猜 */ }
  }
  if (has("Cargo.toml")) return { file: "cargo", args: ["test"], label: "Cargo.toml" };
  if (has("go.mod")) return { file: "go", args: ["test", "./..."], label: "go.mod" };
  if (has("pyproject.toml") || has("pytest.ini") || has("tox.ini") || has("setup.cfg")) {
    return { file: "python", args: ["-m", "pytest", "-q"], label: "pyproject.toml / pytest.ini" };
  }
  if (has("tests") || has("test")) {
    return { file: "python", args: ["-m", "pytest", "-q"], label: "存在 tests 目录" };
  }
  return null;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** node --test 的 TAP 风格汇总行 */
function parseNodeTest(text) {
  const TAP = /^# (tests|pass|fail|skip) (\d+)\s*$/m;
  const tests = text.match(/^\s*ℹ tests (\d+)\s*$/m) || text.match(TAP);
  const pass = text.match(/^\s*ℹ pass (\d+)\s*$/m) || text.match(/^# pass (\d+)\s*$/m);
  const fail = text.match(/^\s*ℹ fail (\d+)\s*$/m) || text.match(/^# fail (\d+)\s*$/m);
  const skip = text.match(/^\s*ℹ skipped (\d+)\s*$/m) || text.match(/^# skip (\d+)\s*$/m);
  if (TAP.exec(text)) return {
    parser: "node-test-tap",
    total: num((text.match(/^# tests (\d+)\s*$/m) || [])[1]),
    passed: num((text.match(/^# pass (\d+)\s*$/m) || [])[1]),
    failed: num((text.match(/^# fail (\d+)\s*$/m) || [])[1]),
    skipped: num((text.match(/^# skip (\d+)\s*$/m) || [])[1]),
  };
  if (!tests && !pass && !fail) return null;
  return {
    parser: "node-test",
    total: num(tests && tests[1]),
    passed: num(pass && pass[1]),
    failed: num(fail && fail[1]),
    skipped: num(skip && skip[1]),
  };
}

/** jest / vitest 的 Tests: 行 */
function parseJest(text) {
  const m = text.match(/Tests:\s+([^\n]+)/) || text.match(/^\s*Tests\s+(.+)$/m);
  if (!m) return null;
  const line = m[1];
  const failed = num((line.match(/(\d+)\s+failed/) || [])[1]);
  const passed = num((line.match(/(\d+)\s+passed/) || [])[1]);
  const skipped = num((line.match(/(\d+)\s+(?:skipped|todo)/) || [])[1]);
  const totalM = line.match(/(\d+)\s+total/) || line.match(/\((\d+)\)/);
  const total = num(totalM && totalM[1]);
  return { parser: "jest", total: total !== null ? total : (passed !== null || failed !== null ? (passed || 0) + (failed || 0) + (skipped || 0) : null), passed, failed, skipped };
}

/** pytest 的 ===== 1 failed, 2 passed in 0.1s ===== */
function parsePytest(text) {
  const m = text.match(/^=+ ([^=\n]*?) in [\d.]+s.*=+$/m) || text.match(/^([\d ,]+(?:failed|passed|error)[^\n]*?) in [\d.]+s/m);
  if (!m) return null;
  const line = m[1];
  const failed = num((line.match(/(\d+)\s+(?:failed|error)/) || [])[1]);
  const passed = num((line.match(/(\d+)\s+passed/) || [])[1]);
  const skipped = num((line.match(/(\d+)\s+skipped/) || [])[1]);
  const total = passed !== null || failed !== null ? (passed || 0) + (failed || 0) + (skipped || 0) : null;
  return { parser: "pytest", total, passed, failed, skipped };
}

/** cargo test 的 test result: FAILED. 2 passed; 1 failed */
function parseCargo(text) {
  const m = text.match(/test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored/);
  if (!m) return null;
  const passed = num(m[2]);
  const failed = num(m[3]);
  const skipped = num(m[4]);
  return { parser: "cargo", total: (passed || 0) + (failed || 0) + (skipped || 0), passed, failed, skipped };
}

/** go test 的 --- FAIL: TestX */
function parseGo(text) {
  const fails = text.match(/^--- FAIL: (\S+)/gm);
  if (!fails && !/^(ok|FAIL)\s+/m.test(text)) return null;
  return { parser: "go", total: null, passed: null, failed: fails ? fails.length : 0, skipped: null };
}

function pickParser(text) {
  return parseNodeTest(text) || parseJest(text) || parsePytest(text) || parseCargo(text) || parseGo(text);
}

/** 失败详情：每个解析器单独抓，抓不到就退回「含 error/FAIL 的行」。 */
function pickFailures(parser, text) {
  const out = [];
  const push = (title, file, line, message) => {
    if (out.length >= MAX_FAILURES) return;
    out.push({
      title: String(title || "").slice(0, 200),
      file: file ? String(file) : null,
      line: num(line),
      message: clip(String(message || "").trim(), MAX_MESSAGE),
    });
  };
  if (parser === "node-test" || parser === "node-test-tap") {
    // 只在「✖ failing tests:」之后找失败详情：之前那一份是运行中打印的进度行，没有文件与行号。
    const seg = text.includes("✖ failing tests:") ? text.split("✖ failing tests:")[1] : text;
    const seen = new Map();
    const add = (title, file, line, message) => {
      const t = String(title).trim();
      if (/^failing tests:?$/.test(t)) return;
      const item = { title: t.slice(0, 200), file: file || null, line: line === undefined ? null : num(line), message: clip(String(message || "").trim(), MAX_MESSAGE) };
      const prev = seen.get(item.title);
      if (!prev || (item.file && !prev.file)) seen.set(item.title, item);
    };
    for (const b of seg.split(/\n(?=\s*✖ )/)) {
      const head = b.match(/^\s*✖ ([^\n(]+?)(?:\s*\([\d.]+ms\))?\s*$/m);
      if (!head) continue;
      const at = b.match(/test at ([^\n]+?):(\d+):\d+/) || b.match(/\(file:\/\/\/?([^)\s]+):(\d+):\d+\)/) || b.match(/at [^(]*\(([^)\s]+):(\d+):\d+\)/);
      const err = b.match(/^\s*((?:AssertionError|Error|TypeError|RangeError|ReferenceError|SyntaxError)[^\n]*)/m);
      // 既没有报错也没有位置，说明只是运行中的状态行，不是失败详情
      if (!err && !at) continue;
      add(head[1], at && at[1].replace(/^file:\/\/\/?/, ""), at && at[2], err ? err[1] : b);
    }
    for (const m of seg.matchAll(/^not ok \d+ - (.+)$/gm)) add(m[1], null, null, "");
    if (seen.size > 0) return [...seen.values()].slice(0, MAX_FAILURES);
  } else if (parser === "jest") {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*(?:●|✕|✗)\s+(.+)$/);
      if (!m) continue;
      const at = lines.slice(i, i + 8).map((x) => x.match(/at .*?\(?([^()\s]+):(\d+):(\d+)\)?/)).find(Boolean);
      push(m[1], at && at[1], at && at[2], lines.slice(i, i + 6).join("\n"));
    }
  } else if (parser === "pytest") {
    for (const line of text.split("\n")) {
      const m = line.match(/^(?:FAILED|ERROR)\s+([^\s:]+(?:::\S+)?)\s*-?\s*(.*)$/);
      if (m) push(m[1], (m[1].match(/^([^:]+::)/) || [])[1] || m[1], null, m[2] || line);
    }
  } else if (parser === "cargo") {
    const seg = text.split(/^failures:$/m).pop() || "";
    for (const line of seg.split("\n")) {
      const m = line.match(/^\s{4}(\S+)\s*$/);
      if (m) push(m[1], null, null, "");
    }
  } else if (parser === "go") {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^--- FAIL: (\S+)/);
      if (!m) continue;
      const at = lines.slice(i, i + 12).map((x) => x.match(/([^\s:]+\.go):(\d+)/)).find(Boolean);
      push(m[1], at && at[1], at && at[2], lines.slice(i, i + 6).join("\n"));
    }
  }
  if (out.length === 0) {
    for (const line of text.split("\n")) {
      if (!/\b(?:FAIL|FAILED|Error:|error\[|Exception)\b/.test(line)) continue;
      push(line.trim().slice(0, 120), null, null, line);
      if (out.length >= MAX_FAILURES) break;
    }
  }
  return out;
}

export async function testAction(params) {
  const p = params || {};
  const base = currentBase();
  const cwd = p.cwd ? resolvePath(base, p.cwd) : base;
  let file = "";
  let args = [];
  let label = "";
  if (typeof p.command === "string" && p.command.trim() !== "") {
    const parts = splitArgs(p.command.trim());
    file = parts[0];
    args = parts.slice(1);
    label = "由参数 command 指定";
  } else {
    const auto = detectCommand(cwd);
    if (!auto) {
      return {
        ok: false, cwd, baseDir: base, reason: "没有显式命令，且这个目录里找不到 package.json 的 test 脚本、Cargo.toml、go.mod、pyproject/pytest.ini 或 tests 目录；请传 command。",
        command: null, parser: null, failures: [], failureCount: 0,
      };
    }
    file = auto.file;
    args = auto.args;
    label = auto.label;
  }
  const tRaw = num(p.timeoutMs);
  const timeoutMs = tRaw === null ? DEFAULT_TIMEOUT : Math.min(MAX_TIMEOUT, Math.max(1000, Math.trunc(tRaw)));
  // 在 node --test 里调用本工具时，NODE_TEST_CONTEXT 会让内层 node --test 切换成 TAP 报告给父进程，
  // 汇总行从「ℹ tests N」变成「# tests N」。清掉它才能拿到和直接运行一致的输出。
  const r = await run(file, args, { cwd, timeoutMs, maxBuffer: 8 * 1024 * 1024, omitEnv: ["NODE_TEST_CONTEXT"] });
  const text = String(r.stdout || "") + "\n" + String(r.stderr || "");
  const summary = pickParser(text);
  const parser = summary ? summary.parser : "generic";
  const failures = pickFailures(parser, text);
  const failedCount = summary && summary.failed !== null ? summary.failed : failures.length;
  const notes = [];
  if (r.timedOut) notes.push("命令在 " + timeoutMs + "ms 超时，输出可能不完整");
  if (!summary) notes.push("没认出测试框架的汇总行，失败项是按关键字挑出来的");
  if (failures.length >= MAX_FAILURES) notes.push("失败项只列前 " + MAX_FAILURES + " 条");
  if (r.error) notes.push("执行器报错：" + r.error);
  return {
    ok: r.ok === true && (failedCount === 0 || failedCount === null),
    cwd, baseDir: base,
    command: [file, ...args].join(" "),
    commandFrom: label,
    exitCode: r.exitCode === undefined ? null : r.exitCode,
    timedOut: r.timedOut === true,
    ms: r.ms,
    parser,
    summary: summary || { parser: "generic", total: null, passed: null, failed: null, skipped: null },
    failureCount: failedCount,
    failures,
    stdoutTail: clip(String(r.stdout || ""), 2000),
    stderrTail: clip(String(r.stderr || ""), 2000),
    note: notes.length > 0 ? notes.join("；") : null,
  };
}
