// 桌面与文档：剪贴板、系统通知、Office/PDF 文本抽取、OCR。
// 全部通过本机 CLI 调用，不引入常驻进程。
import fs from "node:fs";
import path from "node:path";
import { run, clip } from "../core/exec.js";
import { resolvePath } from "../core/paths.js";

const PS = "powershell.exe";

/** 按码点截断：String.slice 会把 emoji 切成半个，输出里就出现替换字符。 */
export function sliceChars(text, limit) {
  const s = String(text ?? "");
  const arr = Array.from(s);
  return arr.length <= limit ? s : arr.slice(0, limit).join("");
}

function psArgs(script) {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script];
}

export async function clipRead(params = {}) {
  const script = "$t = Get-Clipboard -Raw -ErrorAction SilentlyContinue; if ($null -eq $t) { $t = '' }; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t))";
  const r = await run(PS, psArgs(script), { timeoutMs: 15000 });
  if (!r.ok) return { ok: false, exitCode: r.exitCode, reason: clip(r.stderr || r.stdout) };
  const b64 = r.stdout.replace(/\s+/g, "");
  let text = "";
  try { text = Buffer.from(b64, "base64").toString("utf8"); } catch { text = ""; }
  const limit = Math.max(1, Math.min(Number(params.limit) || 20000, 200000));
  return { ok: true, chars: text.length, truncated: text.length > limit, text: sliceChars(text, limit) };
}

export async function clipWrite(params = {}) {
  const text = typeof params.text === "string" ? params.text : "";
  if (!text) return { ok: false, reason: "缺少 text" };
  const b64 = Buffer.from(text, "utf8").toString("base64");
  const script = "$s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64 + "')); Set-Clipboard -Value $s; 'ok'";
  const r = await run(PS, psArgs(script), { timeoutMs: 15000 });
  return { ok: r.ok, chars: text.length, exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr || r.stdout) };
}

export async function notify(params = {}) {
  const title = sliceChars(params.title || "DSH", 64);
  const message = sliceChars(params.message || params.text || "", 512);
  if (!message) return { ok: false, reason: "缺少 message" };
  const payload = Buffer.from(JSON.stringify({ t: title, m: message }), "utf8").toString("base64");
  const script = [
    "$j = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + payload + "')) | ConvertFrom-Json;",
    "Add-Type -AssemblyName System.Windows.Forms;",
    "Add-Type -AssemblyName System.Drawing;",
    "$n = New-Object System.Windows.Forms.NotifyIcon;",
    "$n.Icon = [System.Drawing.SystemIcons]::Information;",
    "$n.Visible = $true;",
    "$n.ShowBalloonTip(4000, $j.t, $j.m, [System.Windows.Forms.ToolTipIcon]::Info);",
    "Start-Sleep -Seconds 4;",
    "$n.Dispose();",
    "'shown'",
  ].join(" ");
  const r = await run(PS, psArgs(script), { timeoutMs: 20000 });
  return { ok: r.ok, shown: r.ok, title, chars: message.length, exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr || r.stdout) };
}

const EXTRACT_PY = [
  "import sys, json, os",
  "path = sys.argv[1]",
  "ext = os.path.splitext(path)[1].lower()",
  "out = {'ok': True, 'path': path, 'kind': ext}",
  "try:",
  "    if ext == '.docx':",
  "        import docx",
  "        d = docx.Document(path)",
  "        out['paragraphs'] = [p.text for p in d.paragraphs if p.text.strip()]",
  "        out['tables'] = [[[c.text for c in row.cells] for row in t.rows] for t in d.tables]",
  "    elif ext == '.xlsx':",
  "        import openpyxl",
  "        wb = openpyxl.load_workbook(path, data_only=True)",
  "        sheets = {}",
  "        for ws in wb.worksheets:",
  "            rows = []",
  "            for row in ws.iter_rows(values_only=True):",
  "                if any(v is not None for v in row):",
  "                    rows.append(['' if v is None else str(v) for v in row])",
  "            sheets[ws.title] = rows",
  "        out['sheets'] = sheets",
  "    elif ext == '.pptx':",
  "        from pptx import Presentation",
  "        p = Presentation(path)",
  "        slides = []",
  "        for i, s in enumerate(p.slides):",
  "            texts = [sh.text for sh in s.shapes if hasattr(sh, 'text') and sh.text.strip()]",
  "            slides.append({'index': i + 1, 'texts': texts})",
  "        out['slides'] = slides",
  "    elif ext == '.pdf':",
  "        from pypdf import PdfReader",
  "        r = PdfReader(path)",
  "        out['pages'] = [(pg.extract_text() or '') for pg in r.pages]",
  "        out['pageCount'] = len(r.pages)",
  "    else:",
  "        out = {'ok': False, 'reason': '不支持的扩展名：' + ext, 'hint': '支持 .docx/.xlsx/.pptx/.pdf'}",
  "except ImportError as e:",
  "    out = {'ok': False, 'reason': '缺少 python 包：' + str(e), 'hint': 'pip install python-docx openpyxl python-pptx pypdf'}",
  "except Exception as e:",
  "    out = {'ok': False, 'reason': type(e).__name__ + ': ' + str(e)}",
  "print(json.dumps(out, ensure_ascii=False))",
].join("\n");

export async function docExtract(params = {}) {
  const file = resolvePath(params.cwd, params.file || params.path || "");
  if (!fs.existsSync(file)) return { ok: false, reason: "文件不存在：" + file };
  const b64 = Buffer.from(EXTRACT_PY, "utf8").toString("base64");
  const code = "import base64;exec(base64.b64decode('" + b64 + "').decode('utf8'))";
  // clip:false：提取结果是 JSON，被截断后 JSON.parse 必失败
  const r = await run("python", ["-X", "utf8", "-c", code, file], { timeoutMs: 120000, maxBuffer: 64 * 1024 * 1024, clip: false });
  if (!r.ok && !r.stdout.trim()) {
    return { ok: false, backend: "python", exitCode: r.exitCode, reason: clip(r.stderr || r.stdout), hint: "需要本机 python 3.8+；Windows 可 winget install Python.Python.3.12" };
  }
  try {
    const parsed = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
    parsed.bytes = fs.statSync(file).size;
    return parsed;
  } catch (e) {
    return { ok: false, backend: "python", reason: "解析 python 输出失败", raw: clip(r.stdout + r.stderr) };
  }
}

export async function ocrImage(params = {}) {
  const file = resolvePath(params.cwd, params.file || params.path || "");
  if (!fs.existsSync(file)) return { ok: false, reason: "图片不存在：" + file };
  const probe = await run("tesseract", ["--version"], { timeoutMs: 10000 });
  if (!probe.ok) {
    return { ok: false, backend: "missing", reason: "本机没有 tesseract。", hint: "Windows: winget install UB-Mannheim.TesseractOCR；macOS: brew install tesseract；Ubuntu: apt install tesseract-ocr tesseract-ocr-chi-sim" };
  }
  const lang = String(params.lang || "chi_sim+eng");
  const r = await run("tesseract", [file, "stdout", "-l", lang], { timeoutMs: 120000 });
  const text = r.stdout.replace(/\r/g, "").trim();
  return { ok: r.ok, backend: "tesseract", file, lang, chars: text.length, text: clip(text), exitCode: r.exitCode, reason: r.ok ? null : clip(r.stderr) };
}