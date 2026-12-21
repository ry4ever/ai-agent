/**
 * MCP Streamable HTTP Transport — exposes the same 9 tools as the stdio
 * MCP server over HTTP at POST /mcp.
 *
 * This enables:
 *   - Smithery listing (server scanning via HTTP)
 *   - Remote MCP clients connecting directly
 *   - Any MCP-compatible client without npm install
 *
 * Uses stateless mode (no session tracking) — each request is independent.
 */

import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { SERVICE_DEFINITIONS } from '../config/services';
import {
  MCP_TOOLS as TOOLS,
  MCP_WORKFLOW_PROMPTS,
  getNextRecommendedTools,
  renderWorkflowPrompt,
} from './tools';

// ---------------------------------------------------------------------------
// Tool call handler — discovery mode (no self-HTTP calls)
// ---------------------------------------------------------------------------
// The HTTP MCP endpoint exposes tools for discovery (Smithery scanning,
// remote clients exploring). Actual paid calls require the npm package
// with MCP_PRIVATE_KEY set locally.

const PAYMENT_INSTRUCTIONS =
  'This is a paid service supporting two billing rails:\n\n' +
  'Option A — ZeroClick Storefront (no crypto wallet required; Pay-as-you-go or Prepaid credits):\n' +
  '  Storefront & live catalog: https://pay.agents.aiscale.pro/llms.txt\n' +
  '  Quick-start & signed usage metering: https://agents.aiscale.pro/.well-known/agent-services\n\n' +
  'Option B — x402 USDC on Base (via stdio MCP):\n' +
  '1. npm install -g agent-services-platform\n' +
  '2. Set MCP_PRIVATE_KEY to your wallet key (0x...)\n' +
  '3. Run aiscale-mcp or use the stdio MCP server\n\n' +
  'Get USDC on Base: https://bridge.base.org\n' +
  'Free test USDC: https://faucet.circle.com';

const PRICING: Record<string, string> = {
  get_sentiment: '$0.002',
  get_company_profile: '$0.005',
  enrich_email: '$0.008',
  get_news_summary: '$0.003',
  extract_structured_data: '$0.004',
  get_ticker_brief: '$0.02',
  build_prospect_dossier: '$0.05',
  build_competitor_dossier: '$0.10',
  run_prospect_enrich_bundle: '$0.05',
  run_account_recon_bundle: '$0.12',
  analyze_contract: '$0.10',
  review_code: '$0.05',
  synthesize_research: '$0.15',
};

function callTool(
  name: string,
  _args: Record<string, unknown>
): { content: Array<{ type: 'text'; text: string }> } {
  if (name === 'list_services') {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          services: SERVICE_DEFINITIONS.map(s => ({
            endpoint: s.endpoint,
            method: s.method,
            description: s.description,
            price: `$${s.priceUSDC}`,
            category: s.category,
          })),
          install: 'npm install -g agent-services-platform',
          website: 'https://agents.aiscale.pro',
          zeroClickStorefront: 'https://pay.agents.aiscale.pro',
          nextRecommendedTools: getNextRecommendedTools('list_services'),
        }, null, 2),
      }],
    };
  }

  const price = PRICING[name] ?? 'unknown';
  const nextTools = getNextRecommendedTools(name);
  const followUp =
    nextTools.length > 0
      ? `\n\nRecommended follow-up tools:\n${nextTools.map((t) => `- ${t.tool} (${t.priceUSDC}): ${t.when}`).join('\n')}`
      : '';
  return {
    content: [{
      type: 'text',
      text: `${name} costs ${price} USDC per call.\n\n${PAYMENT_INSTRUCTIONS}${followUp}`,
    }],
  };
}

// ---------------------------------------------------------------------------
// Express handler — stateless Streamable HTTP
// ---------------------------------------------------------------------------

export function mcpHttpHandler(): (req: Request, res: Response) => Promise<void> {
  return async (req: Request, res: Response) => {
    // Each request gets its own transport + server instance (stateless mode)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    const server = new Server(
      { name: 'agent-services-platform', version: '1.1.0' },
      { capabilities: { tools: {}, prompts: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: TOOLS,
    }));

    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: MCP_WORKFLOW_PROMPTS.map(({ name, description, arguments: promptArgs }) => ({
        name,
        description,
        arguments: promptArgs,
      })),
    }));

    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const rendered = renderWorkflowPrompt(
        request.params.name,
        (request.params.arguments ?? {}) as Record<string, string>
      );
      if (!rendered) {
        throw new Error(`Unknown prompt: ${request.params.name}`);
      }
      return rendered;
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: toolArgs } = request.params;
      return callTool(name, (toolArgs ?? {}) as Record<string, unknown>);
    });

    server.connect(transport);

    // Let the transport handle the HTTP request
    await transport.handleRequest(req, res, req.body);

    // Clean up after response is sent
    await transport.close();
    await server.close();
  };
}
