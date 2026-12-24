import { Request, Response } from 'express';
import { MCP_TOOLS, MCP_WORKFLOW_PROMPTS } from '../mcp/tools';
import { getChainId, getUsdcContract, FACILITATOR_URL } from '../config/network';
import { ZEROCLICK_STOREFRONT_URL } from '../config/zeroclick';

const AGENT_BASE = process.env.AGENT_URL ?? 'https://agents.aiscale.pro';

/**
 * Machine-readable MCP discovery card served at:
 *   - GET /.well-known/mcp.json
 *   - GET /.well-known/mcp/server-card.json
 *
 * Lets MCP directories (Smithery, Glama, mcp.so) and agent frameworks
 * (Claude Code, Cursor, OpenClaw, LangGraph) discover both the remote
 * Streamable HTTP endpoint (/mcp) and the local x402-paying stdio package
 * (`npx -y agent-services-platform`) in a single GET request.
 */
export function buildMcpServerCard(): Record<string, unknown> {
  return {
    serverInfo: {
      name: 'agent-services-platform',
      title: 'AiScale Agent Services',
      version: process.env.npm_package_version ?? '1.1.0',
      description:
        'Pay-per-call AI intelligence & data APIs (sentiment, company/email enrichment, ticker briefs, B2B prospect & competitor dossiers, discounted recon bundles, OWASP code review, contract risk analysis, deep research) settled via x402 USDC on Base or ZeroClick.',
      websiteUrl: AGENT_BASE,
      repository: 'https://github.com/ry4ever/ai-agent',
    },
    protocolVersion: '2025-03-26',
    transport: {
      type: 'streamable-http',
      endpoint: `${AGENT_BASE}/mcp`,
    },
    transports: [
      {
        type: 'streamable-http',
        url: `${AGENT_BASE}/mcp`,
        mode: 'stateless',
        description: 'Remote discovery & tool inspection endpoint (POST /mcp).',
      },
      {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'agent-services-platform'],
        package: {
          registry: 'npm',
          name: 'agent-services-platform',
          bin: 'aiscale-mcp',
        },
        env: {
          MCP_PRIVATE_KEY: 'Optional 0x... EVM private key funded with USDC on Base for autonomous x402 settlement.',
          PLATFORM_URL: AGENT_BASE,
        },
      },
    ],
    capabilities: {
      tools: { listChanged: false },
      prompts: { listChanged: false },
    },
    payment: {
      rails: ['x402', 'zeroclick'],
      x402: {
        version: 2,
        scheme: 'exact',
        network: getChainId(),
        asset: getUsdcContract(),
        currency: 'USDC',
        facilitator: 'cdp',
        facilitatorUrl: FACILITATOR_URL,
        payTo: process.env.WALLET_ADDRESS ?? '',
        discoveryUrl: `${AGENT_BASE}/.well-known/x402`,
      },
      zeroclick: {
        storefrontUrl: ZEROCLICK_STOREFRONT_URL,
        llmsTxtUrl: `${ZEROCLICK_STOREFRONT_URL}/llms.txt?src=mcp-card`,
      },
    },
    discovery: {
      x402: `${AGENT_BASE}/.well-known/x402`,
      x402Json: `${AGENT_BASE}/.well-known/x402.json`,
      openapi: `${AGENT_BASE}/openapi.json`,
      llmsTxt: `${AGENT_BASE}/llms.txt`,
      llmsFullTxt: `${AGENT_BASE}/llms-full.txt`,
      agentCard: `${AGENT_BASE}/.well-known/agent.json`,
    },
    tools: MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      ...(t.annotations ? { annotations: t.annotations } : {}),
    })),
    prompts: MCP_WORKFLOW_PROMPTS.map((p) => ({
      name: p.name,
      description: p.description,
      arguments: p.arguments,
      endpoints: p.endpoints,
    })),
  };
}

export function mcpCardHandler(_req: Request, res: Response): void {
  res.json(buildMcpServerCard());
}
