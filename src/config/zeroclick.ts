import { PRICING, type PricingKey } from './pricing';

/**
 * ZeroClick billing configuration for AiScale Agent Services.
 *
 * Maps each billable Express route to its ZeroClick catalog serviceSlug,
 * meterSlug, canonical analytics endpoint label, and pricing key.
 * Storefront: https://pay.agents.aiscale.pro
 */

export const ZEROCLICK_DEFAULT_SIGNING_SECRET_KID = 'hsec_FBxlXXAd4Vp3X1-3mLEKi';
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
