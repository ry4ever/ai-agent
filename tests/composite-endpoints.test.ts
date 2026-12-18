import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';
import { ProspectRequestSchema, extractBusinessDomain, prospectHandler } from '../src/services/data-api/prospect';
import { tickerBriefHandler } from '../src/services/data-api/ticker-brief';
import { CompetitorRequestSchema, competitorHandler } from '../src/services/data-api/competitor';
import { extractUrlData } from '../src/services/data-api/extract';

vi.mock('../src/utils/cache', () => ({
  hashCacheKey: vi.fn((prefix: string, payload: unknown) => `${prefix}:${JSON.stringify(payload)}`),
  getCachedJson: vi.fn(async () => null),
  setCachedJson: vi.fn(async () => {}),
}));

vi.mock('../src/services/data-api/sentiment', () => ({
  getSentimentData: vi.fn(async (_req: Request, ticker: string) => ({
    ticker,
    score: 0.72,
    label: 'bullish',
    volume: 10,
    sources: 10,
    cachedAt: '2026-12-15T00:00:00.000Z',
  })),
}));

vi.mock('../src/services/data-api/news', () => ({
  getNewsSummaryData: vi.fn(async (_req: Request, query: string) => ({
    query,
    summaries: [
      {
        title: `${query} surges on strong AI demand`,
        summary: 'Analysts raise guidance after quarterly beat.',
        source: 'Reuters',
        url: 'https://example.com/news/1',
        publishedAt: '2026-12-15T00:00:00.000Z',
        relevance: 1,
      },
    ],
    totalResults: 1,
    generatedAt: '2026-12-15T00:00:00.000Z',
  })),
}));

vi.mock('../src/services/data-api/enrich', () => ({
  getEmailEnrichmentData: vi.fn(async (email: string) => ({
    email,
    firstName: 'Jane',
    lastName: 'Doe',
    fullName: 'Jane Doe',
    company: 'Stripe',
    role: 'VP of Engineering',
    linkedinUrl: 'https://linkedin.com/in/janedoe',
    confidence: 92,
    cachedAt: '2026-12-15T00:00:00.000Z',
  })),
}));

vi.mock('../src/services/data-api/company', () => ({
  getCompanyData: vi.fn(async (_req: Request, domain: string) => ({
    domain,
    name: 'Stripe',
    description: 'Financial infrastructure for the internet.',
    industry: 'Financial Technology',
    employeeCount: '5000+',
    founded: '2010',
    location: 'San Francisco, US',
    socialLinks: { twitter: 'https://x.com/stripe' },
    techStack: ['React', 'Ruby', 'Go'],
    cachedAt: '2026-12-15T00:00:00.000Z',
  })),
}));

vi.mock('../src/services/data-api/extract', () => ({
  extractUrlData: vi.fn(async (_req: Request, url: string) => ({
    url,
    title: 'Stripe Pricing',
    entities: [{ name: 'card_fee', type: 'number', value: '2.9% + 30¢' }],
    facts: ['Standard pricing is 2.9% + 30¢ per successful card charge', 'Custom enterprise volume plans available'],
    tables: [],
    wordCount: 420,
    extractedAt: '2026-12-18T00:00:00.000Z',
  })),
}));

vi.mock('../src/utils/gemini', () => ({
  getGeminiApiKey: vi.fn(() => null),
  getGeminiModels: vi.fn(() => ({
    lite: 'gemini-2.5-flash-lite',
    standard: 'gemini-2.5-flash',
    deep: 'gemini-2.5-flash',
  })),
  generateGeminiJson: vi.fn(),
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

describe('ProspectRequestSchema & extractBusinessDomain', () => {
  it('requires at least email or domain', () => {
    expect(ProspectRequestSchema.safeParse({}).success).toBe(false);
    expect(ProspectRequestSchema.safeParse({ email: 'jane@stripe.com' }).success).toBe(true);
    expect(ProspectRequestSchema.safeParse({ domain: 'stripe.com' }).success).toBe(true);
  });

  it('extracts business domains while ignoring free webmail providers', () => {
    expect(extractBusinessDomain('jane@stripe.com')).toBe('stripe.com');
    expect(extractBusinessDomain('jane@gmail.com')).toBeNull();
    expect(extractBusinessDomain('jane@gmail.com', 'stripe.com')).toBe('stripe.com');
  });
});

describe('GET /api/v1/ticker-brief/:ticker', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects invalid ticker with 400', async () => {
    const req = { params: { ticker: 'INVALID TICKER!!!' } } as unknown as Request;
    const res = mockRes();
    await tickerBriefHandler(req, res);
    expect(res.statusCode).toBe(400);
  });

  it('composes sentiment + news into a structured ticker brief', async () => {
    const req = { params: { ticker: 'nvda' } } as unknown as Request;
    const res = mockRes();
    await tickerBriefHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ticker: 'NVDA',
      signal: 'bullish',
      sentiment: { score: 0.72, label: 'bullish', volume: 10, sources: 10 },
    });
    const body = res.body as { headlines: unknown[]; catalysts: string[] };
    expect(body.headlines).toHaveLength(1);
    expect(body.catalysts.length).toBeGreaterThan(0);
  });
});

describe('POST /api/v1/prospect', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects missing email and domain with 400', async () => {
    const req = { body: { name: 'Jane' } } as unknown as Request;
    const res = mockRes();
    await prospectHandler(req, res);
    expect(res.statusCode).toBe(400);
  });

  it('composes email enrichment, company profile, news, and dossier', async () => {
    const req = { body: { email: 'jane@stripe.com', goal: 'Pitch API billing' } } as unknown as Request;
    const res = mockRes();
    await prospectHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      contact: { email: 'jane@stripe.com', fullName: 'Jane Doe', role: 'VP of Engineering' },
      company: { domain: 'stripe.com', name: 'Stripe', industry: 'Financial Technology' },
    });
    const body = res.body as {
      recentNews: unknown[];
      dossier: { suggestedSubjectLine: string; personalizationHooks: string[]; qualificationScore: number };
    };
    expect(body.recentNews).toHaveLength(1);
    expect(body.dossier.suggestedSubjectLine).toContain('Stripe');
    expect(body.dossier.personalizationHooks.length).toBeGreaterThan(0);
    expect(body.dossier.qualificationScore).toBeGreaterThanOrEqual(1);
  });
});

describe('POST /api/v1/competitor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('validates domain and optional fields', () => {
    expect(CompetitorRequestSchema.safeParse({}).success).toBe(false);
    expect(CompetitorRequestSchema.safeParse({ domain: 'invalid domain!' }).success).toBe(false);
    expect(CompetitorRequestSchema.safeParse({ domain: 'stripe.com' }).success).toBe(true);
    expect(
      CompetitorRequestSchema.safeParse({
        domain: 'stripe.com',
        focusUrl: 'https://stripe.com/pricing',
        yourProduct: 'x402 agent micropayments',
      }).success
    ).toBe(true);
  });

  it('rejects invalid domain with 400', async () => {
    const req = { body: { domain: 'not a valid domain' } } as unknown as Request;
    const res = mockRes();
    await competitorHandler(req, res);
    expect(res.statusCode).toBe(400);
  });

  it('composes company, extracted pricing page, recent news, and competitor dossier', async () => {
    const req = {
      body: { domain: 'stripe.com', yourProduct: 'Sub-cent USDC micropayments for AI agents' },
    } as unknown as Request;
    const res = mockRes();
    await competitorHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      domain: 'stripe.com',
      company: { domain: 'stripe.com', name: 'Stripe', industry: 'Financial Technology' },
      extractedPage: { url: 'https://stripe.com/pricing', title: 'Stripe Pricing' },
    });
    const body = res.body as {
      recentNews: unknown[];
      dossier: {
        executiveSummary: string;
        pricingSignals: string[];
        strengths: string[];
        opportunitiesToWin: string[];
        recentMoves: string[];
        battlecardTalkingPoints: string[];
        threatLevel: string;
      };
    };
    expect(body.recentNews).toHaveLength(1);
    expect(body.dossier.pricingSignals.length).toBeGreaterThan(0);
    expect(body.dossier.strengths.length).toBeGreaterThan(0);
    expect(body.dossier.opportunitiesToWin.length).toBeGreaterThan(0);
    expect(body.dossier.recentMoves.length).toBeGreaterThan(0);
    expect(body.dossier.battlecardTalkingPoints.length).toBeGreaterThan(0);
    expect(['low', 'medium', 'high']).toContain(body.dossier.threatLevel);
  });

  it('falls back to homepage extraction when /pricing fails', async () => {
    const mockedExtract = vi.mocked(extractUrlData);
    mockedExtract
      .mockRejectedValueOnce(new Error('Target URL returned HTTP 404'))
      .mockResolvedValueOnce({
        url: 'https://acme.io',
        title: 'Acme Home',
        entities: [],
        facts: ['Acme offers enterprise workflow automation plans'],
        tables: [],
        wordCount: 200,
        extractedAt: '2026-12-18T00:00:00.000Z',
      });

    const req = { body: { domain: 'acme.io' } } as unknown as Request;
    const res = mockRes();
    await competitorHandler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mockedExtract).toHaveBeenNthCalledWith(1, req, 'https://acme.io/pricing');
    expect(mockedExtract).toHaveBeenNthCalledWith(2, req, 'https://acme.io');
    expect((res.body as { extractedPage: { url: string } }).extractedPage.url).toBe('https://acme.io');
  });
});
