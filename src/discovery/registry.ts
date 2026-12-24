import { Request, Response } from 'express';
import { SERVICE_DEFINITIONS } from '../config/services';
import { ROUTE_DISCOVERY_METADATA } from '../config/x402-bazaar-config';
import { getChainId, getUsdcContract, FACILITATOR_URL } from '../config/network';
import {
  ZEROCLICK_QUICKSTART_GUIDE,
  ZEROCLICK_STOREFRONT_URL,
  getZeroClickSpecForService,
} from '../config/zeroclick';

const AGENT_BASE = (process.env.AGENT_URL ?? 'https://agents.aiscale.pro').replace(/\/+$/, '');

function buildGetInputSchema(
  endpoint: string,
  params?: Record<string, string>
): Record<string, unknown> | undefined {
  if (!params || Object.keys(params).length === 0) return undefined;
  const properties: Record<string, { type: string; description: string; in: 'path' | 'query' }> = {};
  const required: string[] = [];
  for (const [name, description] of Object.entries(params)) {
    const isPath = endpoint.includes(`:${name}`);
    properties[name] = { type: 'string', description, in: isPath ? 'path' : 'query' };
    if (isPath || name === 'q') required.push(name);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

export function registryHandler(_req: Request, res: Response): void {
  const chainId = getChainId();
  const usdcContract = getUsdcContract();
  const payTo = process.env.WALLET_ADDRESS ?? '';

  res.json({
    provider: process.env.PROVIDER_NAME ?? 'AiScale',
    providerUrl: process.env.PROVIDER_URL ?? AGENT_BASE,
    billingRails: ['x402', 'zeroclick'],
    x402Version: 2,
    facilitator: 'cdp',
    network: process.env.NETWORK ?? 'base-sepolia',
    chainId,
    payTo,
    usdcContract,
    asset: usdcContract,
    facilitatorUrl: FACILITATOR_URL,
    discovery: {
      x402: `${AGENT_BASE}/.well-known/x402`,
      x402Json: `${AGENT_BASE}/.well-known/x402.json`,
      openapi: `${AGENT_BASE}/openapi.json`,
      llmsTxt: `${AGENT_BASE}/llms.txt`,
      llmsFullTxt: `${AGENT_BASE}/llms-full.txt`,
      agentCard: `${AGENT_BASE}/.well-known/agent.json`,
      mcp: `${AGENT_BASE}/mcp`,
      mcpCard: `${AGENT_BASE}/.well-known/mcp.json`,
    },
    zeroclick: ZEROCLICK_QUICKSTART_GUIDE,
    resources: SERVICE_DEFINITIONS.map((svc) => `${AGENT_BASE}${svc.endpoint}`),
    services: SERVICE_DEFINITIONS.map((svc) => {
      const routeKey = `${svc.method} ${svc.endpoint}`;
      const meta = ROUTE_DISCOVERY_METADATA[routeKey];
      const zcSpec = getZeroClickSpecForService(svc.method, svc.endpoint);
      const amountAtomic =
        meta?.amountAtomic ?? String(Math.round(parseFloat(svc.priceUSDC) * 1_000_000));
      const inputSchema =
        meta?.inputSchema ?? buildGetInputSchema(svc.endpoint, meta?.params ?? svc.params);

      return {
        url: `${AGENT_BASE}${svc.endpoint}`,
        endpoint: svc.endpoint,
        method: svc.method,
        description: svc.description,
        priceUSDC: svc.priceUSDC,
        priceDisplay: svc.priceDisplay,
        amountAtomic,
        scheme: 'exact',
        network: chainId,
        asset: usdcContract,
        category: svc.category,
        ...(inputSchema ? { inputSchema } : {}),
        ...(meta?.inputExample ? { inputExample: meta.inputExample } : {}),
        responseSchema: svc.responseSchema,
        ...(meta?.outputExample ? { outputExample: meta.outputExample } : {}),
        sla: svc.sla,
        ...(zcSpec
          ? {
              zeroClick: {
                serviceSlug: zcSpec.serviceSlug,
                meterSlug: zcSpec.meterSlug,
                storefrontUrl: ZEROCLICK_STOREFRONT_URL,
              },
            }
          : {}),
        ...(svc.params ? { params: svc.params } : {}),
      };
    }),
    updatedAt: new Date().toISOString(),
  });
}
