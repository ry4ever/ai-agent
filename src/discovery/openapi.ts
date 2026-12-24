import { Request, Response } from 'express';
import { SERVICE_DEFINITIONS } from '../config/services';
import { ROUTE_DISCOVERY_METADATA } from '../config/x402-bazaar-config';
import { getChainId, getUsdcContract, FACILITATOR_URL } from '../config/network';
import {
  ZEROCLICK_QUICKSTART_GUIDE,
  getZeroClickSpecForService,
} from '../config/zeroclick';

const AGENT_BASE = process.env.AGENT_URL ?? 'https://agents.aiscale.pro';

/**
 * OpenAPI 3.1 spec generated from SERVICE_DEFINITIONS + ROUTE_DISCOVERY_METADATA
 * (single source of truth).
 *
 * Includes accurate path vs. query parameters, POST JSON requestBody schemas,
 * structured x-x402 / x-payment pricing extensions, and ZeroClick metering metadata.
 */
export function openapiHandler(_req: Request, res: Response): void {
  const chainId = getChainId();
  const usdcContract = getUsdcContract();
  const payTo = process.env.WALLET_ADDRESS ?? '';
  const paths: Record<string, unknown> = {};

  for (const svc of SERVICE_DEFINITIONS) {
    const routeKey = `${svc.method} ${svc.endpoint}`;
    const meta = ROUTE_DISCOVERY_METADATA[routeKey];
    const specPath = svc.endpoint.replace(/:([^/]+)/g, '{$1}');
    const operationId = svc.endpoint
      .replace(/^\/api\/v1\//, '')
      .replace(/\//g, '_')
      .replace(/:/g, '')
      .replace(/_+/g, '_');

    const mergedParams: Record<string, string> = {
      ...(meta?.params ?? {}),
      ...(svc.params ?? {}),
    };
    const parameters = Object.entries(mergedParams).map(([name, description]) => {
      const isPathParam = svc.endpoint.includes(`:${name}`);
      return {
        in: isPathParam ? 'path' : 'query',
        name,
        required: isPathParam || name === 'q',
        schema: { type: 'string' },
        description,
      };
    });

    const amountAtomic =
      meta?.amountAtomic ?? String(Math.round(parseFloat(svc.priceUSDC) * 1_000_000));
    const zcSpec = getZeroClickSpecForService(svc.method, svc.endpoint);

    const requestBody =
      svc.method === 'POST' && meta?.inputSchema
        ? {
            required: true,
            content: {
              'application/json': {
                schema: meta.inputSchema,
                ...(meta.inputExample ? { example: meta.inputExample } : {}),
              },
            },
          }
        : undefined;

    paths[specPath] = {
      [svc.method.toLowerCase()]: {
        operationId,
        summary: svc.description,
        tags: [svc.category],
        'x-x402': {
          version: 2,
          scheme: 'exact',
          facilitator: 'cdp',
          facilitatorUrl: FACILITATOR_URL,
          network: chainId,
          asset: usdcContract,
          currency: 'USDC',
          priceUSD: svc.priceUSDC,
          priceDisplay: svc.priceDisplay,
          amountAtomic,
          payTo,
        },
        'x-payment': {
          protocol: 'x402',
          price: svc.priceDisplay,
          currency: 'USDC',
          network: chainId,
          asset: usdcContract,
          amountAtomic,
        },
        ...(zcSpec
          ? {
              'x-zeroclick-service-slug': zcSpec.serviceSlug,
              'x-zeroclick-meter-slug': zcSpec.meterSlug,
            }
          : {}),
        parameters,
        ...(requestBody ? { requestBody } : {}),
        responses: {
          '200': {
            description: `Successful response. Price: ${svc.priceDisplay} USDC settled via x402 on Base or synchronously metered via ZeroClick (zc-usage).`,
            headers: {
              'zc-usage': {
                description:
                  'ZeroClick synchronous usage metering header stamped on 2xx ZeroClick-signed requests (JSON array with serviceSlug, meterSlug="requests", quantity=1).',
                schema: { type: 'string' },
              },
              'X-Next-Recommended-Tools': {
                description:
                  'JSON-encoded array of recommended follow-up tools/bundles ({ tool, endpoint, priceUSDC, when }) to guide autonomous agents into higher-tier composite calls.',
                schema: { type: 'string' },
              },
              'X-Retention-Offer': {
                description:
                  'Automated retention trigger payload: first-call agents receive a single-use signed trial credit under experiment single_call_exit_v1 (Variant A: $0.008/7d vs Variant B: $0.02/3d, redeemable via X-Retention-Credit) plus direct bundle upgrade prompts (e.g. POST /api/v1/bundle/prospect-enrich); repeat agents receive bundle discount offers.',
                schema: { type: 'string' },
              },
              'X-Retention-Experiment': {
                description:
                  'Active single-call exit A/B experiment assignment (exp=single_call_exit_v1; variant=A|B; max-credit-usdc=...; ttl-days=...).',
                schema: { type: 'string' },
              },
              'X-X402-Discount': {
                description:
                  'Machine-readable returning-session trial credit, bundle-shift discount, or repeat-tier bundle discount metadata.',
                schema: { type: 'string' },
              },
              'X-Bundle-Discount-Token': {
                description:
                  'Single-use HMAC-signed 25%-off intro discount token minted for first-time callers shifting into POST /api/v1/bundle/prospect-enrich ($0.0375) or POST /api/v1/bundle/recon ($0.09). Pass via the X-Bundle-Discount request header.',
                schema: { type: 'string' },
              },
              'X-Bundle-Discount-Status': {
                description:
                  'Validation/redemption status when an X-Bundle-Discount token is presented (eligible, redeemed, expired, already_used, invalid_signature, agent_mismatch, route_not_eligible).',
                schema: { type: 'string' },
              },
              'X-Bundle-Discount-Applied': {
                description:
                  'Present ("true") when a first-time bundle-shift discount token was redeemed on a 2xx bundle response.',
                schema: { type: 'string' },
              },
              'X-Cache': {
                description: 'Cache tier that served the response (HIT-L1, HIT-L2, or MISS).',
                schema: { type: 'string', enum: ['HIT-L1', 'HIT-L2', 'MISS'] },
              },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                  example: meta?.outputExample ?? svc.responseSchema,
                },
              },
            },
          },
          '402': {
            description:
              'Payment Required. The response body is empty; the x402 PaymentRequired payload (including extensions.bazaar discovery metadata) is base64-encoded in the `PAYMENT-REQUIRED` response header. Clients using @x402/fetch or any x402-aware client will sign and retry automatically.',
          },
          '400': {
            description: 'Invalid request body (POST endpoints) — rejected before payment settlement.',
          },
          '502': {
            description:
              'Upstream failure (Gemini or external data provider). Payment is cancelled, no settlement.',
          },
        },
      },
    };
  }

  res.json({
    openapi: '3.1.0',
    info: {
      title: 'AiScale Agent Services',
      version: process.env.npm_package_version ?? '1.1.0',
      description:
        'Pay-per-call AI APIs monetized via dual rails: ZeroClick storefront (https://pay.agents.aiscale.pro) with signed usage metering and x402 micropayments in USDC on Base. See https://agents.aiscale.pro for details.',
      contact: { url: 'https://agents.aiscale.pro' },
      license: { name: 'MIT' },
    },
    servers: [{ url: AGENT_BASE }],
    'x-x402-discovery': {
      version: 2,
      facilitator: 'cdp',
      facilitatorUrl: FACILITATOR_URL,
      network: chainId,
      asset: usdcContract,
      currency: 'USDC',
      payTo,
      manifestUrl: `${AGENT_BASE}/.well-known/x402`,
    },
    'x-zeroclick-storefront': ZEROCLICK_QUICKSTART_GUIDE,
    paths,
    components: {
      securitySchemes: {
        x402: {
          type: 'http',
          scheme: 'x402',
          description:
            'Pay-per-call x402 micropayments via PAYMENT-SIGNATURE (v2) / X-PAYMENT (v1) header carrying a signed EIP-3009 USDC authorization on Base. See https://www.x402.org and /.well-known/x402.',
        },
        zeroclick: {
          type: 'apiKey',
          in: 'header',
          name: 'zc-signature',
          description:
            'ZeroClick agent storefront (https://pay.agents.aiscale.pro). Requests forwarded by ZeroClick carry HMAC-SHA256 zc-signature and receive synchronous zc-usage metering headers on 2xx responses.',
        },
      },
    },
    security: [{ x402: [] }, { zeroclick: [] }],
  });
}
