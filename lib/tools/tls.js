// 证书与 DNS：查 TLS 证书到期/签发者/SAN、解析 A/MX/TXT/CNAME。
// 证书检查一律 rejectUnauthorized:false —— 目标是「读证书」，不是「验证客户端信任链」，但会把 authorized 一并返回。
import tls from "node:tls";
import dns from "node:dns/promises";

function clampInt(value, def, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function daysUntil(dateStr) {
  const t = Date.parse(dateStr);
  if (!Number.isFinite(t)) return null;
  return Math.round((t - Date.now()) / 86400000 * 10) / 10;
}

function brief(cert) {
  if (!cert || !cert.subject) return null;
  return {
    subject: cert.subject.CN || Object.values(cert.subject).join(", "),
    issuer: cert.issuer && cert.issuer.CN ? cert.issuer.CN : (cert.issuer ? Object.values(cert.issuer).join(", ") : ""),
    validFrom: cert.valid_from || "",
    validTo: cert.valid_to || "",
    daysLeft: daysUntil(cert.valid_to),
    san: cert.subjectaltname || "",
    fingerprint256: cert.fingerprint256 || "",
  };
}

function probeCert(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      try {
        const cert = socket.getPeerCertificate(true);
        const chain = [];
        let cur = cert;
        let guard = 0;
        while (cur && cur.subject && guard < 10) {
          chain.push(brief(cur));
          if (!cur.issuerCertificate || cur.issuerCertificate === cur) break;
          cur = cur.issuerCertificate;
          guard++;
        }
        const result = {
          ok: true,
          host, port,
          protocol: socket.getProtocol(),
          cipher: socket.getCipher() ? socket.getCipher().name : null,
          authorized: socket.authorized === true,
          authError: socket.authorizationError ? String(socket.authorizationError) : null,
          cert: brief(cert),
          chain,
          chainLength: chain.length,
        };
        socket.end();
        finish(result);
      } catch (e) {
        socket.destroy();
        finish({ ok: false, host, port, reason: "读取证书失败：" + String((e && e.message) || e) });
      }
    });
    socket.on("error", (e) => finish({ ok: false, host, port, reason: "TLS 连接失败：" + String((e && e.message) || e) }));
    socket.on("timeout", () => { socket.destroy(); finish({ ok: false, host, port, reason: "连接超时（" + timeoutMs + "ms）" }); });
  });
}

export async function tlsAction(params = {}) {
  const p = params || {};
  const action = String(p.action || "cert");
  const host = String(p.host || p.domain || "").trim();
  if (!host) return { ok: false, reason: "host 不能为空" };

  if (action === "cert") {
    const port = clampInt(p.port, 443, 1, 65535);
    const timeoutMs = clampInt(p.timeoutMs, 8000, 1000, 60000);
    return probeCert(host, port, timeoutMs);
  }

  if (action === "dns") {
    const out = { ok: true, action, host, a: [], aaaa: [], mx: [], txt: [], cname: [], failures: [] };
    const jobs = [
      ["a", () => dns.resolve4(host)],
      ["aaaa", () => dns.resolve6(host)],
      ["mx", () => dns.resolveMx(host)],
      ["txt", () => dns.resolveTxt(host)],
      ["cname", () => dns.resolveCname(host)],
    ];
    for (const [key, fn] of jobs) {
      try { out[key] = await fn(); } catch (e) {
        const code = String((e && e.code) || "");
        if (code === "ENOTFOUND") out.notFound = true;
        else if (code && code !== "ENODATA") out.failures.push({ type: key, code, reason: String((e && e.message) || e) });
      }
    }
    try {
      const look = await dns.lookup(host, { all: true });
      out.lookup = look.map((x) => ({ address: x.address, family: x.family }));
    } catch { out.lookup = []; }
    out.txt = out.txt.map((chunks) => (Array.isArray(chunks) ? chunks.join("") : String(chunks)));
    if (out.notFound === true && !out.a.length && !out.aaaa.length && !out.lookup.length) {
      return { ok: false, action, host, reason: "域名不存在（ENOTFOUND）", a: [], aaaa: [], mx: [], txt: [], cname: [], failures: out.failures };
    }
    delete out.notFound;
    return out;
  }

  return { ok: false, reason: "未知 action：" + action + "（可选 cert/dns）" };
}
