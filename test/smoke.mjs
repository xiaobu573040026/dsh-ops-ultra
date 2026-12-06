// 手动冒烟：逐个调用真实后端，打印摘要。不参与 npm test。
import { structuredSearch } from "../lib/tools/sense.js";
import { gitAction } from "../lib/tools/git.js";
import { portList } from "../lib/tools/net.js";
import { hashAction } from "../lib/tools/data.js";
import { lockAction } from "../lib/tools/govern.js";
import { capabilityReport } from "../lib/core/caps.js";

const line = (k, v) => console.log(k.padEnd(12), typeof v === "string" ? v : JSON.stringify(v));

const caps = await capabilityReport(true);
line("caps.present", caps.present.join(","));
line("caps.missing", caps.missing.join(","));

const s = await structuredSearch({ pattern: "tools.register($$$A)", language: "js", path: "lib", limit: 3 });
line("search", { ok: s.ok, structured: s.structured, hits: s.count });

const g = await gitAction({ action: "status" });
line("git", { ok: g.ok, clean: /working tree clean/.test(String(g.output)) });

const p = await portList({});
line("ports", { ok: p.ok, listening: p.count });

const h = await hashAction({ text: "abc" });
line("hash", h.digest.slice(0, 16) + "...");

const l = lockAction({ action: "list" });
line("locks", { ok: l.ok, count: l.count });

console.log("\nSMOKE DONE");