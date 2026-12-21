# AiScale Agent Services — MCP Server

> Give any AI agent real-world skills: competitor battlecards, B2B prospect dossiers, ticker briefs, deep research, contract risk audits, and OWASP code review — paid per-request via [x402](https://x402.org) micropayments in USDC on Base L2. No API keys, no subscriptions.

This package ships an **[MCP](https://modelcontextprotocol.io) server** that exposes the [AiScale Agent Services](https://agents.aiscale.pro) platform as tools to Claude Desktop, Cursor, VS Code, and any other MCP-compatible client.

```
npx agent-services-platform
```

## Install

Add to your MCP client config:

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

Config file locations:
- **Claude Desktop** — `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) · `%APPDATA%\Claude\claude_desktop_config.json` (Windows)
- **Cursor** — `~/.cursor/mcp.json` (or Settings → MCP)
- **VS Code (Copilot)** — `.vscode/mcp.json`

Restart your client, then ask it to `list_services` to discover everything available.

## Tools

### Recommended Composite Dossiers & Sub-Agents (One-Call Intelligence)

| Tool | What it does | Price |
|------|--------------|-------|
| `run_account_recon_bundle` | **Discounted bundle (save up to 33%):** prospect dossier + up to 5 email enrichments + competitor battlecard | $0.12 |
| `run_prospect_enrich_bundle` | **Discounted bundle (save up to 38%):** enrich up to 5 emails + full B2B prospect dossier | $0.05 |
| `get_ticker_brief` | All-in-one ticker sentiment + news + catalysts + risks + executive brief | $0.02 |
| `build_prospect_dossier` | B2B lead dossier: contact + company + tech stack + news + outreach opener | $0.05 |
| `build_competitor_dossier` | Competitor battlecard: company + pricing page extraction + news + SWOT | $0.10 |
| `review_code` | OWASP Top 10 security & quality review for PR diffs and files | $0.05 |
| `analyze_contract` | Clause-level NDA/MSA/SaaS risk audit (PDF URL or raw text) | $0.10 |
| `synthesize_research` | Cited multi-source research brief (`quick`, `standard`, `deep`) | $0.15 |

### Atomic Data APIs

| Tool | What it does | Price |
|------|--------------|-------|
| `get_sentiment` | Stock/crypto ticker sentiment score (-1 to +1) | $0.002 |
| `get_news_summary` | Summarized recent news for a topic | $0.003 |
| `extract_structured_data` | URL/HTML → clean JSON entities, facts & tables | $0.004 |
| `get_company_profile` | Company firmographics & tech stack by domain | $0.005 |
| `enrich_email` | Email → person, role & LinkedIn details | $0.008 |
| `list_services` | Discover all services + pricing | free |

## Use-Case Templates

### 1. CI Pull-Request Security Code Review (`$0.05/file`)
Drop into GitHub Actions or run locally before merging to catch SQLi, XSS, auth flaws, and code smells:

```yaml
# .github/workflows/aiscale-code-review.yml
name: AiScale Security Review
on: [pull_request]
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: |
          npx -y -p agent-services-platform aiscale-pay code \
            --file src/index.ts \
            --context "Production Express API entry point"
        env:
          MCP_PRIVATE_KEY: ${{ secrets.AISCALE_WALLET_KEY }}
```

### 2. B2B Sales Lead Enrichment & Competitor Battlecard (`$0.05` / `$0.12` bundles)
Run discounted multi-endpoint bundles combining multi-contact email enrichment, prospect dossiers, and head-to-head competitor battlecards in a single call:

```bash
# Multi-contact prospect + email enrichment bundle (up to 5 emails, save up to 38%)
MCP_PRIVATE_KEY=0x... aiscale-pay prospect-enrich jane@stripe.com,cto@stripe.com --goal "Pitch usage-based API billing"

# Full account recon bundle (prospect + emails + competitor SWOT battlecard, save up to 33%)
MCP_PRIVATE_KEY=0x... aiscale-pay recon jane@stripe.com --competitor adyen.com --product "x402 agent micropayments"
```

### 3. Pre-Signature Contract Risk Audit (`$0.10`)
Flag uncapped liability, auto-renewal traps, and one-sided clauses before signing an NDA, MSA, or SaaS order form:

```bash
# From a local text file
MCP_PRIVATE_KEY=0x... aiscale-pay contract --file ./vendor-msa.txt

# Or directly from a public PDF URL
MCP_PRIVATE_KEY=0x... aiscale-pay contract --url https://example.com/saas-terms.pdf
```

### 4. Automated Market & Deep Research Briefings (`$0.02` / `$0.15`)
Run daily portfolio briefings or deep cited market research from an agent or cron job:

```bash
# One-shot ticker brief (sentiment + news + catalysts + risks)
MCP_PRIVATE_KEY=0x... aiscale-pay ticker-brief NVDA

# Cited multi-source research report
MCP_PRIVATE_KEY=0x... aiscale-pay research "Enterprise adoption of x402 micropayments on Base" --depth deep
```

## Configuration

All optional. The server targets the live API by default.

| Variable | Default | Description |
|----------|---------|-------------|
| `PLATFORM_URL` | `https://agents.aiscale.pro` | Platform API base URL |
| `MCP_PRIVATE_KEY` | *(empty)* | Wallet private key (0x...) with USDC on Base. **Set this to enable paid calls.** |

With payment enabled:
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

## How payments work

Without `MCP_PRIVATE_KEY`, calling a paid tool returns `402 Payment Required` with payment details. To enable automatic payments:

1. **Get USDC on Base** — [bridge.base.org](https://bridge.base.org) (mainnet) or [faucet.circle.com](https://faucet.circle.com/) (testnet)
2. **Set `MCP_PRIVATE_KEY`** — each call signs a unique x402 payment automatically
3. Your key never leaves your machine

## Links

- **Live API:** https://agents.aiscale.pro
- **Source:** https://github.com/ry4ever/ai-agent
- **x402 protocol:** https://x402.org

## License

MIT
