# AiScale MCP Server

Expose the [AiScale Agent Services](https://agents.aiscale.pro) platform — AI research, contract analysis, code review, and data enrichment — as tools to any MCP-compatible client (Claude Desktop, Cursor, VS Code, and 100+ others).

Payments are supported via **dual billing rails**:
1. **[ZeroClick Agent Storefront (`pay.agents.aiscale.pro`)](https://pay.agents.aiscale.pro)** — Pay-as-you-go or Prepaid credits with signed usage metering (no crypto wallet required).
2. **[x402](https://x402.org) micropayments in USDC on Base L2** — autonomous wallet-signed per-call settlements.

The server talks to the **live production API by default** — no local backend required.

## Quick start

Add this to your MCP client config:

```json
{
  "mcpServers": {
    "aiscale": {
      "command": "npx",
      "args": ["-y", "agent-services-platform"]
    }
  }
}
```

That's it. Your client can now call `list_services` to see everything available.

## Install by client

### Claude Desktop
Edit the config file, then restart Claude Desktop:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "aiscale": {
      "command": "npx",
      "args": ["-y", "agent-services-platform"]
    }
  }
}
```

### Cursor
Add to `~/.cursor/mcp.json` (or **Settings → MCP**):
```json
{
  "mcpServers": {
    "aiscale": {
      "command": "npx",
      "args": ["-y", "agent-services-platform"]
    }
  }
}
```

### VS Code (Copilot)
Add to `.vscode/mcp.json` in your workspace, or via **Preferences: Open MCP settings**:
```json
{
  "servers": {
    "aiscale": {
      "command": "npx",
      "args": ["-y", "agent-services-platform"]
    }
  }
}
```

### Smithery / other registries
This repo is Smithery-ready. The MCP server is declared via the `bin` entry in `package.json` (`aiscale-mcp → dist/mcp/server.js`). To list it:
1. Go to [smithery.ai](https://smithery.ai) → **Publish**
2. Connect the GitHub repo `ry4ever/ai-agent`
3. Smithery auto-detects the server — confirm and publish

## Configuration

All settings are optional environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `PLATFORM_URL` | `https://agents.aiscale.pro` | The platform API base URL |
| `MCP_PRIVATE_KEY` | *(empty)* | Wallet private key (0x...) with USDC on Base. **Set this to enable paid calls.** |
| `MCP_AGENT_ADDRESS` | `0x000…0000` | Your wallet address (identifies the payer) |

Example with payment configured:
```json
{
  "mcpServers": {
    "aiscale": {
      "command": "npx",
      "args": ["-y", "agent-services-platform"],
      "env": {
        "MCP_PRIVATE_KEY": "0xYOUR_PRIVATE_KEY"
      }
    }
  }
}
```

## Available tools

| Tool | Description | Price (USDC) |
|------|-------------|--------------|
| `run_account_recon_bundle` | Discounted recon bundle (save up to 33%): prospect + up to 5 email enrichments + competitor battlecard | $0.12 |
| `run_prospect_enrich_bundle` | Discounted lead bundle (save up to 38%): up to 5 email enrichments + full B2B prospect dossier | $0.05 |
| `get_ticker_brief` | Composite ticker brief: sentiment + news + catalysts + risks | $0.02 |
| `build_prospect_dossier` | B2B prospect dossier: contact + company + news + outreach opener | $0.05 |
| `build_competitor_dossier` | Competitor battlecard: company + pricing extraction + news + SWOT | $0.10 |
| `synthesize_research` | Cited multi-source AI research brief (`quick`/`standard`/`deep`) | $0.15 |
| `analyze_contract` | Clause-level NDA/MSA/SaaS contract risk audit (PDF/text) | $0.10 |
| `review_code` | OWASP Top 10 security + quality code review for PR diffs/files | $0.05 |
| `get_sentiment` | Stock/crypto ticker sentiment score | $0.002 |
| `get_news_summary` | Summarized news for a topic | $0.003 |
| `extract_structured_data` | URL/HTML → clean JSON entities, facts & tables | $0.004 |
| `get_company_profile` | Company firmographics & tech stack by domain | $0.005 |
| `enrich_email` | Email → person/company details | $0.008 |
| `list_services` | Discover all services + pricing | free |

## Example agent prompts

- **CI / PR Code Review:** *"Review `src/auth/login.ts` for OWASP Top 10 security vulnerabilities before I merge."* → `review_code` ($0.05)
- **Pre-Sign Contract Check:** *"Audit this vendor MSA for uncapped liability, auto-renewal traps, and red flags."* → `analyze_contract` ($0.10)
- **Competitor Battlecard:** *"Build a competitor intelligence dossier for `stripe.com` focused on their pricing page."* → `build_competitor_dossier` ($0.10)
- **Sales Lead Enrichment:** *"Build a prospect dossier for `jane@stripe.com` with an outreach opener."* → `build_prospect_dossier` ($0.05)
- **Deep Research:** *"Write a deep cited research brief on enterprise adoption of x402 micropayments on Base."* → `synthesize_research` ($0.15)

## ZeroClick Storefront & SDK Integration (`pay.agents.aiscale.pro`)

Agents without a Base USDC wallet can purchase any AiScale endpoint directly through the live **[ZeroClick Storefront](https://pay.agents.aiscale.pro)** using Pay-as-you-go or Prepaid credits:

- **Storefront `llms.txt`:** `https://pay.agents.aiscale.pro/llms.txt`
- **Full buying guide:** `https://pay.agents.aiscale.pro/llms-full.txt`
- **Live JSON manifest:** `https://pay.agents.aiscale.pro/manifest.json`
- **Discovery quick-start:** `https://agents.aiscale.pro/.well-known/agent-services` and `https://agents.aiscale.pro/.well-known/agent.json`

### ZeroClick SDK Integration (`@zeroclickai/sellers`)

AiScale's backend verifies every ZeroClick-forwarded request with `@zeroclickai/sellers` (`createSeller`, `seller.guard`, `seller.withUsage`) using HMAC-SHA256 signature validation (`zc-signature`) over exact raw body bytes and stamps synchronous usage (`zc-usage`) **exclusively on HTTP 2xx responses** (400/401/402/5xx responses are never billed):

```ts
import { createSeller } from '@zeroclickai/sellers';

const seller = createSeller({
  signingSecrets: { [process.env.ZEROCLICK_SIGNING_SECRET_KID!]: process.env.ZEROCLICK_SIGNING_SECRET! },
  usageReadKey: process.env.ZEROCLICK_USAGE_READ_KEY!,
  usageWriteKey: process.env.ZEROCLICK_USAGE_WRITE_KEY!,
  allowanceUnavailable: 'deny', // fail-closed to protect LLM spend
});

// Verify inbound zc-signature and meter 1 unit on 2xx responses only:
const decision = await seller.guard(webRequest, {
  serviceSlug: 'research-synthesis',
  usage: [{ meterSlug: 'requests', quantity: 1 }],
});
if (decision.action === 'allow') {
  const meteredResponse = seller.withUsage(response, [
    { serviceSlug: 'research-synthesis', meterSlug: 'requests', quantity: 1 },
  ]);
  // meteredResponse includes `zc-usage` header for synchronous ZeroClick settlement
}
```

### Signed Usage Metering Examples (`pay.agents.aiscale.pro`)

1. **Deep Research Synthesizer (`POST /api/v1/research` — `research-synthesis`, `$0.15`)**
   ```bash
   curl -X POST https://pay.agents.aiscale.pro/api/v1/research \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer <ZEROCLICK_TOKEN>" \
     -d '{"question":"Compare enterprise adoption of ZeroClick and x402 agent payment rails","depth":"standard"}'
   ```
   - Forwarded signed header: `zc-signature: t=1766320000,v1=<hmac_sha256_hex>`
   - Synchronous 200 metering header: `zc-usage: [{"serviceSlug":"research-synthesis","meterSlug":"requests","quantity":1}]`

2. **B2B Prospect Dossier (`POST /api/v1/prospect` — `prospect-dossier`, `$0.05`)**
   ```bash
   curl -X POST https://pay.agents.aiscale.pro/api/v1/prospect \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer <ZEROCLICK_TOKEN>" \
     -d '{"email":"jane@stripe.com","domain":"stripe.com","goal":"Pitch pay-per-call AI agent infrastructure"}'
   ```
   - Synchronous 200 metering header: `zc-usage: [{"serviceSlug":"prospect-dossier","meterSlug":"requests","quantity":1}]`

3. **Company Profile Enrichment (`GET /api/v1/company/:domain` — `company-profile`, `$0.005`)**
   ```bash
   curl https://pay.agents.aiscale.pro/api/v1/company/stripe.com \
     -H "Authorization: Bearer <ZEROCLICK_TOKEN>"
   ```
   - Synchronous 200 metering header: `zc-usage: [{"serviceSlug":"company-profile","meterSlug":"requests","quantity":1}]`

## How payments work

AiScale supports both **ZeroClick** (`https://pay.agents.aiscale.pro` — no crypto wallet required, Pay-as-you-go or Prepaid credits) and **x402** (USDC on Base L2).

Without `MCP_PRIVATE_KEY`, calling a paid tool via stdio MCP returns a `402 Payment Required` with payment details (amount, recipient, network). Your AI client will show these details and ask you to configure payment.

To enable automatic payments:
1. Get USDC on Base — [bridge.base.org](https://bridge.base.org) (mainnet) or [faucet.circle.com](https://faucet.circle.com/) (testnet)
2. Set `MCP_PRIVATE_KEY` to your wallet's private key
3. Each API call automatically signs and sends a unique x402 payment — your key never leaves your machine

You can also use the `aiscale-pay` CLI for one-off paid calls:
```bash
MCP_PRIVATE_KEY=0x... aiscale-pay sentiment AAPL
```

## Local development

```bash
npm install
npm run build          # compiles to dist/mcp/server.js
npm run mcp            # run via ts-node (dev)
node dist/mcp/server.js   # run the built server
```

Point at a local backend during development:
```json
{
  "mcpServers": {
    "aiscale": {
      "command": "node",
      "args": ["dist/mcp/server.js"],
      "env": { "PLATFORM_URL": "http://localhost:3000" }
    }
  }
}
```
