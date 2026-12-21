import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';
import express from 'express';
import type { Request, Response } from 'express';
import { MCP_TOOLS, MCP_WORKFLOW_PROMPTS, renderWorkflowPrompt } from '../src/mcp/tools';
import { buildLlmsTxt } from '../src/discovery/llms';
import { landingHandler } from '../src/discovery/landing';
import { openapiHandler } from '../src/discovery/openapi';
import { routeConfigs, BAZAAR_CROSS_ENDPOINT_TEMPLATES } from '../src/config/x402-bazaar-config';
import { sentimentHandler } from '../src/services/data-api/sentiment';
import { companyHandler } from '../src/services/data-api/company';
import { enrichHandler } from '../src/services/data-api/enrich';
import {
  nextRecommendedToolsHeader,
  NEXT_RECOMMENDED_TOOLS_HEADER,
  formatNextRecommendedToolsHeader,
} from '../src/middleware/next-recommended-tools';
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
  it('places discounted bundle and composite dossier tools at the top of MCP_TOOLS ahead of atomic tools', () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(names.slice(0, 5)).toEqual([
      'run_account_recon_bundle',
      'run_prospect_enrich_bundle',
      'get_ticker_brief',
      'build_prospect_dossier',
      'build_competitor_dossier',
    ]);
    expect(names.indexOf('run_account_recon_bundle')).toBeLessThan(names.indexOf('enrich_email'));
    expect(names.indexOf('run_prospect_enrich_bundle')).toBeLessThan(names.indexOf('enrich_email'));
    expect(names.indexOf('get_ticker_brief')).toBeLessThan(names.indexOf('get_sentiment'));
    expect(names.indexOf('build_prospect_dossier')).toBeLessThan(names.indexOf('get_company_profile'));
    expect(names.indexOf('build_competitor_dossier')).toBeLessThan(names.indexOf('extract_structured_data'));
  });

  it('features bundled workflows and composite dossiers ahead of atomic data APIs in llms.txt', () => {
    const txt = buildLlmsTxt();
    const bundleIdx = txt.indexOf('## Bundled workflows');
    const compositeIdx = txt.indexOf('## Recommended composite dossiers');
    const atomicIdx = txt.indexOf('## Atomic Data APIs');
    const prospectEnrichIdx = txt.indexOf('/api/v1/bundle/prospect-enrich');
    const reconIdx = txt.indexOf('/api/v1/bundle/recon');
    const tickerBriefIdx = txt.indexOf('/api/v1/ticker-brief/:ticker');
    const prospectIdx = txt.indexOf('/api/v1/prospect');
    const competitorIdx = txt.indexOf('/api/v1/competitor');
    const sentimentIdx = txt.indexOf('/api/v1/sentiment/:ticker');

    expect(bundleIdx).toBeGreaterThan(-1);
    expect(compositeIdx).toBeGreaterThan(bundleIdx);
    expect(atomicIdx).toBeGreaterThan(compositeIdx);
    expect(prospectEnrichIdx).toBeGreaterThan(bundleIdx);
    expect(prospectEnrichIdx).toBeLessThan(compositeIdx);
    expect(reconIdx).toBeGreaterThan(bundleIdx);
    expect(reconIdx).toBeLessThan(compositeIdx);
    expect(txt).toContain(NEXT_RECOMMENDED_TOOLS_HEADER);
    expect(txt).toContain('Save up to 38%');
    expect(txt).toContain('Save up to 33%');
    expect(txt).toContain('$0.0375');
    expect(txt).toContain('$0.09');
    expect(txt).toContain('X-Bundle-Discount-Token');
    expect(txt).toContain('X-Bundle-Discount');
    expect(tickerBriefIdx).toBeGreaterThan(compositeIdx);
    expect(tickerBriefIdx).toBeLessThan(sentimentIdx);
    expect(prospectIdx).toBeLessThan(sentimentIdx);
    expect(competitorIdx).toBeLessThan(sentimentIdx);

    const reconTool = MCP_TOOLS.find((t) => t.name === 'run_account_recon_bundle')!;
    const prospectBundleTool = MCP_TOOLS.find((t) => t.name === 'run_prospect_enrich_bundle')!;
    expect(reconTool.description).toContain('SAVE UP TO 33%');
    expect(reconTool.description).toContain('$0.09');
    expect(reconTool.description).toContain('X-Bundle-Discount');
    expect(prospectBundleTool.description).toContain('SAVE UP TO 38%');
    expect(prospectBundleTool.description).toContain('$0.0375');
    expect(prospectBundleTool.description).toContain('X-Bundle-Discount');
  });

  it('aligns x402 Bazaar output examples with actual sub-agent and bundle handler JSON schemas', () => {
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
    expect(Object.keys(getExample('POST /api/v1/bundle/prospect-enrich') ?? {})).toEqual(
      expect.arrayContaining(['domain', 'contacts', 'primaryContact', 'company', 'recentNews', 'dossier', 'bundlePricing', 'generatedAt'])
    );
    expect(Object.keys(getExample('POST /api/v1/bundle/recon') ?? {})).toEqual(
      expect.arrayContaining(['targetDomain', 'competitorDomain', 'contacts', 'prospect', 'competitor', 'reconSummary', 'bundlePricing', 'generatedAt'])
    );
    expect(Object.keys(getExample('GET /api/v1/sentiment/:ticker') ?? {})).toEqual(
      expect.arrayContaining(['ticker', 'score', 'label', 'volume', 'sources', 'cachedAt'])
    );
    expect(Object.keys(getExample('GET /api/v1/company/:domain') ?? {})).toEqual(
      expect.arrayContaining(['domain', 'name', 'description', 'industry', 'employeeCount', 'founded', 'location', 'socialLinks', 'techStack', 'cachedAt'])
    );
    expect(Object.keys(getExample('GET /api/v1/enrich/email/:email') ?? {})).toEqual(
      expect.arrayContaining(['email', 'firstName', 'lastName', 'fullName', 'company', 'role', 'linkedinUrl', 'confidence', 'cachedAt'])
    );
    expect(Object.keys(getExample('GET /api/v1/news/summary') ?? {})).toEqual(
      expect.arrayContaining(['query', 'summaries', 'totalResults', 'generatedAt'])
    );
  });

  it('publishes cross-endpoint prompt templates in Bazaar descriptions, MCP prompts, and /llms.txt', () => {
    expect(BAZAAR_CROSS_ENDPOINT_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    expect(routeConfigs['GET /api/v1/sentiment/:ticker'].description).toContain('/api/v1/company/');
    expect(routeConfigs['GET /api/v1/sentiment/:ticker'].description).toContain('/api/v1/ticker-brief/');
    expect(routeConfigs['GET /api/v1/company/:domain'].description).toContain('/api/v1/sentiment/');
    expect(routeConfigs['GET /api/v1/company/:domain'].description).toContain('/api/v1/ticker-brief/');
    expect(routeConfigs['POST /api/v1/analyze/contract'].description).toContain('/api/v1/research');
    expect(routeConfigs['POST /api/v1/research'].description).toContain('/api/v1/ticker-brief/');

    expect(MCP_WORKFLOW_PROMPTS.length).toBeGreaterThanOrEqual(4);
    const rendered = renderWorkflowPrompt('market_sentiment_to_ticker_brief', {
      ticker: 'NVDA',
      domain: 'nvidia.com',
    });
    expect(rendered?.messages[0].content.text).toContain('get_sentiment');
    expect(rendered?.messages[0].content.text).toContain('get_ticker_brief');
    expect(rendered?.messages[0].content.text).toContain('get_company_profile');
    expect(rendered?.messages[0].content.text).toContain('synthesize_research');

    const watchlistRendered = renderWorkflowPrompt('watchlist_sentiment_tracking', {
      tickers: 'NVDA,AAPL,BTC',
    });
    expect(watchlistRendered?.messages[0].content.text).toContain('get_sentiment');
    expect(watchlistRendered?.messages[0].content.text).toContain('get_ticker_brief');
    expect(watchlistRendered?.messages[0].content.text).toContain('NVDA, AAPL, BTC');

    const sentimentTool = MCP_TOOLS.find((t) => t.name === 'get_sentiment')!;
    expect(sentimentTool.description).toContain('FINANCIAL SENTIMENT TRACKER');
    expect(sentimentTool.description).toContain('$0.002');
    expect(sentimentTool.description).toContain('get_ticker_brief');
    expect(sentimentTool._meta).toMatchObject({
      category: 'financial_sentiment_tracking',
      priceUSDC: '$0.002',
      chainingTarget: 'GET /api/v1/ticker-brief/:ticker',
      workflowPrompts: expect.arrayContaining([
        'watchlist_sentiment_tracking',
        'market_sentiment_to_ticker_brief',
      ]),
    });

    const txt = buildLlmsTxt();
    expect(txt).toContain('## Cross-endpoint workflow prompt templates');
    expect(txt).toContain('/api/v1/analyze/contract');
    expect(txt).toContain('/api/v1/research');
    expect(txt).toContain('/api/v1/enrich/email');
  });

  it('documents X-Next-Recommended-Tools response header and bundle paths in /openapi.json', () => {
    const res = mockRes();
    openapiHandler({} as Request, res);
    const spec = res.body as {
      paths: Record<string, Record<string, { responses: Record<string, { headers?: Record<string, unknown> }> }>>;
    };
    expect(spec.paths['/api/v1/bundle/prospect-enrich']?.post).toBeDefined();
    expect(spec.paths['/api/v1/bundle/recon']?.post).toBeDefined();
    expect(
      spec.paths['/api/v1/enrich/email/{email}']?.get?.responses?.['200']?.headers?.[NEXT_RECOMMENDED_TOOLS_HEADER]
    ).toBeDefined();
    expect(
      spec.paths['/api/v1/enrich/email/{email}']?.get?.responses?.['200']?.headers?.['X-Bundle-Discount-Token']
    ).toBeDefined();
    expect(
      spec.paths['/api/v1/bundle/prospect-enrich']?.post?.responses?.['200']?.headers?.['X-Bundle-Discount-Applied']
    ).toBeDefined();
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
    const sentBody = res.body as {
      suggestedNext: { description: string };
      nextRecommendedTools: Array<{ tool: string; endpoint: string; when: string }>;
    };
    expect(sentBody.suggestedNext.description).toContain('bullish');
    expect(sentBody.suggestedNext.description).toContain('GET /api/v1/ticker-brief/NVDA');
    expect(sentBody.nextRecommendedTools[0]).toMatchObject({
      tool: 'get_ticker_brief',
      endpoint: 'GET /api/v1/ticker-brief/NVDA',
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
      recommendedBundle: { endpoint: string; mcpTool: string; priceUSDC: string; maxSavingsPct: number; exampleBody: { domain: string } };
      suggestedNext: Array<{ endpoint: string; mcpTool: string; priceUSDC: string; exampleBody: { domain: string } }>;
    };
    expect(body.domain).toBe('stripe.com');
    expect(body.recommendedBundle).toMatchObject({
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      mcpTool: 'run_prospect_enrich_bundle',
      priceUSDC: '$0.05',
      maxSavingsPct: 38,
      exampleBody: { domain: 'stripe.com' },
    });
    expect(body.suggestedNext).toHaveLength(2);
    expect(body.suggestedNext[0]).toMatchObject({
      endpoint: 'POST /api/v1/prospect',
      mcpTool: 'build_prospect_dossier',
      priceUSDC: '$0.05',
      exampleBody: { domain: 'stripe.com' },
    });
    expect(body.suggestedNext[1]).toMatchObject({
      endpoint: 'POST /api/v1/competitor',
      mcpTool: 'build_competitor_dossier',
      priceUSDC: '$0.10',
      exampleBody: { domain: 'stripe.com' },
    });
  });

  it('includes suggestedNext bundle and prospect hints on GET /api/v1/enrich/email/:email', async () => {
    mockRedisGet.mockResolvedValueOnce(
      JSON.stringify({
        email: 'jane@stripe.com',
        firstName: 'Jane',
        lastName: 'Doe',
        fullName: 'Jane Doe',
        company: 'Stripe',
        role: 'VP Engineering',
        linkedinUrl: 'https://linkedin.com/in/janedoe',
        confidence: 92,
        cachedAt: '2026-12-19T00:00:00.000Z',
      })
    );

    const req = { params: { email: 'jane@stripe.com' } } as unknown as Request;
    const res = mockRes();
    await enrichHandler(req, res);

    expect(res.statusCode).toBe(200);
    const body = res.body as {
      email: string;
      recommendedBundle: {
        endpoint: string;
        mcpTool: string;
        priceUSDC: string;
        maxSavingsPct: number;
        description: string;
        exampleBody: { emails: string[]; domain?: string };
      };
      suggestedNext: Array<{ endpoint: string; mcpTool: string; priceUSDC: string; exampleBody: Record<string, unknown> }>;
    };
    expect(body.email).toBe('jane@stripe.com');
    expect(body.recommendedBundle).toMatchObject({
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      mcpTool: 'run_prospect_enrich_bundle',
      priceUSDC: '$0.05',
      maxSavingsPct: 38,
      exampleBody: { emails: ['jane@stripe.com'], domain: 'stripe.com' },
    });
    expect(body.recommendedBundle.description).toContain('jane@stripe.com');
    expect(body.recommendedBundle.description).toContain('stripe.com');
    expect(body.suggestedNext[0]).toMatchObject({
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      mcpTool: 'run_prospect_enrich_bundle',
      priceUSDC: '$0.05',
      exampleBody: { emails: ['jane@stripe.com'], domain: 'stripe.com' },
    });
    expect(body.suggestedNext[1]).toMatchObject({
      endpoint: 'POST /api/v1/prospect',
      mcpTool: 'build_prospect_dossier',
      priceUSDC: '$0.05',
      exampleBody: { email: 'jane@stripe.com', domain: 'stripe.com' },
    });
  });

  it('omits domain in recommendedBundle.exampleBody for freemail addresses on GET /api/v1/enrich/email/:email', async () => {
    mockRedisGet.mockResolvedValueOnce(
      JSON.stringify({
        email: 'alex@gmail.com',
        firstName: 'Alex',
        lastName: 'Smith',
        fullName: 'Alex Smith',
        company: '',
        role: '',
        linkedinUrl: '',
        confidence: 40,
        cachedAt: '2026-12-19T00:00:00.000Z',
      })
    );

    const req = { params: { email: 'alex@gmail.com' } } as unknown as Request;
    const res = mockRes();
    await enrichHandler(req, res);

    expect(res.statusCode).toBe(200);
    const body = res.body as {
      recommendedBundle: { endpoint: string; exampleBody: Record<string, unknown> };
    };
    expect(body.recommendedBundle.endpoint).toBe('POST /api/v1/bundle/prospect-enrich');
    expect(body.recommendedBundle.exampleBody).toEqual({ emails: ['alex@gmail.com'] });
  });
});

describe('X-Next-Recommended-Tools HTTP response header middleware', () => {
  it('stamps X-Next-Recommended-Tools on 2xx API responses and omits it on 4xx/5xx or non-API routes', async () => {
    const app = express();
    app.use(express.json());
    app.use(nextRecommendedToolsHeader);
    app.get('/api/v1/company/:domain', (_req, res) => res.json({ domain: 'stripe.com' }));
    app.get('/api/v1/enrich/email/:email', (_req, res) => res.json({ email: 'jane@stripe.com' }));
    app.post('/api/v1/extract', (_req, res) => res.json({ url: 'https://stripe.com/pricing', facts: [] }));
    app.get('/api/v1/news/summary', (_req, res) => res.json({ query: 'Stripe', summaries: [] }));
    app.post('/api/v1/prospect', (_req, res) => res.json({ ok: true }));
    app.post('/api/v1/competitor', (_req, res) => res.json({ ok: true }));
    app.post('/api/v1/bundle/recon', (_req, res) => res.json({ ok: true }));
    app.get('/api/v1/sentiment/:ticker', (req, res) => {
      if (req.params.ticker === 'UNPAID') {
        res.status(402).json({ error: 'Payment required' });
        return;
      }
      res.json({ ticker: req.params.ticker });
    });
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Single-call /api/v1/company/:domain aggressively points #1 to /api/v1/bundle/prospect-enrich with domain context
      const companyRes = await fetch(`${base}/api/v1/company/stripe.com`);
      expect(companyRes.status).toBe(200);
      const companyTools = JSON.parse(companyRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)!) as Array<{
        tool: string;
        endpoint: string;
        priceUSDC: string;
        when: string;
      }>;
      expect(companyTools[0]).toMatchObject({
        tool: 'run_prospect_enrich_bundle',
        endpoint: 'POST /api/v1/bundle/prospect-enrich',
        priceUSDC: '$0.05',
      });
      expect(companyTools[0].when).toContain('stripe.com');

      // Atomic email enrichment guides directly into discounted prospect-enrich & recon bundles with email/domain context
      const enrichRes = await fetch(`${base}/api/v1/enrich/email/jane@stripe.com`);
      expect(enrichRes.status).toBe(200);
      const enrichHeader = enrichRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER);
      expect(enrichHeader).toBeTruthy();
      const enrichTools = JSON.parse(enrichHeader!) as Array<{
        tool: string;
        endpoint: string;
        priceUSDC: string;
        when: string;
      }>;
      expect(enrichTools[0]).toMatchObject({
        tool: 'run_prospect_enrich_bundle',
        endpoint: 'POST /api/v1/bundle/prospect-enrich',
        priceUSDC: '$0.05',
      });
      expect(enrichTools[0].when).toContain('jane@stripe.com');
      expect(enrichTools[0].when).toContain('stripe.com');
      expect(enrichTools.map((t) => t.tool)).toContain('run_account_recon_bundle');

      // POST /api/v1/extract steers #1 to /api/v1/bundle/recon with URL hostname context
      const extractRes = await fetch(`${base}/api/v1/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.linear.app/pricing' }),
      });
      expect(extractRes.status).toBe(200);
      const extractTools = JSON.parse(extractRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)!) as Array<{
        tool: string;
        endpoint: string;
        when: string;
      }>;
      expect(extractTools[0]).toMatchObject({
        tool: 'run_account_recon_bundle',
        endpoint: 'POST /api/v1/bundle/recon',
      });
      expect(extractTools[0].when).toContain('linear.app');
      expect(extractTools.map((t) => t.tool)).toContain('run_prospect_enrich_bundle');

      // GET /api/v1/news/summary & GET /api/v1/sentiment/:ticker also steer toward bundle endpoints
      const newsRes = await fetch(`${base}/api/v1/news/summary?q=Stripe`);
      expect(newsRes.status).toBe(200);
      const newsTools = JSON.parse(newsRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)!) as Array<{
        tool: string;
        when: string;
      }>;
      expect(newsTools.map((t) => t.tool)).toContain('run_account_recon_bundle');
      expect(newsTools.map((t) => t.tool)).toContain('run_prospect_enrich_bundle');
      expect(newsTools.find((t) => t.tool === 'run_account_recon_bundle')?.when).toContain('Stripe');

      const sentimentRes = await fetch(`${base}/api/v1/sentiment/NVDA`);
      expect(sentimentRes.status).toBe(200);
      const sentimentTools = JSON.parse(sentimentRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)!) as Array<{
        tool: string;
        endpoint: string;
        when: string;
      }>;
      expect(sentimentTools[0]).toMatchObject({
        tool: 'get_ticker_brief',
        endpoint: 'GET /api/v1/ticker-brief/NVDA',
      });
      expect(sentimentTools[0].when).toContain('NVDA');
      expect(sentimentTools.map((t) => t.tool)).toContain('run_account_recon_bundle');

      // Prospect guides into discounted recon & prospect-enrich bundles with domain context
      const prospectRes = await fetch(`${base}/api/v1/prospect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: 'vercel.com' }),
      });
      expect(prospectRes.status).toBe(200);
      const prospectTools = JSON.parse(prospectRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)!) as Array<{
        tool: string;
        when: string;
      }>;
      expect(prospectTools[0].tool).toBe('run_account_recon_bundle');
      expect(prospectTools[0].when).toContain('vercel.com');
      expect(prospectTools.map((t) => t.tool)).toContain('run_prospect_enrich_bundle');

      // Recon bundle guides into research/contract sub-agents
      const reconRes = await fetch(`${base}/api/v1/bundle/recon`, { method: 'POST' });
      expect(reconRes.status).toBe(200);
      const reconTools = JSON.parse(reconRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)!) as Array<{ tool: string }>;
      expect(reconTools.map((t) => t.tool)).toContain('synthesize_research');

      // 402 unpaid probe must NOT carry recommendation header
      const unpaidRes = await fetch(`${base}/api/v1/sentiment/UNPAID`);
      expect(unpaidRes.status).toBe(402);
      expect(unpaidRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)).toBeNull();

      // Non-API route must NOT carry recommendation header
      const healthRes = await fetch(`${base}/health`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get(NEXT_RECOMMENDED_TOOLS_HEADER)).toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('sanitizes non-ASCII punctuation so Node HTTP header serialization never fails', () => {
    const header = formatNextRecommendedToolsHeader([
      {
        tool: 'build_competitor_dossier',
        endpoint: 'POST /api/v1/competitor',
        priceUSDC: '$0.10',
        when: 'Analyze the prospect\u2019s incumbent \u2014 fast.',
      },
    ]);
    expect(/^[\x20-\x7E]+$/.test(header)).toBe(true);
    expect(JSON.parse(header)[0].when).toBe("Analyze the prospect's incumbent - fast.");
  });
});
