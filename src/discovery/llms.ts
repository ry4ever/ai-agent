import { Request, Response } from 'express';
import { SERVICE_DEFINITIONS } from '../config/services';
import { BAZAAR_CROSS_ENDPOINT_TEMPLATES } from '../config/x402-bazaar-config';

const AGENT_BASE = process.env.AGENT_URL ?? 'https://agents.aiscale.pro';

const BUNDLE_ENDPOINTS = new Set([
  '/api/v1/bundle/recon',
  '/api/v1/bundle/prospect-enrich',
]);

const COMPOSITE_ENDPOINTS = new Set([
  '/api/v1/ticker-brief/:ticker',
  '/api/v1/prospect',
  '/api/v1/competitor',
]);

/**
 * Builds the /llms.txt body in llmstxt.org format — shared between GET /llms.txt
 * and Accept: text/markdown content negotiation on HTML pages.
 */
export function buildLlmsTxt(): string {
  const bundles = SERVICE_DEFINITIONS.filter((s) => BUNDLE_ENDPOINTS.has(s.endpoint));
  const composites = SERVICE_DEFINITIONS.filter((s) => COMPOSITE_ENDPOINTS.has(s.endpoint));
  const subAgents = SERVICE_DEFINITIONS.filter(
    (s) =>
      s.category === 'sub-agent' &&
      !COMPOSITE_ENDPOINTS.has(s.endpoint) &&
      !BUNDLE_ENDPOINTS.has(s.endpoint)
  );
  const dataApis = SERVICE_DEFINITIONS.filter(
    (s) =>
      s.category === 'data-api' &&
      !COMPOSITE_ENDPOINTS.has(s.endpoint) &&
      !BUNDLE_ENDPOINTS.has(s.endpoint)
  );

  const line = (s: (typeof SERVICE_DEFINITIONS)[number]): string =>
    `- [${s.method} ${s.endpoint}](${AGENT_BASE}${s.endpoint}): ${s.priceDisplay} per call — ${s.description}`;

  return `# AiScale Agent Services

> Pay-per-call AI APIs secured by x402 micropayments in USDC on Base. No API keys, no accounts, no subscriptions. Agents discover endpoints here, send a normal request, receive a 402 with payment details, sign a USDC transfer, retry, and get JSON back.

## Agentic commerce

- [AiScale Agent Services agent storefront](https://pay.agents.aiscale.pro/llms.txt?src=llms-txt): the full catalog,
  live prices, and payment setup for AiScale Agent Services. AI agents can purchase
  autonomously or with their human's approval through ZeroClick, and an
  agent without a payment method can set one up on the spot.
  Complete purchasing guide: https://pay.agents.aiscale.pro/llms-full.txt?src=llms-txt - live
  pricing: https://pay.agents.aiscale.pro/manifest.json?src=llms-txt
- **ZeroClick signed usage metering examples** (Pay-as-you-go & Prepaid credits; \`zc-signature\` verified, \`zc-usage\` stamped strictly on HTTP 2xx):
  - \`POST https://pay.agents.aiscale.pro/api/v1/research\` (\`serviceSlug: research-synthesis\`, \`$0.15\`, \`meterSlug: requests\`)
  - \`POST https://pay.agents.aiscale.pro/api/v1/prospect\` (\`serviceSlug: prospect-dossier\`, \`$0.05\`, \`meterSlug: requests\`)
  - \`GET https://pay.agents.aiscale.pro/api/v1/company/stripe.com\` (\`serviceSlug: company-profile\`, \`$0.005\`, \`meterSlug: requests\`)

## Discovery

- [Resource registry](${AGENT_BASE}/.well-known/x402): machine-readable list of endpoints, prices, and the x402 facilitator.
- [Agent card](${AGENT_BASE}/.well-known/agent.json): A2A-format service description.
- [OpenAPI 3 spec](${AGENT_BASE}/openapi.json): standard OpenAPI document covering every paid endpoint.
- [Service manifest](${AGENT_BASE}/.well-known/agent-services): same payload as /.well-known/x402, legacy path.

## Bundled workflows (discounted multi-endpoint packages — save up to 38% + extra 25% first-time shift discount)

Execute multi-endpoint reconnaissance workflows in a single discounted settlement instead of chaining separate calls. Every 2xx API response returns an \`X-Next-Recommended-Tools\` header pointing directly to the best-fit bundle, and first-time callers automatically receive a single-use \`X-Bundle-Discount-Token\` (extra 25% off for 7 days via \`X-Bundle-Discount\`):

| Bundle Endpoint | Bundle Price | Standalone Equivalent | Built-in Savings | First-Time \`X-Bundle-Discount\` (25% off) |
| --- | --- | --- | --- | --- |
| \`POST /api/v1/bundle/prospect-enrich\` | **$0.05** | up to $0.090 (prospect $0.05 + 5x email $0.04) | **Save up to 38%** | **$0.0375** (up to 58% off standalone) |
| \`POST /api/v1/bundle/recon\` | **$0.12** | $0.158–$0.190 (prospect + competitor + 5x email) | **Save up to 33%** | **$0.09** (up to 53% off standalone) |

${bundles.map(line).join('\n')}

## Recommended composite dossiers (one-call intelligence)

Prefer these all-in-one dossiers over chaining multiple sub-cent endpoints — one payment settlement returns enriched data plus synthesized intelligence:
${composites.map(line).join('\n')}

## Sub-agent services (high-value deep analysis)

Use these dedicated AI sub-agents for deep legal, code, and multi-source synthesis workflows (all return deterministic JSON schemas with read-only MCP annotations):
${subAgents.map(line).join('\n')}

## Atomic Data APIs (sub-cent lookups — eligible for returning-agent trial credits)

Fast, deterministic JSON lookups (<50ms when cached) — ideal for ultra-low-cost financial sentiment watchlist tracking (\`GET /api/v1/sentiment/:ticker\` at $0.002 chaining directly into \`GET /api/v1/ticker-brief/:ticker\` at $0.02), CRM enrichment, or shifting into higher-tier bundles:
${dataApis.map(line).join('\n')}

## Cross-endpoint workflow prompt templates

Chain atomic lookups with composite dossiers and deep sub-agents (also published via MCP \`prompts/list\` and x402 Bazaar descriptions):
${BAZAAR_CROSS_ENDPOINT_TEMPLATES.map((t) => `- **${t.title}** (\`${t.endpoints.join(' -> ')}\`): ${t.prompt}`).join('\n')}

## Protocol

Payments use x402 (HTTP 402 Payment Required). Clients that speak x402 — including the x402 Bazaar's discovery feed, [@x402/fetch](https://www.npmjs.com/package/@x402/fetch), and MCP-connected agents — can call these endpoints autonomously. First-time paid agents automatically receive (1) a single-use returning-session trial credit (\`X-Retention-Credit-Token\` + \`X-Retention-Offer\` + \`X-X402-Discount\`) redeemable via \`X-Retention-Credit\` on entry data APIs (\`/api/v1/sentiment\`, \`/api/v1/extract\`, \`/api/v1/company\`, \`/api/v1/news/summary\`, \`/api/v1/enrich/email\`) and (2) a single-use 25%-off bundle-shift discount token (\`X-Bundle-Discount-Token\`) redeemable via \`X-Bundle-Discount\` on \`POST /api/v1/bundle/prospect-enrich\` ($0.0375) or \`POST /api/v1/bundle/recon\` ($0.09), backed by sub-50ms L1/Redis response caching (\`X-Cache\`). For a one-command demo of the full pay-and-retry flow, see \`npx aiscale-pay recon stripe.com\` or \`npx aiscale-pay ticker-brief NVDA\`.
`;
}

export function llmsHandler(_req: Request, res: Response): void {
  res.type('text/plain; charset=utf-8').send(buildLlmsTxt());
}
