import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';
import { MCP_TOOLS } from '../src/mcp/tools';
import { buildLlmsTxt } from '../src/discovery/llms';
import { landingHandler } from '../src/discovery/landing';
import { routeConfigs } from '../src/config/x402-bazaar-config';
import { sentimentHandler } from '../src/services/data-api/sentiment';
import { companyHandler } from '../src/services/data-api/company';
import { clearMemoryCache } from '../src/utils/cache';

const mockRedisGet = vi.fn();

vi.mock('../src/utils/redis', () => ({
  getRedisClient: vi.fn(() => ({
    get: mockRedisGet,
    setex: vi.fn(async () => 'OK'),
  })),
}));

function mockRes() {
  const res: Record<string, unknown> = { statusCode: 200 };
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  return res as unknown as Response & { statusCode: number; body?: unknown };
}

describe('High-AOV composite discovery steering', () => {
  it('places composite dossier tools at the top of MCP_TOOLS ahead of atomic tools', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(names.slice(0, 3)).toEqual([
      'get_ticker_brief',
      'build_prospect_dossier',
      'build_competitor_dossier',
    ]);
    expect(names.indexOf('get_ticker_brief')).toBeLessThan(names.indexOf('get_sentiment'));
    expect(names.indexOf('build_prospect_dossier')).toBeLessThan(names.indexOf('get_company_profile'));
    expect(names.indexOf('build_competitor_dossier')).toBeLessThan(names.indexOf('extract_structured_data'));
  });

  it('features composite dossiers ahead of atomic data APIs in llms.txt', () => {
    const txt = buildLlmsTxt();
    const compositeIdx = txt.indexOf('## Recommended composite dossiers');
    const atomicIdx = txt.indexOf('## Atomic Data APIs');
    const tickerBriefIdx = txt.indexOf('/api/v1/ticker-brief/:ticker');
    const prospectIdx = txt.indexOf('/api/v1/prospect');
    const competitorIdx = txt.indexOf('/api/v1/competitor');
    const sentimentIdx = txt.indexOf('/api/v1/sentiment/:ticker');

    expect(compositeIdx).toBeGreaterThan(-1);
    expect(atomicIdx).toBeGreaterThan(compositeIdx);
    expect(tickerBriefIdx).toBeGreaterThan(compositeIdx);
    expect(tickerBriefIdx).toBeLessThan(sentimentIdx);
    expect(prospectIdx).toBeLessThan(sentimentIdx);
    expect(competitorIdx).toBeLessThan(sentimentIdx);
  });

  it('aligns x402 Bazaar output examples with actual sub-agent handler JSON schemas', () => {
    const getExample = (key: string) =>
      (routeConfigs[key].extensions?.bazaar as { info?: { output?: { example?: Record<string, unknown> } } })
        ?.info?.output?.example;

    expect(Object.keys(getExample('POST /api/v1/analyze/contract') ?? {})).toEqual(
      expect.arrayContaining(['summary', 'keyTerms', 'risks', 'redFlags', 'overallRiskScore', 'analyzedAt'])
    );
    expect(Object.keys(getExample('POST /api/v1/review/code') ?? {})).toEqual(
      expect.arrayContaining(['summary', 'vulnerabilities', 'codeSmells', 'suggestions', 'overallScore', 'reviewedAt'])
    );
    expect(Object.keys(getExample('POST /api/v1/research') ?? {})).toEqual(
      expect.arrayContaining(['question', 'summary', 'keyFindings', 'sections', 'citations', 'confidence', 'generatedAt'])
    );
    expect(Object.keys(getExample('POST /api/v1/competitor') ?? {})).toEqual(
      expect.arrayContaining(['domain', 'company', 'extractedPage', 'recentNews', 'dossier', 'generatedAt'])
    );
  });

  it('renders concrete use-case templates on the landing page', () => {
    let html = '';
    const res = {
      setHeader: vi.fn(),
      vary: vi.fn(),
      send: vi.fn((body: string) => { html = body; }),
    } as unknown as Response;

    landingHandler({} as Request, res);
    expect(html).toContain('CI PR Security Code Review');
    expect(html).toContain('Sales Lead &amp; Competitor Battlecard');
    expect(html).toContain('Pre-Sign Contract Risk Audit');
    expect(html).toContain('Market &amp; Deep Research Briefings');
  });
});

describe('Composite follow-up hints on atomic endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearMemoryCache();
  });

  it('includes suggestedNext hint for /api/v1/ticker-brief on GET /api/v1/sentiment/:ticker', async () => {
    mockRedisGet.mockResolvedValueOnce(
      JSON.stringify({
        ticker: 'NVDA',
        score: 0.65,
        label: 'bullish',
        volume: 14,
        sources: 14,
        cachedAt: '2026-12-18T00:00:00.000Z',
      })
    );

    const req = { params: { ticker: 'nvda' } } as unknown as Request;
    const res = mockRes();
    await sentimentHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ticker: 'NVDA',
      score: 0.65,
      label: 'bullish',
      suggestedNext: {
        endpoint: 'GET /api/v1/ticker-brief/NVDA',
        mcpTool: 'get_ticker_brief',
        priceUSDC: '$0.02',
      },
    });
  });

  it('includes suggestedNext hints for /api/v1/prospect and /api/v1/competitor on GET /api/v1/company/:domain', async () => {
    mockRedisGet.mockResolvedValueOnce(
      JSON.stringify({
        domain: 'stripe.com',
        name: 'Stripe',
        description: 'Financial infrastructure for the internet.',
        industry: 'Financial Technology',
        employeeCount: '5000+',
        founded: '2010',
        location: 'San Francisco, US',
        socialLinks: {},
        techStack: ['React', 'Ruby'],
        cachedAt: '2026-12-18T00:00:00.000Z',
      })
    );

    const req = { params: { domain: 'stripe.com' } } as unknown as Request;
    const res = mockRes();
    await companyHandler(req, res);

    expect(res.statusCode).toBe(200);
    const body = res.body as {
      domain: string;
      suggestedNext: Array<{ endpoint: string; mcpTool: string; priceUSDC: string; exampleBody: { domain: string } }>;
    };
    expect(body.domain).toBe('stripe.com');
    expect(body.suggestedNext).toHaveLength(2);
    expect(body.suggestedNext[0]).toMatchObject({
      endpoint: 'POST /api/v1/prospect',
      mcpTool: 'build_prospect_dossier',
      priceUSDC: '$0.04',
      exampleBody: { domain: 'stripe.com' },
    });
    expect(body.suggestedNext[1]).toMatchObject({
      endpoint: 'POST /api/v1/competitor',
      mcpTool: 'build_competitor_dossier',
      priceUSDC: '$0.10',
      exampleBody: { domain: 'stripe.com' },
    });
  });
});
