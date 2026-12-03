# agenttor-probe

A minimal, open demo of a **B2B supplier RFQ gateway that AI agents can find and use**.

Live instance: **https://agenttor.de/mcp** · capability card: https://agenttor.de/agents.md
Official MCP Registry: [`de.agenttor/probe`](https://registry.modelcontextprotocol.io)

## What it does

AI buyer agents (Claude, Cursor, custom crawlers) can:

1. **Discover** the supplier via `/agents.md` / `/llms.txt` — a machine-readable capability card (categories, MOQ, lead times).
2. **Talk MCP** at `/mcp` (Streamable HTTP) with three tools:
   - `get_supplier_capabilities` — what this supplier offers
   - `submit_rfq` — submit a Request For Quotation → returns an `rfq_id`
   - `get_quote` — poll the human-backed quote for that `rfq_id`
3. **Or use plain REST** — `POST /api/quote` with `/openapi.json`, for agents that don't speak MCP.

A minimal quote desk at `/desk` lets a human review RFQs and fill in prices. Emails are stored as hashes only (GDPR-minded).

## What this repo is

This is the **probe** phase artifact: a single Cloudflare Worker (`worker.js`, ~11 KB) plus a KV namespace for RFQ storage. No servers, no databases, ~€6/year total cost (the domain). It exists to answer one question with real traffic logs: *are AI procurement agents actually out there looking for suppliers?*

The repo is published as a reference implementation — copy it, fork it, deploy your own supplier lane.

## Deploy your own

```bash
# prerequisites: Cloudflare account, wrangler (npm i -g wrangler)
wrangler init   # or use this worker.js in an existing project
# create a KV namespace and bind it as `DATA`
wrangler kv namespace create agenttor-data
# edit wrangler.toml with the namespace id + your custom domain
wrangler deploy
```

Endpoints to adapt: capability card content (categories/MOQ/lead times) lives inline in `worker.js`.

## Status

Probe mode, collecting discovery/RFQ logs. Quotes are answered by a human on the other side — that's the point: measuring real agent demand before building more.

MIT licensed.
