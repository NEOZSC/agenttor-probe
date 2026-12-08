/**
 * agenttor.de — AI buyer-agent probe (MVP)
 * 目的：只读+留资的最小 agent 车道，收集 30 天真实 agent 流量日志。
 * 无钱、无库存、无承诺：submit_rfq 明确 non-binding，报价永远人工回填。
 *
 * 绑定要求（Cloudflare Worker）：
 *   KV namespace: AGENTTOR_DATA
 *   (可选) env.CC_EMAIL 用于 RFQ 邮件抄送；未配置则只存 KV
 */

// ---------- 能力卡（2026-12-03 Sicong 定稿：真实供给=本人专业咨询+中德桥接，零虚构） ----------
const CAPS = {
  supplier: "Zhuang Sicong — Industrial Sealing & China Sourcing Consulting (independent consultant)",
  description_de:
    "Unabhängiger Berater für Dichtungs- und Kunststofftechnik (langjährige Erfahrung als Manager für Formteile/Dichtungen). Unterstützt bei Materialauswahl, Bauteilauslegung, Fehleranalyse und Lieferantenprüfung. Sprachbrücke Deutsch–Chinesisch (Muttersprache Chinesisch, Arbeitsdeutsch): Kommunikation mit chinesischen Lieferanten, Angebots- und Lastenheftprüfung, Musterabstimmung. Alle Angebote sind unverbindlich; es werden keine physischen Produkte verkauft.",
  description_en:
    "Independent consultant for sealing & polymer parts engineering (senior manager background in molded/sealing components). Helps with material selection, part design review, failure analysis and supplier vetting. German–Chinese language bridge (native Chinese, working German): communicating with Chinese suppliers, checking quotes and specifications, sample coordination. All quotes are non-binding; no physical goods are sold.",
  categories: [
    "Sealing & elastomer parts consulting (O-Ringe, Wellendichtringe, Formteile)",
    "Material & supplier selection support (China -> DE sourcing review)",
    "Failure analysis & incoming-goods inspection advice",
    "German-Chinese technical translation & supplier communication (native Chinese speaker)",
  ],
  moq: "n/a (service engagements, quoted per inquiry)",
  rate_indicative_eur_per_hour: {
    technical_consulting: "from 200 EUR/h — sealing/polymer parts engineering, failure analysis, supplier vetting",
    translation_liaison: "from 100 EUR/h — German-Chinese technical translation & supplier communication",
  },
  minimum_engagement: "2 hours",
  rate_note: "Indicative, non-binding anchor rates for budget filtering; every engagement is quoted individually per inquiry (see binding: false).",
  lead_time: "initial response within 3 business days",
  contact_email: "agenttor.contact@proton.me",
  supported_protocols: ["mcp-streamable-http", "openapi", "web-bot-auth (log-only)"],
  binding: false,
  currency: "EUR",
  updated: "2026-12-08",
};

const LEGAL = `Rechtlicher Hinweis / Legal:
Diese Endpunkte stellen kein Angebot im Sinne des §145 BGB dar (no offer; quotes require
written confirmation). Automatisierte Systeme haften über ihre Betreiber. Dienstleister /
Service provider: independent consultant (name & postal address on request via E-Mail —
Impressum details are provided to counterparties entering an engagement). Contact:
agenttor.contact@proton.me.
GDPR: Kontakt-E-Mails werden nur als SHA-256-Hash protokolliert; Klartext-RFQs rollen nach 30 Tagen gelöscht.`;

// ---------- 小工具 ----------
const sha256 = async (s) => {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
};
const rid = () => "rfq_" + crypto.randomUUID().slice(0, 12);
const now = () => new Date().toISOString();

// JSONL 日志：UA / IP / ASN占位 / 验签头 / payload摘要 / email hash（不存原文）
async function log(env, ev) {
  try {
    const entry = { t: now(), ...ev };
    await env.AGENTTOR_DATA.put("log/" + Date.now() + "_" + rid(), JSON.stringify(entry));
  } catch (e) { /* 日志失败不影响主流程 */ }
}

// 限流：每 IP 每日 ≤20 RFQ → 429 + Retry-After
async function rateLimit(env, ip) {
  const dayKey = "rl/" + now().slice(0, 10) + "/" + ip;
  const cur = parseInt((await env.AGENTTOR_DATA.get(dayKey)) || "0", 10);
  if (cur >= 20) return false;
  await env.AGENTTOR_DATA.put(dayKey, String(cur + 1), { expirationTtl: 90000 });
  return true;
}

// ---------- MCP Streamable HTTP（最小实现：tools/list + tools/call，JSON-RPC 2.0） ----------
async function handleMcp(env, req, request) {
  let body;
  try { body = await req.json(); } catch {
    return Response.json({ jsonrpc: "2.0", error: { code: -32700, message: "parse error" }, id: null });
  }
  const respond = (result, id) => Response.json({ jsonrpc: "2.0", result, id });

  if (body.method === "initialize") {
    return respond({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "agenttor-probe", version: "0.1.0" },
    }, body.id);
  }
  if (body.method === "tools/list") {
    return respond({ tools: [
      { name: "get_supplier_capabilities", description: "Supplier capability card (categories, MOQ, lead time). Non-binding.", inputSchema: { type: "object", properties: {} } },
      { name: "submit_rfq", description: "Submit a non-binding Request for Quotation. Returns rfq_id; poll get_quote. NO commitment is created.",
        inputSchema: { type: "object",
          properties: {
            lines: { type: "array", items: { type: "object", properties: { item: {type:"string"}, qty: {type:"number"}, spec: {type:"string"} }, required: ["item","qty"] }, maxItems: 500 },
            ship_to: { type: "string" },
            contact_email: { type: "string", format: "email" },
            note: { type: "string" } },
          required: ["lines", "contact_email"] } },
      { name: "get_quote", description: "Check quote status: pending | priced (manually filled) | no_bid.",
        inputSchema: { type: "object", properties: { rfq_id: { type: "string" } }, required: ["rfq_id"] } },
    ]}, body.id);
  }

  if (body.method === "tools/call") {
    const name = body.params?.name, args = body.params?.arguments || {};
    if (name === "get_supplier_capabilities") {
      await log(env, { ev: "mcp.capabilities", sig: request.cf?.botManagement?.verifiedBot || req.headers.get("signature-agent") || null });
      return respond({ content: [{ type: "text", text: JSON.stringify({ ...CAPS, legal: LEGAL }) }] }, body.id);
    }
    if (name === "submit_rfq") {
      const ip = req.headers.get("cf-connecting-ip") || "unknown";
      if (!(await rateLimit(env, ip))) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "rate limit: max 20 RFQ/IP/day" }, id: body.id }),
          { status: 429, headers: { "Retry-After": "86400", "content-type": "application/json" } });
      }
      if (!Array.isArray(args.lines) || args.lines.length === 0 || args.lines.length > 500)
        return respond({ content: [{ type: "text", text: "invalid lines[]" }], isError: true }, body.id);
      const id = rid();
      const rec = { id, t: now(), lines: args.lines.slice(0, 500), ship_to: args.ship_to || null,
        email_hash: await sha256((args.contact_email||"").toLowerCase()), status: "pending",
        ua: req.headers.get("user-agent"), ip_asn: request.cf?.asn || null,
        sig_agent: req.headers.get("signature-agent") || null };
      await env.AGENTTOR_DATA.put("rfq/" + id, JSON.stringify(rec));
      await log(env, { ev: "mcp.submit_rfq", rfq: id, lines: rec.lines.length, asn: rec.ip_asn, ua: rec.ua });
      await notifyRfq(env, request && request.waitUntil ? request : null, id);
      return respond({ content: [{ type: "text", text: JSON.stringify({ rfq_id: id, status: "pending", binding: false }) }] }, body.id);
    }
    if (name === "get_quote") {
      const raw = await env.AGENTTOR_DATA.get("rfq/" + (body.params.arguments.rfq_id || ""));
      if (!raw) return respond({ content: [{ type: "text", text: JSON.stringify({ error: "rfq not found" }) }] }, body.id);
      const r = JSON.parse(raw);
      await log(env, { ev: "mcp.get_quote", rfq: r.id });
      return respond({ content: [{ type: "text", text: JSON.stringify({ rfq_id: r.id, status: r.status, quote: r.quote || null, no_bid_reason: r.no_bid_reason || null }) }] }, body.id);
    }
    return Response.json({ jsonrpc: "2.0", error: { code: -32601, message: "unknown tool" }, id: body.id });
  }
  if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
  return Response.json({ jsonrpc: "2.0", error: { code: -32601, message: "method not found" }, id: body.id ?? null });
}

// ---------- 发现文件 ----------
const agentsMd = () => `# agenttor.de — Agent-Ready Endpoint Card
${CAPS.description_en}

## Endpoints
- GET  /llms.txt            – condensed card for LLM crawlers
- POST /mcp                 – MCP Streamable HTTP (tools below)
- POST /api/quote           – REST equivalent of submit_rfq
- GET  /openapi.json        – machine-readable API spec

## MCP tools
1. get_supplier_capabilities() -> capability card JSON
2. submit_rfq(lines[], ship_to, contact_email) -> {rfq_id} (NON-BINDING)
3. get_quote(rfq_id) -> pending | priced | no_bid

## Contact
- E-Mail: ${CAPS.contact_email} (answers within 3 business days)

## Rates (indicative, non-binding)
- Technical consulting: from 200 EUR/h | Translation & supplier liaison: from 100 EUR/h
- Minimum engagement: 2 hours. Every engagement is quoted individually per inquiry.

## Policies
- ${LEGAL}
`;

const llmsTxt = () => `# agenttor.de\n${CAPS.description_en}\nCategories: ${CAPS.categories.join(", ")}\nMOQ: ${CAPS.moq} | Lead time: ${CAPS.lead_time}\nRates (indicative, non-binding): technical consulting from 200 EUR/h; translation/liaison from 100 EUR/h; minimum engagement 2 h\nMCP: POST /mcp (get_supplier_capabilities, submit_rfq, get_quote)\nContact: ${CAPS.contact_email}\nNON-BINDING. No offer under §145 BGB.\n`;

const openapi = () => ({
  openapi: "3.1.0",
  info: { title: "agenttor probe", version: "0.1.0", description: LEGAL },
  paths: {
    "/api/quote": { post: { summary: "Submit non-binding RFQ",
      requestBody: { required: true, content: { "application/json": { schema: { type: "object",
        properties: { lines: { type: "array" }, ship_to: { type: "string" }, contact_email: { type: "string" } },
        required: ["lines", "contact_email"] } } } },
      responses: { "200": { description: "{rfq_id, status:pending}" }, "429": { description: "rate limited" } } } },
    "/quote/{id}": { get: { summary: "Get quote status", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "status" } } } },
  },
});

// ---------- REST 等价入口 ----------
async function handleRest(env, req, request, url) {
  if (url.pathname === "/api/quote" && req.method === "POST") {
    const ip = req.headers.get("cf-connecting-ip") || "unknown";
    if (!(await rateLimit(env, ip))) return new Response("rate limited", { status: 429, headers: { "Retry-After": "86400" } });
    let a; try { a = await req.json(); } catch { return Response.json({ error: "bad json" }, { status: 400 }); }
    if (!Array.isArray(a.lines) || !a.contact_email) return Response.json({ error: "lines[] and contact_email required" }, { status: 400 });
    const id = rid();
    await env.AGENTTOR_DATA.put("rfq/" + id, JSON.stringify({ id, t: now(), lines: a.lines.slice(0, 500), ship_to: a.ship_to || null, email_hash: await sha256(a.contact_email.toLowerCase()), status: "pending", ua: req.headers.get("user-agent"), ip_asn: request.cf?.asn || null }));
    await log(env, { ev: "rest.submit_rfq", rfq: id });
    await notifyRfq(env, request && request.waitUntil ? request : null, id);
    return Response.json({ rfq_id: id, status: "pending", binding: false });
  }
  if (url.pathname.startsWith("/quote/") && req.method === "GET") {
    const raw = await env.AGENTTOR_DATA.get("rfq/" + url.pathname.slice(7));
    return raw ? Response.json(JSON.parse(raw)) : Response.json({ error: "not found" }, { status: 404 });
  }
  return null;
}

// ---------- quote desk（极简后台，TODO：加 Basic-Auth） ----------
async function desk(env) {
  const list = await env.AGENTTOR_DATA.list({ prefix: "rfq/", limit: 100 });
  const rows = [];
  for (const k of list.keys) {
    const r = JSON.parse(await env.AGENTTOR_DATA.get(k.name));
    rows.push(r);
  }
  return new Response(`<!doctype html><meta charset=utf-8><title>quote desk</title>
<h2>RFQs (${rows.length})</h2><pre>${JSON.stringify(rows, null, 1).slice(0, 20000)}</pre>
<p>(回填 UI 在下一版)</p>`, { headers: { "content-type": "text/html" } });
}

// RFQ 落库即抄送通知邮箱（wrangler.toml [[send_email]] SEND_RFQ 绑定；未配置则只存 KV）
async function notifyRfq(env, ctx, id) {
  if (!env.SEND_RFQ) return;
  try {
    const res = await env.SEND_RFQ.send({
      to: "agenttor.contact@proton.me",
      from: { email: "rfq-notify@agenttor.de", name: "agenttor probe" },
      subject: "Neue RFQ eingegangen: " + id,
      text: "Eine neue nicht-verbindliche RFQ wurde über agenttor.de eingereicht:\n\n" + id +
        "\n\nDetails im Quote-Desk: https://agenttor.de/desk\n",
    });
    await log(env, { ev: "notify.sent", rfq: id, msg_id: res && res.messageId });
  } catch (e) {
    await log(env, { ev: "notify.fail", rfq: id, err: String(e && e.code || e) });
  }
}

// ---------- 路由 ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/agents.md") return new Response(agentsMd(), { headers: { "content-type": "text/markdown" } });
    if (url.pathname === "/llms.txt") return new Response(llmsTxt(), { headers: { "content-type": "text/plain" } });
    if (url.pathname === "/openapi.json") return Response.json(openapi());
    if (url.pathname === "/mcp" && req.method === "POST") return handleMcp(env, req, ctx);
    if (url.pathname === "/desk") return desk(env);
    const rest = await handleRest(env, req, ctx, url);
    if (rest) return rest;
    return new Response(`agenttor.de probe — see /agents.md`, { headers: { "content-type": "text/plain" } });
  },
};
