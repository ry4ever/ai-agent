/**
 * ZeroClick billing configuration for AiScale Agent Services.
 *
 * Maps each billable Express route to its ZeroClick catalog serviceSlug and
 * meterSlug. Storefront: https://pay.agents.aiscale.pro
 */

export const ZEROCLICK_DEFAULT_SIGNING_SECRET_KID = 'hsec_FBxlXXAd4Vp3X1-3mLEKi';
export const ZEROCLICK_DEFAULT_METER_SLUG = 'requests';
export const ZEROCLICK_STOREFRONT_URL = 'https://pay.agents.aiscale.pro';

export interface ZeroClickRouteSpec {
  serviceSlug: string;
  meterSlug: string;
  quantity: number;
}

export const ZEROCLICK_ROUTES = {
  'GET /api/v1/sentiment/:ticker': {
    serviceSlug: 'stock-sentiment',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'GET /api/v1/company/:domain': {
    serviceSlug: 'company-profile',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'GET /api/v1/enrich/email/:email': {
    serviceSlug: 'email-enrichment',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'GET /api/v1/news/summary': {
    serviceSlug: 'news-summary',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'POST /api/v1/extract': {
    serviceSlug: 'structured-extraction',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'POST /api/v1/analyze/contract': {
    serviceSlug: 'contract-analysis',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'POST /api/v1/review/code': {
    serviceSlug: 'code-review',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
  'POST /api/v1/research': {
    serviceSlug: 'research-synthesis',
    meterSlug: ZEROCLICK_DEFAULT_METER_SLUG,
    quantity: 1,
  },
} as const satisfies Record<string, ZeroClickRouteSpec>;

export type ZeroClickRouteKey = keyof typeof ZEROCLICK_ROUTES;
