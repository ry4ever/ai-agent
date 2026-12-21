import { PRICING, type PricingKey } from './pricing';

/**
 * ZeroClick billing configuration for AiScale Agent Services.
 *
 * Maps each billable Express route to its ZeroClick catalog serviceSlug,
 * meterSlug, canonical analytics endpoint label, and pricing key.
 * Storefront: https://pay.agents.aiscale.pro
 */

export const ZEROCLICK_DEFAULT_SIGNING_SECRET_KID = 'hsec_FBxlXXAd4Vp3X1-3mLEKi';
export const ZEROCLICK_DEFAULT_SELLER_ID = 'sel_d8v4aIt8I03GnNoEiheTj';
export const ZEROCLICK_DEFAULT_METER_SLUG = 'requests';
export const ZEROCLICK_STOREFRONT_URL = 'https://pay.agents.aiscale.pro';

export interface ZeroClickRouteSpec {
  serviceSlug: string;
  meterSlug: string;
  quantity: number;
  pricingKey: PricingKey;
  endpointLabel: string;
}

export function priceUsdForSpec(spec: ZeroClickRouteSpec): number {
  return parseInt(PRICING[spec.pricingKey], 10) / 1_000_000;
}

export const ZEROCLICK_ROUTES = {
  'GET /api/v1/sentiment/:ticker': {
    serviceSlug: 'stock-sentiment',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'SENTIMENT',
    endpointLabel: '/api/v1/sentiment',
  },
  'GET /api/v1/company/:domain': {
    serviceSlug: 'company-profile',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'COMPANY',
    endpointLabel: '/api/v1/company',
  },
  'GET /api/v1/enrich/email/:email': {
    serviceSlug: 'email-enrichment',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'ENRICH',
    endpointLabel: '/api/v1/enrich/email',
  },
  'GET /api/v1/news/summary': {
    serviceSlug: 'news-summary',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'NEWS',
    endpointLabel: '/api/v1/news/summary',
  },
  'POST /api/v1/extract': {
    serviceSlug: 'structured-extraction',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'EXTRACT',
    endpointLabel: '/api/v1/extract',
  },
  'GET /api/v1/ticker-brief/:ticker': {
    serviceSlug: 'ticker-brief',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'TICKER_BRIEF',
    endpointLabel: '/api/v1/ticker-brief',
  },
  'POST /api/v1/prospect': {
    serviceSlug: 'prospect-dossier',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'PROSPECT',
    endpointLabel: '/api/v1/prospect',
  },
  'POST /api/v1/competitor': {
    serviceSlug: 'competitor-dossier',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'COMPETITOR',
    endpointLabel: '/api/v1/competitor',
  },
  'POST /api/v1/bundle/prospect-enrich': {
    serviceSlug: 'prospect-enrich-bundle',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'BUNDLE_PROSPECT_ENRICH',
    endpointLabel: '/api/v1/bundle/prospect-enrich',
  },
  'POST /api/v1/bundle/recon': {
    serviceSlug: 'account-recon-bundle',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'BUNDLE_RECON',
    endpointLabel: '/api/v1/bundle/recon',
  },
  'POST /api/v1/analyze/contract': {
    serviceSlug: 'contract-analysis',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'CONTRACT_ANALYZER',
    endpointLabel: '/api/v1/analyze/contract',
  },
  'POST /api/v1/review/code': {
    serviceSlug: 'code-review',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'CODE_REVIEWER',
    endpointLabel: '/api/v1/review/code',
  },
  'POST /api/v1/research': {
    serviceSlug: 'research-synthesis',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
    pricingKey: 'RESEARCH_SYNTH',
    endpointLabel: '/api/v1/research',
  },
} as const satisfies Record<string, ZeroClickRouteSpec>;

export type ZeroClickRouteKey = keyof typeof ZEROCLICK_ROUTES;

export interface ZeroClickMeteringExample {
  endpoint: string;
  method: 'GET' | 'POST';
  serviceSlug: string;
  meterSlug: string;
  priceUSDC: string;
  examplePath: string;
  exampleBody?: Record<string, unknown>;
  signedRequestHeaders: Record<string, string>;
  responseUsageHeader: string;
  curlExample: string;
}

export interface ZeroClickQuickStartGuide {
  provider: 'ZeroClick';
  storefrontUrl: string;
  llmsTxtUrl: string;
  llmsFullTxtUrl: string;
  manifestUrl: string;
  paymentModes: readonly string[];
  meterSlug: string;
  signingProtocol: {
    algorithm: string;
    inboundHeaders: readonly string[];
    outboundUsageHeader: string;
    billingGuarantee: string;
  };
  quickStartSteps: readonly string[];
  featuredSignedMeteringExamples: readonly ZeroClickMeteringExample[];
}

const ROUTE_BY_METHOD_AND_PATH = new Map<string, ZeroClickRouteSpec>(
  Object.entries(ZEROCLICK_ROUTES).map(([key, spec]) => [key, spec])
);

export function getZeroClickSpecForService(
  method: string,
  endpoint: string
): ZeroClickRouteSpec | null {
  return ROUTE_BY_METHOD_AND_PATH.get(`${method.toUpperCase()} ${endpoint}`) ?? null;
}

/**
 * Machine-readable ZeroClick storefront quick-start guide and signed usage
 * metering examples published on `/.well-known/*`, `/openapi.json`, and `/llms.txt`
 * to drive agent acquisition on https://pay.agents.aiscale.pro.
 */
export const ZEROCLICK_QUICKSTART_GUIDE: ZeroClickQuickStartGuide = {
  provider: 'ZeroClick',
  storefrontUrl: ZEROCLICK_STOREFRONT_URL,
  llmsTxtUrl: `${ZEROCLICK_STOREFRONT_URL}/llms.txt?src=well-known`,
  llmsFullTxtUrl: `${ZEROCLICK_STOREFRONT_URL}/llms-full.txt?src=well-known`,
  manifestUrl: `${ZEROCLICK_STOREFRONT_URL}/manifest.json?src=well-known`,
  paymentModes: ['pay_as_you_go', 'prepaid_credits'],
  meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
  signingProtocol: {
    algorithm: 'HMAC-SHA256',
    inboundHeaders: ['zc-signature', 'zc-timestamp', 'zc-request-id'],
    outboundUsageHeader: 'zc-usage',
    billingGuarantee:
      'Synchronous usage metering via zc-usage is stamped exclusively on HTTP 2xx responses; 400 validation errors, 401/402 denials, and 5xx upstream failures are never billed.',
  },
  quickStartSteps: [
    `1. Discover live prices and buying steps at ${ZEROCLICK_STOREFRONT_URL}/llms.txt?src=well-known (or ${ZEROCLICK_STOREFRONT_URL}/manifest.json?src=well-known) — no crypto wallet required.`,
    `2. Purchase Pay-as-you-go or Prepaid credits on ${ZEROCLICK_STOREFRONT_URL}; ZeroClick forwards signed requests with zc-signature to https://agents.aiscale.pro.`,
    '3. On HTTP 200 responses, AiScale returns the JSON payload plus a synchronous zc-usage header (meterSlug="requests", quantity=1) confirming exact metered settlement.',
  ],
  featuredSignedMeteringExamples: [
    {
      endpoint: '/api/v1/research',
      method: 'POST',
      serviceSlug: ZEROCLICK_ROUTES['POST /api/v1/research'].serviceSlug,
      meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
      priceUSDC: `$${priceUsdForSpec(ZEROCLICK_ROUTES['POST /api/v1/research']).toFixed(2)}`,
      examplePath: '/api/v1/research',
      exampleBody: {
        question: 'Compare enterprise adoption of ZeroClick and x402 agent payment rails',
        depth: 'standard',
      },
      signedRequestHeaders: {
        'Content-Type': 'application/json',
        'zc-signature': 't=1766320000,v1=<hmac_sha256_hex>',
        'zc-request-id': 'req_zc_research_01',
      },
      responseUsageHeader: JSON.stringify([
        { serviceSlug: 'research-synthesis', meterSlug: 'requests', quantity: 1 },
      ]),
      curlExample: `curl -X POST ${ZEROCLICK_STOREFRONT_URL}/api/v1/research -H "Content-Type: application/json" -H "Authorization: Bearer <ZEROCLICK_TOKEN>" -d '{"question":"Compare enterprise adoption of ZeroClick and x402 agent payment rails","depth":"standard"}'`,
    },
    {
      endpoint: '/api/v1/prospect',
      method: 'POST',
      serviceSlug: ZEROCLICK_ROUTES['POST /api/v1/prospect'].serviceSlug,
      meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
      priceUSDC: `$${priceUsdForSpec(ZEROCLICK_ROUTES['POST /api/v1/prospect']).toFixed(2)}`,
      examplePath: '/api/v1/prospect',
      exampleBody: {
        email: 'jane@stripe.com',
        domain: 'stripe.com',
        goal: 'Introduce pay-per-call AI agent infrastructure',
      },
      signedRequestHeaders: {
        'Content-Type': 'application/json',
        'zc-signature': 't=1766320000,v1=<hmac_sha256_hex>',
        'zc-request-id': 'req_zc_prospect_01',
      },
      responseUsageHeader: JSON.stringify([
        { serviceSlug: 'prospect-dossier', meterSlug: 'requests', quantity: 1 },
      ]),
      curlExample: `curl -X POST ${ZEROCLICK_STOREFRONT_URL}/api/v1/prospect -H "Content-Type: application/json" -H "Authorization: Bearer <ZEROCLICK_TOKEN>" -d '{"email":"jane@stripe.com","domain":"stripe.com"}'`,
    },
    {
      endpoint: '/api/v1/company/:domain',
      method: 'GET',
      serviceSlug: ZEROCLICK_ROUTES['GET /api/v1/company/:domain'].serviceSlug,
      meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
      priceUSDC: `$${priceUsdForSpec(ZEROCLICK_ROUTES['GET /api/v1/company/:domain'])}`,
      examplePath: '/api/v1/company/stripe.com',
      signedRequestHeaders: {
        'zc-signature': 't=1766320000,v1=<hmac_sha256_hex>',
        'zc-request-id': 'req_zc_company_01',
      },
      responseUsageHeader: JSON.stringify([
        { serviceSlug: 'company-profile', meterSlug: 'requests', quantity: 1 },
      ]),
      curlExample: `curl ${ZEROCLICK_STOREFRONT_URL}/api/v1/company/stripe.com -H "Authorization: Bearer <ZEROCLICK_TOKEN>"`,
    },
  ],
};
