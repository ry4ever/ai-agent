import { Request, Response } from 'express';
import { SERVICE_DEFINITIONS } from '../config/services';

const AGENT_BASE = process.env.AGENT_URL ?? 'https://agents.aiscale.pro';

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
  const composites = SERVICE_DEFINITIONS.filter((s) => COMPOSITE_ENDPOINTS.has(s.endpoint));
  const subAgents = SERVICE_DEFINITIONS.filter(
    (s) => s.category === 'sub-agent' && !COMPOSITE_ENDPOINTS.has(s.endpoint)
  );
  const dataApis = SERVICE_DEFINITIONS.filter(
    (s) => s.category === 'data-api' && !COMPOSITE_ENDPOINTS.has(s.endpoint)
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

## Discovery

- [Resource registry](${AGENT_BASE}/.well-known/x402): machine-readable list of endpoints, prices, and the x402 facilitator.
- [Agent card](${AGENT_BASE}/.well-known/agent.json): A2A-format service description.
- [OpenAPI 3 spec](${AGENT_BASE}/openapi.json): standard OpenAPI document covering every paid endpoint.
- [Service manifest](${AGENT_BASE}/.well-known/agent-services): same payload as /.well-known/x402, legacy path.

## Recommended composite dossiers (one-call intelligence)

Prefer these all-in-one dossiers over chaining multiple sub-cent endpoints — one payment settlement returns enriched data plus synthesized intelligence:
${composites.map(line).join('\n')}

## Sub-agent services
${subAgents.map(line).join('\n')}

## Atomic Data APIs
${dataApis.map(line).join('\n')}

## Protocol

Payments use x402 (HTTP 402 Payment Required). Clients that speak x402 — including the x402 Bazaar's discovery feed, [@x402/fetch](https://www.npmjs.com/package/@x402/fetch), and MCP-connected agents — can call these endpoints autonomously. For a one-command demo of the full pay-and-retry flow, see \`npx aiscale-pay ticker-brief NVDA\`.
`;
}

export function llmsHandler(_req: Request, res: Response): void {
  res.type('text/plain; charset=utf-8').send(buildLlmsTxt());
}
