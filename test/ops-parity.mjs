// 能力对位测试：OPS 有的每一项，在这里都要能跑通并且结果可核对。
// 与 smoke-all.mjs 的区别：那边测「工具注册与调用不炸」，这边测「语义对不对」——
// 比如 remove 必须真的删掉、replace 必须保住 UTF-16 编码、batch 的冲突必须被拦下。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { filesAction, writeAction, statAction, diffAction } from "../lib/tools/files.js";
import { pathopAction, batchAction } from "../lib/tools/pathop.js";
import { replaceAction } from "../lib/tools/replace.js";
import { globAction, grepAction } from "../lib/tools/globgrep.js";
import { tableAction } from "../lib/tools/table.js";
import { shAction } from "../lib/tools/sh.js";
import { resultAction } from "../lib/tools/result.js";
import { resolveCommand } from "../lib/core/exec.js";

let pass = 0;
let fail = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; fails.push(name + " :: " + (detail || "")); console.log("FAIL " + name + " :: " + (detail || "")); }
}

const tmpRoot = path.join(process.cwd(), "work", "tmp", "parity");
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(tmpRoot, "sub"), { recursive: true });
const cwd = path.join("work", "tmp", "parity");

// ---------- fixture ----------
const utf8Text = "line one\nline two\nline three\n";
fs.writeFileSync(path.join(tmpRoot, "a.txt"), utf8Text);
fs.writeFileSync(path.join(tmpRoot, "b.txt"), "line one\nline two changed\nline three\n");
fs.writeFileSync(path.join(tmpRoot, "sub", "c.js"), "export function alpha() { return 1; }\nconst beta = () => 2;\n");
fs.writeFileSync(path.join(tmpRoot, "sub", "d.js"), "import x from 'y';\nclass Gamma {}\n");
// UTF-16LE（带 BOM）：replace 必须原编码回写
fs.writeFileSync(path.join(tmpRoot, "u16.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hello 中文 world", "utf16le")]));
// GBK 编码的 CSV：表头「中文,A」+ 数据行「x,B」。这也是 OPS 会直接跳过的那类文件
const gbk = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from(",A\nx,B\n", "latin1")]);
fs.writeFileSync(path.join(tmpRoot, "gbk.csv"), gbk);
// 第二份 GBK：给 replace 用例折腾，避免把表格用例的 fixture 改掉
fs.writeFileSync(path.join(tmpRoot, "gbk2.csv"), gbk);
fs.writeFileSync(path.join(tmpRoot, "quoted.csv"), 'a,b\n"x,1","y\n2"\n"he said ""hi""",z\n');
// 空目录：只靠文件索引推不出它存在，目录查询必须真走一遍
fs.mkdirSync(path.join(tmpRoot, "sub", "empty"), { recursive: true });
// 3 MiB 文件：验分块流式哈希（不整读到堆）
const bigBuf = Buffer.alloc(3 * 1024 * 1024, 7);
fs.writeFileSync(path.join(tmpRoot, "big.bin"), bigBuf);

// ---------- ultra_files ----------
const rFiles = filesAction({ cwd, files: [{ path: "a.txt", limit: 2 }, { path: "a.txt", offset: 3 }, { path: "u16.txt" }] });
check("files: 读到 3 个条目", rFiles.files && rFiles.files.length === 3, JSON.stringify(rFiles.reason || rFiles).slice(0, 200));
check("files: limit 生效", rFiles.files[0].returned === 2, "returned=" + rFiles.files[0].returned);
check("files: offset 续读", rFiles.files[1].lines[0].includes("line three"), JSON.stringify(rFiles.files[1]));
check("files: UTF-16 被识别", rFiles.files[2].encoding === "utf16le", rFiles.files[2].encoding);
check("files: 给出 revision", typeof rFiles.files[0].revision === "string" && rFiles.files[0].revision.length === 16, rFiles.files[0].revision);
const rHex = filesAction({ cwd, files: [{ path: "a.txt", view: "hex", limit: 1 }] });
check("files: hex 视图", rHex.files[0].lines[0].includes("6c 69 6e 65") && rHex.files[0].lines[0].startsWith("00000000"), rHex.files[0].lines[0]);
check("files: 超上限拒绝", filesAction({ cwd, files: Array.from({ length: 65 }, (_, i) => ({ path: "f" + i + ".txt" })) }).ok === false, "65 个应被拒（上限 64）");
check("files: 不存在的文件逐项报错", filesAction({ cwd, files: [{ path: "nope.txt" }, { path: "a.txt" }] }).files.length === 2);

// ---------- ultra_stat ----------
const rStat = statAction({ cwd, paths: ["a.txt", "sub", "u16.txt"], hash: true });
check("stat: 文件类型", rStat.entries[0].type === "file", rStat.entries[0].type);
check("stat: 目录类型", rStat.entries[1].type === "dir", rStat.entries[1].type);
check("stat: sha256", typeof rStat.entries[0].hash === "string" && rStat.entries[0].hash.length === 64, rStat.entries[0].hash);
check("stat: modifiedMs 是毫秒", rStat.entries[0].modifiedMs > 1600000000000, String(rStat.entries[0].modifiedMs));
const rStatLink = statAction({ cwd, paths: ["link.txt"] });
check("stat: 缺失路径逐项报错", rStatLink.entries[0].missing === true || rStatLink.entries[0].reason, JSON.stringify(rStatLink.entries[0]).slice(0, 120));

// ---------- ultra_diff ----------
const rDiff = diffAction({ cwd, fileA: "a.txt", fileB: "b.txt" });
check("diff: 判定不同", rDiff.identical === false, String(rDiff.identical));
check("diff: 各 1 行变动", rDiff.stat.added === 1 && rDiff.stat.removed === 1, JSON.stringify(rDiff.stat));
check("diff: unified 带 -/+", rDiff.unified.includes("-line two") && rDiff.unified.includes("+line two changed"), rDiff.unified);
check("diff: hunk 有行号", Array.isArray(rDiff.hunks) && rDiff.hunks.length === 1 && typeof rDiff.hunks[0].aStart === "number", JSON.stringify(rDiff.hunks).slice(0, 160));
const rDiffSame = diffAction({ cwd, textA: "x\ny", textB: "x\ny" });
check("diff: 相同文本", rDiffSame.identical === true, String(rDiffSame.identical));
const rDiffCR = diffAction({ cwd, textA: "a\r\nb", textB: "a\nb" });
check("diff: CRLF 默认不算差异", rDiffCR.identical === true, String(rDiffCR.identical));

// ---------- ultra_pathop ----------
fs.mkdirSync(path.join(tmpRoot, "ops"), { recursive: true });
fs.writeFileSync(path.join(tmpRoot, "ops", "src.txt"), "payload");
const rCopy = pathopAction({ cwd, action: "copy", paths: ["ops/src.txt"], to: "ops/dst.txt" });
check("pathop: copy 成功", rCopy.succeeded === 1 && fs.existsSync(path.join(tmpRoot, "ops", "dst.txt")), JSON.stringify(rCopy.results[0]));
const rCopyAgain = pathopAction({ cwd, action: "copy", paths: ["ops/src.txt"], to: "ops/dst.txt" });
check("pathop: 已存在即拒", rCopyAgain.failed === 1 && /已存在/.test(rCopyAgain.results[0].reason), rCopyAgain.results[0].reason);
const rCopyForce = pathopAction({ cwd, action: "copy", paths: ["ops/src.txt"], to: "ops/dst.txt", overwrite: true });
check("pathop: overwrite 生效", rCopyForce.succeeded === 1, JSON.stringify(rCopyForce.results[0]));
const rMove = pathopAction({ cwd, action: "move", paths: ["ops/dst.txt"], to: "ops/moved.txt" });
check("pathop: move 成功", rMove.succeeded === 1 && !fs.existsSync(path.join(tmpRoot, "ops", "dst.txt")), JSON.stringify(rMove.results[0]));
const rDirNoRec = pathopAction({ cwd, action: "copy", paths: ["sub"], to: "ops/subcopy" });
check("pathop: 目录需 recursive", rDirNoRec.failed === 1 && /recursive/.test(rDirNoRec.results[0].reason), rDirNoRec.results[0].reason);
const rDirRec = pathopAction({ cwd, action: "copy", paths: ["sub"], to: "ops/subcopy", recursive: true });
check("pathop: 目录递归 copy", rDirRec.succeeded === 1 && fs.existsSync(path.join(tmpRoot, "ops", "subcopy", "c.js")), JSON.stringify(rDirRec.results[0]).slice(0, 160));
const rMulti = pathopAction({ cwd, action: "copy", paths: ["a.txt", "b.txt"], to: "ops" });
check("pathop: 多源进目录", rMulti.succeeded === 2 && fs.existsSync(path.join(tmpRoot, "ops", "a.txt")), JSON.stringify(rMulti.results.map((r) => r.to)));
const rMultiBad = pathopAction({ cwd, action: "copy", paths: ["a.txt", "b.txt"], to: "ops/a.txt" });
check("pathop: 多源目标非目录被拒", rMultiBad.ok === false && /已存在目录/.test(rMultiBad.reason), rMultiBad.reason);
const rDry = pathopAction({ cwd, action: "remove", paths: ["ops/moved.txt"], dryRun: true });
check("pathop: dryRun 不删", rDry.results[0].ok === true && fs.existsSync(path.join(tmpRoot, "ops", "moved.txt")), JSON.stringify(rDry.results[0]));
const rRm = pathopAction({ cwd, action: "remove", paths: ["ops/moved.txt"] });
check("pathop: remove 真删", rRm.succeeded === 1 && !fs.existsSync(path.join(tmpRoot, "ops", "moved.txt")), JSON.stringify(rRm.results[0]));
const rGuard = pathopAction({ cwd, action: "remove", paths: ["ops/src.txt"], protect: ["ops"] });
check("pathop: 保护路径命中", rGuard.failed === 1 && /保护路径/.test(rGuard.results[0].reason), rGuard.results[0].reason);

// ---------- ultra_batch ----------
fs.writeFileSync(path.join(tmpRoot, "p1.txt"), "1");
fs.writeFileSync(path.join(tmpRoot, "p2.txt"), "2");
const absRoot = tmpRoot;
const rPlan = batchAction({ action: "plan", root: absRoot, operations: [{ op: "copy", path: "p1.txt", to: "q1.txt" }, { op: "copy", path: "p2.txt", to: "q2.txt" }] });
check("batch: plan 出 id", rPlan.ok === true && typeof rPlan.id === "string", JSON.stringify(rPlan.reason));
check("batch: plan 不落盘", !fs.existsSync(path.join(tmpRoot, "q1.txt")), "q1 不该存在");
const rResume = batchAction({ action: "resume", root: absRoot, id: rPlan.id });
check("batch: resume 执行", rResume.succeeded === 2 && fs.existsSync(path.join(tmpRoot, "q1.txt")), JSON.stringify(rResume.results));
const rPlanConflict = batchAction({ action: "plan", root: absRoot, operations: [{ op: "copy", path: "p1.txt", to: "q1.txt" }] });
check("batch: 预检拦下已存在", rPlanConflict.ok === false && rPlanConflict.blocked === 1, JSON.stringify(rPlanConflict.preflight && rPlanConflict.preflight[0].errors));
const rPlanDup = batchAction({ action: "plan", root: absRoot, operations: [{ op: "copy", path: "p1.txt", to: "same.txt" }, { op: "copy", path: "p2.txt", to: "same.txt" }] });
check("batch: 预检拦下同目标", rPlanDup.blocked === 1 && rPlanDup.preflight[0].warnings.length === 1, JSON.stringify(rPlanDup.preflight && rPlanDup.preflight.map((r) => [r.errors, r.warnings])));
const rPlanRelRoot = batchAction({ action: "plan", root: "work/tmp", operations: [{ op: "copy", path: "x", to: "y" }] });
check("batch: 相对 root 被拒", rPlanRelRoot.ok === false && /绝对路径/.test(rPlanRelRoot.reason), rPlanRelRoot.reason);
const rRun = batchAction({ action: "run", root: absRoot, operations: [{ op: "copy", path: "p1.txt", to: "r1.txt" }, { op: "copy", path: "nope.txt", to: "r2.txt" }] });
check("batch: run 跳过坏项并报告", rRun.succeeded === 1 && rRun.failed === 1, JSON.stringify(rRun.results.map((r) => [r.ok, r.reason])));

// ---------- ultra_write ----------
const rWriteNew = writeAction({ cwd, path: "w1.txt", content: "alpha\nbeta\n" });
check("write: content 新建", rWriteNew.ok === true && rWriteNew.wrote === 1 && fs.readFileSync(path.join(tmpRoot, "w1.txt"), "utf8") === "alpha\nbeta\n", JSON.stringify(rWriteNew.files));
const rWriteStale = writeAction({ cwd, path: "w1.txt", content: "x", expectedRevision: "0000000000000000" });
check("write: revision 不匹配拒写", rWriteStale.ok === false && /revision 不匹配/.test(rWriteStale.files[0].reason) && fs.readFileSync(path.join(tmpRoot, "w1.txt"), "utf8") === "alpha\nbeta\n", JSON.stringify(rWriteStale.files[0]));
const revW1 = rWriteNew.files[0].revisionAfter;
const rWriteEdit = writeAction({ cwd, path: "w1.txt", edits: [{ find: "beta", replace: "BETA" }], expectedRevision: revW1 });
check("write: edits 精确替换 + revision 通过", rWriteEdit.ok === true && fs.readFileSync(path.join(tmpRoot, "w1.txt"), "utf8") === "alpha\nBETA\n", JSON.stringify(rWriteEdit.files[0]));
const rWriteDup = writeAction({ cwd, path: "w1.txt", edits: [{ find: "a", replace: "A" }] });
check("write: 命中不唯一则整体失败", rWriteDup.ok === false && /不唯一/.test(rWriteDup.files[0].reason) && fs.readFileSync(path.join(tmpRoot, "w1.txt"), "utf8") === "alpha\nBETA\n", JSON.stringify(rWriteDup.files[0].reason));
const rWriteAll = writeAction({ cwd, path: "w1.txt", edits: [{ find: "a", replace: "A", all: true }] });
check("write: all:true 全替换", rWriteAll.ok === true && fs.readFileSync(path.join(tmpRoot, "w1.txt"), "utf8") === "AlphA\nBETA\n", JSON.stringify(rWriteAll.files[0]));
const rWriteMulti = writeAction({ cwd, files: [{ path: "w1.txt", content: "one" }, { path: "new/../w1.txt", content: "two", expectedRevision: "absent" }] });
check("write: files 逐项独立成败", rWriteMulti.ok === false && rWriteMulti.wrote === 1 && rWriteMulti.failed === 1, JSON.stringify(rWriteMulti.files.map((f) => [f.ok, f.reason])));
const rWriteDry = writeAction({ cwd, path: "w2.txt", content: "zz", dryRun: true });
check("write: dryRun 不落盘且给 effect", rWriteDry.files[0].effect === "create" && !fs.existsSync(path.join(tmpRoot, "w2.txt")), JSON.stringify(rWriteDry.files[0]));

// ---------- ultra_replace ----------
const rPrev = replaceAction({ cwd, pattern: "line two", replacement: "LINE TWO", path: "a.txt" });
check("replace: 默认 dryRun", rPrev.dryRun === true && fs.readFileSync(path.join(tmpRoot, "a.txt"), "utf8").includes("line two"), JSON.stringify(rPrev.files[0] || rPrev));
check("replace: 预览有上下文", typeof rPrev.files[0].preview === "string" && rPrev.files[0].preview.includes("line two"), String(rPrev.files[0].preview));
const rWrite = replaceAction({ cwd, pattern: "line two", replacement: "LINE TWO", path: "a.txt", dryRun: false });
check("replace: 写盘生效", rWrite.wrote === true && fs.readFileSync(path.join(tmpRoot, "a.txt"), "utf8").includes("LINE TWO"), JSON.stringify(rWrite.files[0]));
check("replace: 写下 revisionAfter", typeof rWrite.files[0].revisionAfter === "string" && rWrite.files[0].revisionAfter !== rWrite.files[0].revisionBefore, JSON.stringify([rWrite.files[0].revisionBefore, rWrite.files[0].revisionAfter]));
const rU16 = replaceAction({ cwd, pattern: "world", replacement: "WORLD", path: "u16.txt", dryRun: false });
const u16raw = fs.readFileSync(path.join(tmpRoot, "u16.txt"));
check("replace: UTF-16 保留 BOM", u16raw[0] === 0xff && u16raw[1] === 0xfe, "首字节 " + u16raw[0].toString(16) + " " + u16raw[1].toString(16));
check("replace: UTF-16 内容已改", u16raw.toString("utf16le").includes("WORLD"), u16raw.toString("utf16le").slice(0, 40));
const rGbk = replaceAction({ cwd, pattern: "A", replacement: "B", path: "gbk2.csv", dryRun: false });
check("replace: GB18030 默认拒写", rGbk.failures.length === 1 && /GB18030/.test(rGbk.failures[0].reason), rGbk.failures[0] && rGbk.failures[0].reason);
const rGbk2 = replaceAction({ cwd, pattern: "A", replacement: "B", path: "gbk2.csv", dryRun: false, allowReencode: true });
check("replace: allowReencode 才转写", rGbk2.wrote === true && rGbk2.files[0].encodingChanged === true, JSON.stringify(rGbk2.files[0] || rGbk2.failures));
const rRegexRep = replaceAction({ cwd, text: "x", pattern: "l(ine) (one)", replacement: "L$1_$2", path: "a.txt", regex: true, dryRun: false });
check("replace: 正则捕获组", fs.readFileSync(path.join(tmpRoot, "a.txt"), "utf8").includes("L_ine_one") || fs.readFileSync(path.join(tmpRoot, "a.txt"), "utf8").includes("Line_one"), fs.readFileSync(path.join(tmpRoot, "a.txt"), "utf8").split("\n")[0]);

// ---------- ultra_glob ----------
// pathop 那几条用例把 sub 复制成了 ops/subcopy，这里先清掉，否则 glob 会数到 4 个 js 文件
fs.rmSync(path.join(tmpRoot, "ops"), { recursive: true, force: true });
const rGlob = globAction({ cwd, pattern: ["**/*.js"] });
check("glob: 递归命中", rGlob.total === 2 && rGlob.matches.some((m) => m.path.endsWith("c.js")), JSON.stringify(rGlob.matches));
const rGlobEx = globAction({ cwd, pattern: ["**/*.js", "!**/d.js"] });
check("glob: ! 排除生效", rGlobEx.total === 1, JSON.stringify(rGlobEx.matches));
const rGlobDet = globAction({ cwd, pattern: ["*.txt"], outputMode: "details", sort: "size" });
check("glob: details 带大小", typeof rGlobDet.matches[0].bytes === "number", JSON.stringify(rGlobDet.matches[0]));
const rGlobPage = globAction({ cwd, pattern: ["*"], limit: 1, offset: 2 });
check("glob: 分页", rGlobPage.returned === 1 && rGlobPage.total > 1, JSON.stringify([rGlobPage.total, rGlobPage.returned, rGlobPage.nextOffset]));
const rGlobPrefix = globAction({ cwd, pattern: "sub/**/*.js" });
check("glob: 前缀裁剪只走子目录", rGlobPrefix.startDir === "sub" && rGlobPrefix.dirsVisited <= 2, JSON.stringify({ startDir: rGlobPrefix.startDir, dirsVisited: rGlobPrefix.dirsVisited, total: rGlobPrefix.total }));
const rGlobHidden = globAction({ cwd, pattern: ["*"] });
check("glob: 默认不含点目录", rGlobHidden.matches.every((m) => !m.path.includes("/.")), JSON.stringify(rGlobHidden.matches.map((m) => m.path)));

// ---------- ultra_grep ----------
const rGrep = grepAction({ cwd, pattern: "function|class", glob: ["**/*.js"], outputMode: "content" });
check("grep: content 命中", rGrep.returned >= 2, JSON.stringify(rGrep.matches));
check("grep: 带行号列号", typeof rGrep.matches[0].line === "number" && typeof rGrep.matches[0].column === "number", JSON.stringify(rGrep.matches[0]));
const rGrepCount = grepAction({ cwd, pattern: "line", glob: ["*.txt"], outputMode: "count" });
check("grep: count 模式", rGrepCount.matches.every((m) => typeof m.count === "number"), JSON.stringify(rGrepCount.matches));
// UTF-16 文件对 grep 是「含 NUL 的二进制」—— 这是 grep 的已知边界（要读 UTF-16 请走 ultra_files）
check("grep: 跳过二进制（含 UTF-16）", rGrepCount.skippedFiles.binary >= 1, JSON.stringify(rGrepCount.skippedFiles));
const rGrepDef = grepAction({ cwd, pattern: ".", glob: ["**/*.js"], outputMode: "definitions" });
check("grep: definitions 只回声明", rGrepDef.matches.length >= 2 && rGrepDef.matches.every((m) => m.kind), JSON.stringify(rGrepDef.matches));
const rGrepCtx = grepAction({ cwd, pattern: "line two", glob: ["*.txt"], outputMode: "content", contextBefore: 1, contextAfter: 1 });
check("grep: 前后文", rGrepCtx.matches[0].contextBefore.length === 1, JSON.stringify(rGrepCtx.matches[0] && rGrepCtx.matches[0].contextBefore));
const rGrepLb = grepAction({ cwd, pattern: "line", glob: ["*.txt"], exactTotal: false, limit: 2 });
check("grep: exactTotal:false 给下界", rGrepLb.matchedObserved === null && typeof rGrepLb.matchedLowerBound === "number", JSON.stringify([rGrepLb.matchedObserved, rGrepLb.matchedLowerBound, rGrepLb.scanComplete]));

// ---------- ultra_table ----------
const rTable = tableAction({ cwd, path: "quoted.csv" });
check("table: 引号内逗号不当分隔", rTable.rows[0]["a"] === "x,1", JSON.stringify(rTable.rows[0]));
check("table: 引号内换行不切行", rTable.rows[0]["b"] === "y\n2", JSON.stringify(rTable.rows[0]["b"]));
check("table: 转义引号", rTable.rows[1]["a"] === 'he said "hi"', JSON.stringify(rTable.rows[1]));
check("table: 列名与宽度", rTable.width === 2 && rTable.columns.length === 2, JSON.stringify(rTable.columns));
const rTableGbk = tableAction({ cwd, path: "gbk.csv" });
check("table: GBK CSV 能读", rTableGbk.ok === true && String(rTableGbk.source || "").includes("gb18030") && rTableGbk.rows[0]["中文"] === "x", JSON.stringify({ src: rTableGbk.source, cols: (rTableGbk.columns || []).map((c) => c.name), row: rTableGbk.rows && rTableGbk.rows[0], reason: rTableGbk.reason }));
const rTableSel = tableAction({ cwd, text: "n,v\nx,1\ny,2\nz,3", columns: ["v"], limit: 2, offset: 2 });
check("table: 列选择 + 分页", rTableSel.returned === 2 && Object.keys(rTableSel.rows[0]).join() === "v" && rTableSel.rows[0].v === "2", JSON.stringify(rTableSel.rows));

// ---------- ultra_sh ----------
const rShNoPwsh = await shAction({ cwd, action: "run", shell: "pwsh", command: "Write-Output x" });
check("sh: 缺 pwsh 时如实报可用 shell", rShNoPwsh.ok === false && Array.isArray(rShNoPwsh.available) && rShNoPwsh.available.includes("powershell"), JSON.stringify(rShNoPwsh));
const rSh = await shAction({ cwd, action: "run", command: "Write-Output 'hello-parity'" });
check("sh: 同步执行", rSh.exitCode === 0 && rSh.stdout.includes("hello-parity"), JSON.stringify({ code: rSh.exitCode, out: rSh.stdout, err: rSh.stderr }));
const rShFail = await shAction({ cwd, action: "run", command: "Write-Error 'boom'; exit 3" });
check("sh: 非零退出如实报", rShFail.exitCode === 3 && rShFail.ok === false, JSON.stringify({ code: rShFail.exitCode, ok: rShFail.ok }));
check("sh: stderr 被收集", (rShFail.stderr || "").length > 0, String(rShFail.stderr).slice(0, 80));
const rShTimeout = await shAction({ cwd, action: "run", command: "Start-Sleep -Seconds 10", timeoutMs: 1200 });
check("sh: 超时被杀", rShTimeout.timedOut === true, JSON.stringify({ timedOut: rShTimeout.timedOut, reason: rShTimeout.reason }));
const rShSpill = await shAction({ cwd, action: "run", command: "(1..5000 | ForEach-Object { 'row-' + $_ }) -join \"`n\"", maxOutputBytes: 4096, inlineLimitBytes: 2048 });
check("sh: 大输出落盘 spill", rShSpill.truncated === true && rShSpill.spillFile && fs.existsSync(rShSpill.spillFile), JSON.stringify({ truncated: rShSpill.truncated, spill: rShSpill.spillFile }));
check("sh: 输出摘要给行数", (rShSpill.stdoutSummary || {}).lines > 4000, JSON.stringify(rShSpill.stdoutSummary || rShSpill.reason));
const rShJson = await shAction({ cwd, action: "run", command: "'{\"a\":1,\"b\":[1,2,3]}'" });
check("sh: JSON 形状摘要", rShJson.stdoutSummary.json && rShJson.stdoutSummary.json.keys.includes("a"), JSON.stringify(rShJson.stdoutSummary.json));
const rBg = await shAction({ cwd, action: "run", background: true, command: "Start-Sleep -Seconds 2; Write-Output 'bg-done'" });
check("sh: 后台返回 jobId", rBg.background === true && typeof rBg.id === "string", JSON.stringify(rBg));
const rList = await shAction({ cwd, action: "list" });
check("sh: list 含该作业", rList.runs.some((r) => r.id === rBg.id), JSON.stringify(rList.runs.map((r) => r.id)));
const rWait = await shAction({ cwd, action: "wait", jobId: rBg.id, timeoutMs: 8000 });
check("sh: wait 到退出并取回输出", rWait.running === false && rWait.output.includes("bg-done"), JSON.stringify({ running: rWait.running, out: rWait.output.slice(0, 60) }));
const rLogs = await shAction({ cwd, action: "logs", jobId: rBg.id });
check("sh: logs 增量读", typeof rLogs.chunk === "string" && rLogs.bytesTotal >= 0, JSON.stringify({ bytes: rLogs.bytesTotal, chunk: rLogs.chunk.length }));
const rBgLong = await shAction({ cwd, action: "run", background: true, command: "Start-Sleep -Seconds 30" });
const rKill = await shAction({ cwd, action: "kill", jobId: rBgLong.id });
check("sh: kill 进程树", rKill.killed === true, JSON.stringify(rKill));
const rScript = await shAction({ cwd, action: "run", script: "$x = 2 + 3; Write-Output ('sum=' + $x)" });
check("sh: script 模式", rScript.stdout.includes("sum=5"), JSON.stringify({ out: rScript.stdout, err: rScript.stderr }));

// ---------- ultra_result ----------
const big = Array.from({ length: 300 }, (_, i) => ({ id: i, name: "n" + i, blob: "x".repeat(200) }));
const rPut = resultAction({ cwd, action: "put", items: big, fields: ["id", "name"] });
check("result: put 出 id", rPut.ok === true && typeof rPut.id === "string", JSON.stringify(rPut.reason));
const rPage = resultAction({ cwd, action: "page", id: rPut.id, limit: 50 });
check("result: page 返回切片", rPage.returned === 50 && rPage.total === 300, JSON.stringify([rPage.returned, rPage.total]));
check("result: fields 生效", Object.keys(rPage.items[0]).join() === "id,name", JSON.stringify(rPage.items[0]));
const rPageTight = resultAction({ cwd, action: "page", id: rPut.id, limit: 1000, maxBytes: 600 });
check("result: 字节预算截断", rPageTight.truncated === true && rPageTight.nextOffset > 1, JSON.stringify([rPageTight.returned, rPageTight.truncatedBy]));
const rRelease = resultAction({ cwd, action: "release", id: rPut.id });
check("result: release", rRelease.released === true && resultAction({ cwd, action: "page", id: rPut.id }).ok === false, JSON.stringify(rRelease));

// ---------- glob 目录发现 + stat 流式哈希 ----------
const rDir = globAction({ cwd, pattern: ["sub/**"], kind: "directory", outputMode: "details" });
check("glob: kind=directory 列到空目录", (rDir.matches || []).some((m) => m.path === "sub/empty"), JSON.stringify(rDir.matches || rDir.reason).slice(0, 200));
check("glob: 目录项带 kind", (rDir.matches || []).length > 0 && (rDir.matches || []).every((m) => m.kind === "directory"), JSON.stringify(rDir.matches || rDir.reason).slice(0, 200));
check("glob: kind 非法被拒", globAction({ cwd, pattern: ["*"], kind: "dir" }).ok === false, "应拒绝 kind=dir");
const rAllKind = globAction({ cwd, pattern: ["sub/**"], kind: "all", outputMode: "details" });
check("glob: kind=all 文件与目录都在", (rAllKind.matches || []).some((m) => m.kind === "file") && (rAllKind.matches || []).some((m) => m.kind === "directory"), JSON.stringify((rAllKind.matches || []).map((m) => m.path + ":" + m.kind)).slice(0, 200));
const rBigStat = statAction({ cwd, paths: ["big.bin"], hash: true });
check("stat: 大文件哈希与整读一致", rBigStat.entries[0].hash === crypto.createHash("sha256").update(bigBuf).digest("hex"), JSON.stringify(rBigStat.entries[0]).slice(0, 160));

// ---------- 命令解析（防 Windows shim 竞态回归） ----------
const agPath = await resolveCommand("ast-grep");
const agOk = agPath === null
  || (path.isAbsolute(agPath) && (process.platform !== "win32" || /\.(cmd|bat|exe|com)$/i.test(agPath)));
check("exec: resolveCommand 返回可直接 spawn 的绝对路径", agOk, String(agPath));

// 并行跑 119 个测试时同一命令会被并发解析多次；没缓存就是 N 条 where 抢预算，
// 一旦超时，ast-grep 会被误判为不存在并退到已废弃的 sg（打印 deprecation、退出码语义不同）。
const tCache = Date.now();
const agPath2 = await resolveCommand("ast-grep");
const cacheMs = Date.now() - tCache;
check(
  "exec: resolveCommand 命中进程内缓存（第二次不再 spawn where）",
  agPath2 === agPath && cacheMs < 100,
  `first=${agPath} second=${agPath2} ms=${cacheMs}`,
);

// ---------- 汇总 ----------
fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log("\n=== parity: total=" + (pass + fail) + " pass=" + pass + " fail=" + fail + " ===");
if (fail) { console.log("失败项：\n" + fails.join("\n")); process.exit(1); }
