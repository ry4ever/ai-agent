import { describe, it, expect, beforeEach, vi } from 'vitest';
import http from 'http';
import express from 'express';
import { MCP_TOOLS, getNextRecommendedTools } from '../src/mcp/tools';
import {
  clearMemoryCache,
  getCachedJson,
  setCachedJson,
  getOrComputeCachedJson,
  getCacheStats,
} from '../src/utils/cache';
import {
  recordProviderCall,
  getProviderTelemetrySummary,
  clearProviderTelemetry,
} from '../src/utils/provider-telemetry';
import { requestLogger } from '../src/middleware/logger';
import { normalizeCodeReviewResult } from '../src/services/sub-agents/code-reviewer';
import {
  normalizeSentimentResult,
  normalizeCompanyProfile,
  normalizeEmailEnrichment,
  normalizeNewsResult,
  normalizeExtractResult,
  normalizeTickerBriefResult,
} from '../src/utils/schema-guards';
import { normalizeExtractUrl, ExtractRequestSchema } from '../src/services/data-api/extract';
import { createBillingMiddleware } from '../src/middleware/zeroclick-billing';
import {
  retentionTriggersHeader,
  mintRetentionCreditToken,
  verifyAndConsumeRetentionCredit,
  mintBundleDiscountToken,
  verifyBundleDiscountToken,
  resolveBundleShiftX402Price,
  resetRetentionStateForTests,
  assignRetentionExperimentVariant,
  getRetentionTelemetry,
  RETENTION_OFFER_HEADER,
  RETENTION_CREDIT_TOKEN_HEADER,
  RETENTION_CREDIT_REDEEMED_HEADER,
  RETENTION_CREDIT_STATUS_HEADER,
  RETENTION_EXPERIMENT_HEADER,
  X402_DISCOUNT_HEADER,
  BUNDLE_DISCOUNT_TOKEN_HEADER,
  BUNDLE_DISCOUNT_APPLIED_HEADER,
  BUNDLE_DISCOUNT_STATUS_HEADER,
} from '../src/middleware/retention-triggers';
import { withFacilitatorUrl } from '../src/middleware/x402-paywall';
import { routeConfigs } from '../src/config/x402-bazaar-config';
import { ProspectEnrichBundleRequestSchema } from '../src/services/data-api/bundle';
import axios from 'axios';
import {
  getSentimentData,
  getSentimentProviderStatus,
  scoreHeadlinesLexicon,
} from '../src/services/data-api/sentiment';
import { classifyAgentRetention, buildSingleCallDropoffReport } from '../src/admin/queries';
import { renderAdminHubHtml } from '../src/admin/hub-ui';

describe('MCP nextRecommendedTools metadata & annotations', () => {
  it('publishes structured _meta.nextRecommendedTools and read-only annotations on every tool', () => {
    for (const tool of MCP_TOOLS) {
      const meta = tool._meta as { nextRecommendedTools?: unknown[] } | undefined;
      expect(meta?.nextRecommendedTools, `Missing _meta.nextRecommendedTools on ${tool.name}`).toBeDefined();
      expect(Array.isArray(meta?.nextRecommendedTools)).toBe(true);
      expect(meta!.nextRecommendedTools!.length).toBeGreaterThan(0);

      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
      expect(tool.annotations?.idempotentHint).toBe(true);
      expect(typeof tool.annotations?.title).toBe('string');
      expect((tool.annotations?.title ?? '').length).toBeGreaterThan(0);
    }

    // Verify strict JSON schema constraints on latent data APIs + dormant sub-agents
    for (const toolName of [
      'get_sentiment',
      'get_company_profile',
      'enrich_email',
      'get_news_summary',
      'extract_structured_data',
      'get_ticker_brief',
      'synthesize_research',
      'analyze_contract',
    ]) {
      const tool = MCP_TOOLS.find((t) => t.name === toolName);
      expect(tool, `Missing tool ${toolName}`).toBeDefined();
      expect((tool!.inputSchema as Record<string, unknown>).additionalProperties).toBe(false);
    }

    expect(getNextRecommendedTools('get_sentiment')[0].tool).toBe('get_ticker_brief');
    expect(getNextRecommendedTools('get_ticker_brief').map((t) => t.tool)).toContain('synthesize_research');
    expect(getNextRecommendedTools('review_code').map((t) => t.tool)).toContain('synthesize_research');
  });
});

describe('L1 in-memory cache fallback for low-latency repeat lookups', () => {
  beforeEach(() => clearMemoryCache());

  it('serves cached JSON from L1 memory even when Redis is unconfigured', async () => {
    const key = 'test:l1:nvda';
    expect(await getCachedJson(key)).toBeNull();

    await setCachedJson(key, 60, { ticker: 'NVDA', score: 0.8 });
    const hit = await getCachedJson<{ ticker: string; score: number }>(key);
    expect(hit).toEqual({ ticker: 'NVDA', score: 0.8 });
  });
});

describe('Response latency observability headers', () => {
  it('stamps Server-Timing and X-Response-Time-Ms on HTTP responses', async () => {
    const app = express();
    app.use(requestLogger);
    app.get('/ping', (_req, res) => res.json({ ok: true }));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');

    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/ping`);
      expect(res.status).toBe(200);
      expect(res.headers.get('server-timing')).toMatch(/^app;dur=\d+$/);
      expect(Number(res.headers.get('x-response-time-ms'))).toBeGreaterThanOrEqual(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});

describe('Deterministic JSON schema normalization (code reviewer)', () => {
  it('normalizes missing arrays, invalid severities, and out-of-range/NaN scores', () => {
    const normalized = normalizeCodeReviewResult({
      summary: 'Looks mostly safe.',
      vulnerabilities: [
        { severity: 'SUPER_BAD', type: 'xss', description: 'Unescaped HTML', line: 12.8 },
        null,
      ],
      codeSmells: 'not-an-array',
      suggestions: ['Escape output', 123, ''],
      overallScore: 'not-a-number',
      extraUnexpectedKey: 'should-be-dropped',
    });

    expect(Object.keys(normalized).sort()).toEqual([
      'codeSmells',
      'overallScore',
      'reviewedAt',
      'suggestions',
      'summary',
      'vulnerabilities',
    ]);
    expect(normalized.vulnerabilities).toEqual([
      { severity: 'medium', type: 'xss', description: 'Unescaped HTML', line: 12 },
    ]);
    expect(normalized.codeSmells).toEqual([]);
    expect(normalized.suggestions).toEqual(['Escape output']);
    expect(normalized.overallScore).toBe(5);
  });

  it('normalizes all latent data API payloads deterministically and strips unexpected keys', () => {
    const sentiment = normalizeSentimentResult(
      { ticker: 'nvda', score: 99, label: 'INVALID', volume: -5, sources: '4.6', extra: true },
      'NVDA'
    );
    expect(sentiment).toMatchObject({ ticker: 'NVDA', score: 1, label: 'bullish', volume: 0, sources: 5 });
    expect('extra' in sentiment).toBe(false);

    const company = normalizeCompanyProfile(
      { domain: 'STRIPE.COM', techStack: ['React', 'React', 42, ' Go '], socialLinks: { x: 'https://x.com/stripe', bad: 123 }, extra: 1 },
      'stripe.com'
    );
    expect(company).toMatchObject({
      domain: 'stripe.com',
      name: 'stripe.com',
      industry: 'Unknown',
      techStack: ['React', 'Go'],
      socialLinks: { x: 'https://x.com/stripe' },
    });
    expect('extra' in company).toBe(false);

    const enrich = normalizeEmailEnrichment(
      { email: 'Jane@Stripe.com', firstName: 'Jane', lastName: 'Doe', confidence: 250, extra: 'x' },
      'jane@stripe.com'
    );
    expect(enrich).toMatchObject({
      email: 'jane@stripe.com',
      fullName: 'Jane Doe',
      confidence: 100,
    });
    expect('extra' in enrich).toBe(false);

    const news = normalizeNewsResult(
      { query: 'AI', summaries: [{ title: 'Headline', summary: 'Body', relevance: 5 }, null, {}], totalResults: 0 },
      'AI'
    );
    expect(news.summaries).toHaveLength(1);
    expect(news.summaries[0].relevance).toBe(1);
    expect(news.totalResults).toBe(1);

    const extracted = normalizeExtractResult(
      {
        url: 'https://example.com',
        entities: [{ name: 'Revenue', type: 'number', value: 100 }, 'bad'],
        facts: ['Fact A', 'Fact A', null],
        tables: [[{ col: 123 }], 'not-a-table'],
        wordCount: -10,
      },
      'https://example.com'
    );
    expect(extracted.entities).toEqual([{ name: 'Revenue', type: 'number', value: '100' }]);
    expect(extracted.facts).toEqual(['Fact A']);
    expect(extracted.tables).toEqual([[{ col: '123' }]]);
    expect(extracted.wordCount).toBe(0);

    const brief = normalizeTickerBriefResult(
      { ticker: 'aapl', signal: 'bad', sentiment: { score: -0.8 }, catalysts: ['C1', 99], risks: 'bad' },
      'AAPL'
    );
    expect(brief).toMatchObject({
      ticker: 'AAPL',
      signal: 'bearish',
      sentiment: { score: -0.8, label: 'bearish', volume: 0, sources: 0 },
      catalysts: ['C1'],
      risks: [],
    });
  });
});

describe('Admin Hub weekly churn monitor', () => {
  const now = new Date('2026-12-18T12:00:00.000Z');

  it('classifies active, at_risk, churned, and single_call wallets accurately', () => {
    expect(
      classifyAgentRetention({
        total_requests: 5,
        last_seen: '2026-12-16T12:00:00.000Z',
        now,
      })
    ).toEqual({
      days_since_last_seen: 2,
      is_repeat: true,
      retention_status: 'active',
    });

    expect(
      classifyAgentRetention({
        total_requests: 4,
        last_seen: '2026-12-06T12:00:00.000Z',
        now,
      })
    ).toEqual({
      days_since_last_seen: 12,
      is_repeat: true,
      retention_status: 'at_risk',
    });

    expect(
      classifyAgentRetention({
        total_requests: 10,
        last_seen: '2026-11-20T12:00:00.000Z',
        now,
      })
    ).toEqual({
      days_since_last_seen: 28,
      is_repeat: true,
      retention_status: 'churned',
    });

    expect(
      classifyAgentRetention({
        total_requests: 1,
        last_seen: '2026-12-01T12:00:00.000Z',
        now,
      })
    ).toEqual({
      days_since_last_seen: 17,
      is_repeat: false,
      retention_status: 'single_call',
    });
  });

  it('renders weekly churn monitor and single-call drop-off controls in the Admin Hub UI', () => {
    const html = renderAdminHubHtml();
    expect(html).toContain('Weekly Churn Monitor');
    expect(html).toContain('id="agents-retention-summary"');
    expect(html).toContain('id="agents-filter-status"');
    expect(html).toContain('Single-Call Drop-Off Analysis');
    expect(html).toContain('id="dropoff-summary"');
    expect(html).toContain('id="dropoff-tbody"');
    expect(html).toContain('Trial Credit Redemption &amp; A/B Discount Experiment');
    expect(html).toContain('id="retention-ab-summary"');
    expect(html).toContain('id="retention-ab-tbody"');
  });

  it('analyzes single-call drop-off patterns by entry endpoint and billing rail', () => {
    const report = buildSingleCallDropoffReport(
      [
        {
          agent_address: '0xsingle1',
          total_requests: 1,
          first_endpoint: '/api/v1/sentiment',
          primary_rail: 'x402',
          total_usdc: 0.002,
          first_seen: '2026-12-10T00:00:00.000Z',
          last_seen: '2026-12-10T00:00:00.000Z',
        },
        {
          agent_address: '0xrepeat1',
          total_requests: 5,
          first_endpoint: '/api/v1/sentiment',
          primary_rail: 'x402',
          total_usdc: 0.08,
          first_seen: '2026-12-08T00:00:00.000Z',
          last_seen: '2026-12-17T00:00:00.000Z',
        },
        {
          agent_address: '0xsingle2',
          total_requests: 1,
          first_endpoint: '/api/v1/extract',
          primary_rail: 'zeroclick',
          total_usdc: 0.004,
          first_seen: '2026-12-12T00:00:00.000Z',
          last_seen: '2026-12-12T00:00:00.000Z',
        },
        {
          agent_address: '0xrepeat2',
          total_requests: 3,
          first_endpoint: '/api/v1/company',
          primary_rail: 'x402',
          total_usdc: 0.14,
          first_seen: '2026-12-09T00:00:00.000Z',
          last_seen: '2026-12-16T00:00:00.000Z',
        },
      ],
      now
    );

    expect(report.total_agents).toBe(4);
    expect(report.single_call_agents).toBe(2);
    expect(report.repeat_agents).toBe(2);
    expect(report.single_call_rate_pct).toBe(50);
    expect(report.repeat_rate_pct).toBe(50);
    expect(report.by_rail).toEqual({
      x402: { single_call: 1, repeat: 2 },
      zeroclick: { single_call: 1, repeat: 0 },
    });

    const extractRow = report.by_entry_endpoint.find((e) => e.endpoint === '/api/v1/extract');
    const sentimentRow = report.by_entry_endpoint.find((e) => e.endpoint === '/api/v1/sentiment');
    const companyRow = report.by_entry_endpoint.find((e) => e.endpoint === '/api/v1/company');
    expect(extractRow).toMatchObject({
      single_call_agents: 1,
      dropoff_rate_pct: 100,
      trial_credit_enabled: true,
    });
    expect(sentimentRow).toMatchObject({
      total_first_time_agents: 2,
      single_call_agents: 1,
      converted_agents: 1,
      dropoff_rate_pct: 50,
      repeat_conversion_pct: 50,
      trial_credit_enabled: true,
    });
    expect(companyRow).toMatchObject({
      single_call_agents: 0,
      converted_agents: 1,
      repeat_conversion_pct: 100,
      trial_credit_enabled: true,
    });
    expect(report.recent_single_call_agents).toHaveLength(2);
    expect(report.recent_single_call_agents[0].agent_address).toBe('0xsingle2');
  });
});

describe('Automated retention triggers & returning-agent trial credits', () => {
  beforeEach(() => {
    resetRetentionStateForTests();
    clearMemoryCache();
  });

  function fakeX402PaymentHeader(from: string): string {
    return Buffer.from(
      JSON.stringify({ payload: { authorization: { from } } }),
      'utf8'
    ).toString('base64');
  }

  it('mints a single-use trial credit on call #1, redeems once on return, rejects replay & ineligible routes', async () => {
    const paywallSpy = vi.fn((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.headers['x-payment']) {
        next();
        return;
      }
      res.status(402).json({ error: 'Payment required' });
    });

    const app = express();
    app.use(express.json());
    app.use(retentionTriggersHeader);

    app.get(
      '/api/v1/sentiment/:ticker',
      createBillingMiddleware('GET /api/v1/sentiment/:ticker', paywallSpy),
      (req, res) => res.json({ ticker: req.params.ticker, score: 0.7 })
    );
    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', paywallSpy),
      (req, res) => res.json({ domain: req.params.domain, name: 'Stripe' })
    );
    app.post(
      '/api/v1/extract',
      createBillingMiddleware('POST /api/v1/extract', paywallSpy, ExtractRequestSchema),
      (req, res) => res.json({ url: req.body.url, facts: ['ok'] })
    );
    app.post(
      '/api/v1/research',
      createBillingMiddleware('POST /api/v1/research', paywallSpy),
      (_req, res) => res.json({ summary: 'deep research' })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const base = `http://127.0.0.1:${addr.port}`;
    const wallet = '0xabc1234567890abcdef1234567890abcdef12345';

    try {
      // 1. Unpaid request receives 402 and NO credit token
      const unpaid = await fetch(`${base}/api/v1/sentiment/NVDA`);
      expect(unpaid.status).toBe(402);
      expect(unpaid.headers.get(RETENTION_CREDIT_TOKEN_HEADER)).toBeNull();

      // 2. First paid call receives signed trial credit token + X-Retention-Offer + X-X402-Discount
      const firstPaid = await fetch(`${base}/api/v1/sentiment/NVDA`, {
        headers: { 'x-payment': fakeX402PaymentHeader(wallet) },
      });
      expect(firstPaid.status).toBe(200);
      const token = firstPaid.headers.get(RETENTION_CREDIT_TOKEN_HEADER);
      expect(token).toBeTruthy();
      expect(firstPaid.headers.get(X402_DISCOUNT_HEADER)).toContain('trial-credit=1');
      const offer1 = JSON.parse(firstPaid.headers.get(RETENTION_OFFER_HEADER)!) as {
        trigger: string;
        sessionCalls: number;
        creditToken: string;
        recommendedBundle: string;
        nextStepPrompt: string;
      };
      expect(offer1.trigger).toBe('first_call_return_credit');
      expect(offer1.sessionCalls).toBe(1);
      expect(offer1.creditToken).toBe(token);
      expect(offer1.recommendedBundle).toBe('GET /api/v1/ticker-brief/NVDA');
      expect(offer1.nextStepPrompt).toContain('GET /api/v1/ticker-brief/NVDA');

      // 3. Ineligible expensive route (/api/v1/research) rejects trial credit and returns 402
      const researchAttempt = await fetch(`${base}/api/v1/research`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-retention-credit': token!,
        },
        body: JSON.stringify({ question: 'test' }),
      });
      expect(researchAttempt.status).toBe(402);
      expect(researchAttempt.headers.get(RETENTION_CREDIT_STATUS_HEADER)).toBe('route_not_eligible');

      // 4. Malformed POST /api/v1/extract returns 400 WITHOUT burning the credit token
      const badExtract = await fetch(`${base}/api/v1/extract`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-retention-credit': token!,
        },
        body: JSON.stringify({}),
      });
      expect(badExtract.status).toBe(400);

      // 5. Valid returning call on /api/v1/company/stripe.com redeems the credit once,
      //    bypasses x402 paywall, and upgrades session to repeat tier (no new free credit minted!)
      const redeemed = await fetch(`${base}/api/v1/company/stripe.com`, {
        headers: { 'x-retention-credit': token! },
      });
      expect(redeemed.status).toBe(200);
      expect(redeemed.headers.get(RETENTION_CREDIT_REDEEMED_HEADER)).toBe('true');
      expect(redeemed.headers.get(RETENTION_CREDIT_TOKEN_HEADER)).toBeNull();
      const offer2 = JSON.parse(redeemed.headers.get(RETENTION_OFFER_HEADER)!) as {
        trigger: string;
        sessionCalls: number;
      };
      expect(offer2.trigger).toBe('repeat_agent_bundle_discount');
      expect(offer2.sessionCalls).toBe(2);

      // 6. Replaying the same credit token is rejected and hits 402
      const replay = await fetch(`${base}/api/v1/company/stripe.com`, {
        headers: { 'x-retention-credit': token! },
      });
      expect(replay.status).toBe(402);
      expect(replay.headers.get(RETENTION_CREDIT_STATUS_HEADER)).toBe('already_used');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('rejects expired, tampered, and agent-mismatched trial credit tokens', async () => {
    const pastMs = Date.now() - 8 * 86_400 * 1000;
    const expired = mintRetentionCreditToken('0xagent1', pastMs);
    expect(await verifyAndConsumeRetentionCredit(expired.token, '0xagent1')).toEqual({
      valid: false,
      reason: 'expired',
    });

    const fresh = mintRetentionCreditToken('0xagent1');
    expect(await verifyAndConsumeRetentionCredit(`${fresh.token}tampered`, '0xagent1')).toEqual({
      valid: false,
      reason: 'invalid_signature',
    });
    expect(await verifyAndConsumeRetentionCredit(fresh.token, '0xotheragent')).toEqual({
      valid: false,
      reason: 'agent_mismatch',
    });
  });

  it('runs deterministic A/B single-call exit discount variants and tracks live redemption telemetry', async () => {
    const paywallSpy = vi.fn((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.headers['x-payment']) {
        next();
        return;
      }
      res.status(402).json({ error: 'Payment required' });
    });

    const app = express();
    app.use(express.json());
    app.use(retentionTriggersHeader);

    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', paywallSpy),
      (req, res) => res.json({ domain: req.params.domain })
    );
    app.get(
      '/api/v1/ticker-brief/:ticker',
      createBillingMiddleware('GET /api/v1/ticker-brief/:ticker', paywallSpy),
      (req, res) => res.json({ ticker: req.params.ticker })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const base = `http://127.0.0.1:${addr.port}`;

    // Find deterministic wallets in Variant A and Variant B
    let walletA = '';
    let walletB = '';
    for (let i = 0; i < 100 && (!walletA || !walletB); i++) {
      const candidate = `0xwallet_${i.toString().padStart(4, '0')}`;
      const assigned = assignRetentionExperimentVariant(candidate);
      if (assigned.id === 'A' && !walletA) walletA = candidate;
      if (assigned.id === 'B' && !walletB) walletB = candidate;
    }
    expect(walletA).toBeTruthy();
    expect(walletB).toBeTruthy();

    try {
      // Variant A caller hits /api/v1/company/stripe.com -> gets $0.008 credit & prospect-enrich bundle recommendation
      const resA = await fetch(`${base}/api/v1/company/stripe.com`, {
        headers: { 'x-payment': fakeX402PaymentHeader(walletA) },
      });
      expect(resA.status).toBe(200);
      expect(resA.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('variant=A');
      const offerA = JSON.parse(resA.headers.get(RETENTION_OFFER_HEADER)!) as {
        variant: string;
        maxCreditUSDC: string;
        recommendedBundle: string;
        creditToken: string;
      };
      expect(offerA).toMatchObject({
        variant: 'A',
        maxCreditUSDC: '$0.008',
        recommendedBundle: 'POST /api/v1/bundle/prospect-enrich',
      });

      // Variant A ($0.008 cap) cannot redeem $0.02 ticker-brief
      const rejectA = await fetch(`${base}/api/v1/ticker-brief/NVDA`, {
        headers: { 'x-retention-credit': offerA.creditToken },
      });
      expect(rejectA.status).toBe(402);
      expect(rejectA.headers.get(RETENTION_CREDIT_STATUS_HEADER)).toBe('route_not_eligible');

      // Variant B caller hits /api/v1/company/linear.app -> gets $0.02 credit (3d TTL)
      const resB = await fetch(`${base}/api/v1/company/linear.app`, {
        headers: { 'x-payment': fakeX402PaymentHeader(walletB) },
      });
      expect(resB.status).toBe(200);
      expect(resB.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('variant=B');
      const offerB = JSON.parse(resB.headers.get(RETENTION_OFFER_HEADER)!) as {
        variant: string;
        maxCreditUSDC: string;
        recommendedBundle: string;
        creditToken: string;
      };
      expect(offerB).toMatchObject({
        variant: 'B',
        maxCreditUSDC: '$0.02',
        recommendedBundle: 'POST /api/v1/bundle/prospect-enrich',
      });

      // Variant B ($0.02 cap) CAN redeem $0.02 /api/v1/ticker-brief/NVDA
      const redeemB = await fetch(`${base}/api/v1/ticker-brief/NVDA`, {
        headers: { 'x-retention-credit': offerB.creditToken },
      });
      expect(redeemB.status).toBe(200);
      expect(redeemB.headers.get(RETENTION_CREDIT_REDEEMED_HEADER)).toBe('true');

      // Verify live retention & A/B telemetry
      const stats = getRetentionTelemetry();
      expect(stats.creditsMinted).toBe(2);
      expect(stats.creditsRedeemed).toBe(1);
      expect(stats.creditsRejected).toBe(1);
      expect(stats.redemptionRatePct).toBe(50);
      expect(stats.byEntryEndpoint['/api/v1/company']).toEqual({
        minted: 2,
        redeemed: 1,
        redemptionRatePct: 50,
      });
      expect(stats.byRedeemedEndpoint['/api/v1/ticker-brief']).toBe(1);
      expect(stats.leadingVariant).toBe('B');
      expect(stats.abVariants.find((v) => v.variant === 'B')?.redemptionRatePct).toBe(100);
      expect(stats.abVariants.find((v) => v.variant === 'A')?.redemptionRatePct).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('triggers Variant A ($0.008/7d) and Variant B ($0.02/3d) credits and X-Retention-Offer headers on /api/v1/enrich/email', async () => {
    const paywallSpy = vi.fn((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.headers['x-payment'] || req.headers['payment-signature']) {
        next();
        return;
      }
      res.status(402).json({ error: 'Payment required' });
    });

    const app = express();
    app.use(express.json());
    app.use(retentionTriggersHeader);

    app.get(
      '/api/v1/enrich/email/:email',
      createBillingMiddleware('GET /api/v1/enrich/email/:email', paywallSpy),
      (req, res) => res.json({ email: req.params.email, company: 'Stripe' })
    );
    app.get(
      '/api/v1/ticker-brief/:ticker',
      createBillingMiddleware('GET /api/v1/ticker-brief/:ticker', paywallSpy),
      (req, res) => res.json({ ticker: req.params.ticker })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const base = `http://127.0.0.1:${addr.port}`;

    let walletA = '';
    let walletB = '';
    for (let i = 0; i < 100 && (!walletA || !walletB); i++) {
      const candidate = `0xemail_agent_${i.toString().padStart(4, '0')}`;
      const assigned = assignRetentionExperimentVariant(candidate);
      if (assigned.id === 'A' && !walletA) walletA = candidate;
      if (assigned.id === 'B' && !walletB) walletB = candidate;
    }
    expect(walletA).toBeTruthy();
    expect(walletB).toBeTruthy();

    try {
      // Unpaid probe on /api/v1/enrich/email receives 402 with NO retention headers
      const unpaid = await fetch(`${base}/api/v1/enrich/email/jane@stripe.com`);
      expect(unpaid.status).toBe(402);
      expect(unpaid.headers.get(RETENTION_OFFER_HEADER)).toBeNull();
      expect(unpaid.headers.get(RETENTION_CREDIT_TOKEN_HEADER)).toBeNull();

      // Variant A single-call exit on /api/v1/enrich/email/jane@stripe.com -> $0.008 / 7d credit + prospect-enrich prompt
      const resA = await fetch(`${base}/api/v1/enrich/email/jane@stripe.com`, {
        headers: { 'x-payment': fakeX402PaymentHeader(walletA) },
      });
      expect(resA.status).toBe(200);
      expect(resA.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('variant=A');
      expect(resA.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('max-credit-usdc=0.008');
      expect(resA.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('ttl-days=7');
      const offerA = JSON.parse(resA.headers.get(RETENTION_OFFER_HEADER)!) as {
        trigger: string;
        variant: string;
        ttlDays: number;
        maxCreditUSDC: string;
        recommendedBundle: string;
        recommendedBundlePriceUSDC: string;
        secondaryBundle: string;
        nextStepPrompt: string;
        recommendedBundleExampleBody: { emails: string[]; domain: string };
        creditToken: string;
      };
      expect(offerA).toMatchObject({
        trigger: 'first_call_return_credit',
        variant: 'A',
        ttlDays: 7,
        maxCreditUSDC: '$0.008',
        recommendedBundle: 'POST /api/v1/bundle/prospect-enrich',
        recommendedBundlePriceUSDC: '$0.05',
        secondaryBundle: 'POST /api/v1/bundle/recon',
        recommendedBundleExampleBody: { emails: ['jane@stripe.com'], domain: 'stripe.com' },
      });
      expect(offerA.nextStepPrompt).toContain('POST /api/v1/bundle/prospect-enrich');
      expect(offerA.nextStepPrompt).toContain('jane@stripe.com');

      // Variant A credit ($0.008) CAN be redeemed on another /api/v1/enrich/email call ($0.008)
      const redeemA = await fetch(`${base}/api/v1/enrich/email/cto@stripe.com`, {
        headers: { 'x-retention-credit': offerA.creditToken },
      });
      expect(redeemA.status).toBe(200);
      expect(redeemA.headers.get(RETENTION_CREDIT_REDEEMED_HEADER)).toBe('true');
      const repeatOfferA = JSON.parse(redeemA.headers.get(RETENTION_OFFER_HEADER)!) as {
        trigger: string;
        sessionCalls: number;
        recommendedBundle: string;
        nextStepPrompt: string;
      };
      expect(repeatOfferA).toMatchObject({
        trigger: 'repeat_agent_bundle_discount',
        sessionCalls: 2,
        recommendedBundle: 'POST /api/v1/bundle/prospect-enrich',
      });
      expect(repeatOfferA.nextStepPrompt).toContain('cto@stripe.com');

      // Variant B single-call exit on /api/v1/enrich/email/founder@linear.app -> $0.02 / 3d credit
      const resB = await fetch(`${base}/api/v1/enrich/email/founder@linear.app`, {
        headers: { 'payment-signature': fakeX402PaymentHeader(walletB) },
      });
      expect(resB.status).toBe(200);
      expect(resB.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('variant=B');
      expect(resB.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('max-credit-usdc=0.02');
      expect(resB.headers.get(RETENTION_EXPERIMENT_HEADER)).toContain('ttl-days=3');
      const offerB = JSON.parse(resB.headers.get(RETENTION_OFFER_HEADER)!) as {
        variant: string;
        ttlDays: number;
        maxCreditUSDC: string;
        recommendedBundle: string;
        recommendedBundleExampleBody: { emails: string[]; domain: string };
        creditToken: string;
      };
      expect(offerB).toMatchObject({
        variant: 'B',
        ttlDays: 3,
        maxCreditUSDC: '$0.02',
        recommendedBundle: 'POST /api/v1/bundle/prospect-enrich',
        recommendedBundleExampleBody: { emails: ['founder@linear.app'], domain: 'linear.app' },
      });

      // Variant B credit ($0.02) redeems on /api/v1/ticker-brief/NVDA ($0.02)
      const redeemB = await fetch(`${base}/api/v1/ticker-brief/NVDA`, {
        headers: { 'x-retention-credit': offerB.creditToken },
      });
      expect(redeemB.status).toBe(200);
      expect(redeemB.headers.get(RETENTION_CREDIT_REDEEMED_HEADER)).toBe('true');

      // Paid call with opaque header (no extractable agent ID) still injects bundle-only X-Retention-Offer without minting a credit
      const opaqueRes = await fetch(`${base}/api/v1/enrich/email/ops@vercel.com`, {
        headers: { 'x-payment': 'opaque-non-json-token' },
      });
      expect(opaqueRes.status).toBe(200);
      expect(opaqueRes.headers.get(RETENTION_CREDIT_TOKEN_HEADER)).toBeNull();
      const opaqueOffer = JSON.parse(opaqueRes.headers.get(RETENTION_OFFER_HEADER)!) as {
        trigger: string;
        recommendedBundle: string;
        recommendedBundleExampleBody: { emails: string[]; domain: string };
      };
      expect(opaqueOffer).toMatchObject({
        trigger: 'bundle_upgrade_offer',
        recommendedBundle: 'POST /api/v1/bundle/prospect-enrich',
        recommendedBundleExampleBody: { emails: ['ops@vercel.com'], domain: 'vercel.com' },
      });

      // Verify telemetry records both /api/v1/enrich/email mints and redemptions
      const stats = getRetentionTelemetry();
      expect(stats.byEntryEndpoint['/api/v1/enrich/email']).toEqual({
        minted: 2,
        redeemed: 2,
        redemptionRatePct: 100,
      });
      expect(stats.byRedeemedEndpoint['/api/v1/enrich/email']).toBe(1);
      expect(stats.byRedeemedEndpoint['/api/v1/ticker-brief']).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('mints automated 25% bundle-shift discount tokens on call #1, quotes dynamic x402 prices, redeems once on 2xx, and blocks replay', async () => {
    const paywallSpy = vi.fn((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.headers['x-payment'] || req.headers['payment-signature']) {
        next();
        return;
      }
      res.status(402).json({ error: 'Payment required' });
    });

    const app = express();
    app.use(express.json());
    app.use(retentionTriggersHeader);

    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', paywallSpy),
      (req, res) => res.json({ domain: req.params.domain })
    );
    app.post(
      '/api/v1/bundle/prospect-enrich',
      createBillingMiddleware(
        'POST /api/v1/bundle/prospect-enrich',
        paywallSpy,
        ProspectEnrichBundleRequestSchema
      ),
      (req, res) => res.json({ emails: req.body.emails, ok: true })
    );
    app.post(
      '/api/v1/bundle/recon',
      createBillingMiddleware('POST /api/v1/bundle/recon', paywallSpy),
      (_req, res) => res.json({ ok: true })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const base = `http://127.0.0.1:${addr.port}`;
    const wallet = '0xbundle1234567890abcdef1234567890abcdef12';

    try {
      // 1. First-time caller hits /api/v1/company/stripe.com -> receives X-Bundle-Discount-Token (25% off)
      const firstCall = await fetch(`${base}/api/v1/company/stripe.com`, {
        headers: { 'x-payment': fakeX402PaymentHeader(wallet) },
      });
      expect(firstCall.status).toBe(200);
      const bundleToken = firstCall.headers.get(BUNDLE_DISCOUNT_TOKEN_HEADER);
      expect(bundleToken).toBeTruthy();
      expect(firstCall.headers.get(X402_DISCOUNT_HEADER)).toContain('bundle-shift-discount-pct=25');
      const offer = JSON.parse(firstCall.headers.get(RETENTION_OFFER_HEADER)!) as {
        bundleDiscountToken: string;
        bundleDiscountHeader: string;
        bundleShiftDiscountPct: number;
        bundleDiscountPrices: Record<string, string>;
      };
      expect(offer).toMatchObject({
        bundleDiscountToken: bundleToken,
        bundleDiscountHeader: 'X-Bundle-Discount',
        bundleShiftDiscountPct: 25,
        bundleDiscountPrices: {
          'POST /api/v1/bundle/prospect-enrich': '$0.0375',
          'POST /api/v1/bundle/recon': '$0.09',
        },
      });

      // 2. Bundle discount token cannot be abused as a free X-Retention-Credit token
      expect(await verifyAndConsumeRetentionCredit(bundleToken!, wallet)).toEqual({
        valid: false,
        reason: 'invalid_claims',
      });

      // 3. Dynamic x402 route pricing lowers bundle prices by 25% when token is valid, keeps list price otherwise
      const dynamicConfigs = withFacilitatorUrl(routeConfigs);
      const prospectAccept = Array.isArray(dynamicConfigs['POST /api/v1/bundle/prospect-enrich'].accepts)
        ? dynamicConfigs['POST /api/v1/bundle/prospect-enrich'].accepts[0]
        : dynamicConfigs['POST /api/v1/bundle/prospect-enrich'].accepts;
      const reconAccept = Array.isArray(dynamicConfigs['POST /api/v1/bundle/recon'].accepts)
        ? dynamicConfigs['POST /api/v1/bundle/recon'].accepts[0]
        : dynamicConfigs['POST /api/v1/bundle/recon'].accepts;
      expect(typeof prospectAccept.price).toBe('function');
      expect(typeof reconAccept.price).toBe('function');

      const priceFnProspect = prospectAccept.price as (ctx: { adapter: { getHeader: (k: string) => string | undefined } }) => Promise<string>;
      const priceFnRecon = reconAccept.price as (ctx: { adapter: { getHeader: (k: string) => string | undefined } }) => Promise<string>;

      // Without token -> list prices ($0.05 / $0.12)
      expect(await priceFnProspect({ adapter: { getHeader: () => undefined } })).toBe('$0.05');
      expect(await priceFnRecon({ adapter: { getHeader: () => undefined } })).toBe('$0.12');

      // With valid token -> 25% off ($0.0375 / $0.09)
      const validHeaderMap = (k: string) =>
        k === 'x-bundle-discount' ? bundleToken! : k === 'x-agent-address' ? wallet : undefined;
      expect(await priceFnProspect({ adapter: { getHeader: validHeaderMap } })).toBe('$0.0375');
      expect(await priceFnRecon({ adapter: { getHeader: validHeaderMap } })).toBe('$0.09');

      // Wrong agent address -> falls back to full list price
      const wrongAgentMap = (k: string) =>
        k === 'x-bundle-discount' ? bundleToken! : k === 'x-agent-address' ? '0xotheragent' : undefined;
      expect(await priceFnProspect({ adapter: { getHeader: wrongAgentMap } })).toBe('$0.05');

      // 4. Unpaid 402 probe with X-Bundle-Discount returns eligible status WITHOUT burning the nonce
      const probe = await fetch(`${base}/api/v1/bundle/prospect-enrich`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bundle-discount': bundleToken!,
          'x-agent-address': wallet,
        },
        body: JSON.stringify({ emails: ['jane@stripe.com'] }),
      });
      expect(probe.status).toBe(402);
      expect(probe.headers.get(BUNDLE_DISCOUNT_STATUS_HEADER)).toBe('eligible');
      expect(probe.headers.get(X402_DISCOUNT_HEADER)).toContain('bundle-shift-eligible=1');
      expect(probe.headers.get(X402_DISCOUNT_HEADER)).toContain('discounted-usdc=0.0375');

      // 5. Malformed paid body returns 400 WITHOUT consuming the discount token
      const badPaid = await fetch(`${base}/api/v1/bundle/prospect-enrich`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-payment': fakeX402PaymentHeader(wallet),
          'x-bundle-discount': bundleToken!,
        },
        body: JSON.stringify({ emails: [] }),
      });
      expect(badPaid.status).toBe(400);
      expect(badPaid.headers.get(BUNDLE_DISCOUNT_APPLIED_HEADER)).toBeNull();

      // 6. Valid paid retry on POST /api/v1/bundle/prospect-enrich redeems token once on 2xx
      const paidBundle = await fetch(`${base}/api/v1/bundle/prospect-enrich`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-payment': fakeX402PaymentHeader(wallet),
          'x-bundle-discount': bundleToken!,
        },
        body: JSON.stringify({ emails: ['jane@stripe.com'], domain: 'stripe.com' }),
      });
      expect(paidBundle.status).toBe(200);
      expect(paidBundle.headers.get(BUNDLE_DISCOUNT_APPLIED_HEADER)).toBe('true');
      expect(paidBundle.headers.get(BUNDLE_DISCOUNT_STATUS_HEADER)).toBe('redeemed');
      expect(paidBundle.headers.get(X402_DISCOUNT_HEADER)).toContain('bundle-discount-redeemed=1');
      expect(paidBundle.headers.get(X402_DISCOUNT_HEADER)).toContain('paid-usdc=0.0375');

      // 7. Replaying consumed token fails verification, returns already_used, and reverts price to $0.05
      expect(
        await resolveBundleShiftX402Price('POST /api/v1/bundle/prospect-enrich', '$0.05', {
          adapter: { getHeader: validHeaderMap },
        })
      ).toBe('$0.05');

      const replay = await fetch(`${base}/api/v1/bundle/prospect-enrich`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bundle-discount': bundleToken!,
          'x-agent-address': wallet,
        },
        body: JSON.stringify({ emails: ['jane@stripe.com'] }),
      });
      expect(replay.status).toBe(402);
      expect(replay.headers.get(BUNDLE_DISCOUNT_STATUS_HEADER)).toBe('already_used');

      // 8. Presenting bundle token on a non-bundle route is marked route_not_eligible
      const wrongRoute = await fetch(`${base}/api/v1/company/vercel.com`, {
        headers: { 'x-bundle-discount': bundleToken! },
      });
      expect(wrongRoute.status).toBe(402);
      expect(wrongRoute.headers.get(BUNDLE_DISCOUNT_STATUS_HEADER)).toBe('route_not_eligible');

      // 9. Expired token is rejected cleanly
      const expiredBundle = mintBundleDiscountToken(wallet, {
        nowMs: Date.now() - 8 * 86_400 * 1000,
      });
      expect(
        await verifyBundleDiscountToken(expiredBundle.token, {
          expectedAgentId: wallet,
          routeKey: 'POST /api/v1/bundle/recon',
        })
      ).toMatchObject({ valid: false, reason: 'expired' });

      // 10. Live telemetry tracks bundle-shift mints, redemptions, savings granted, and rejections
      const stats = getRetentionTelemetry();
      expect(stats.bundleDiscounts).toMatchObject({
        experimentId: 'first_call_bundle_shift_v1',
        discountPct: 25,
        minted: 1,
        redeemed: 1,
        rejected: 2,
        redemptionRatePct: 100,
        totalDiscountGrantedUsd: 0.0125,
        byEntryEndpoint: {
          '/api/v1/company': { minted: 1, redeemed: 1, redemptionRatePct: 100 },
        },
        byBundleEndpoint: {
          '/api/v1/bundle/prospect-enrich': 1,
        },
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});

describe('Sub-50ms cache optimizations & observability', () => {
  beforeEach(() => clearMemoryCache());

  it('stamps X-Cache (HIT-L1/MISS) and Server-Timing with sub-50ms repeat latency', async () => {
    const app = express();
    app.use(requestLogger);
    app.get('/api/v1/sentiment/:ticker', async (req, res) => {
      const key = `sentiment:${req.params.ticker.toUpperCase()}`;
      const data = await getOrComputeCachedJson(key, 300, async () => ({
        ticker: req.params.ticker.toUpperCase(),
        score: 0.85,
      }));
      res.json(data);
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const first = await fetch(`${base}/api/v1/sentiment/NVDA`);
      expect(first.status).toBe(200);
      expect(first.headers.get('x-cache')).toBe('MISS');

      const t0 = performance.now();
      const second = await fetch(`${base}/api/v1/sentiment/NVDA`);
      const elapsedMs = performance.now() - t0;
      expect(second.status).toBe(200);
      expect(second.headers.get('x-cache')).toBe('HIT-L1');
      expect(second.headers.get('server-timing')).toContain('cache;desc="HIT-L1"');
      expect(elapsedMs).toBeLessThan(50);

      const stats = getCacheStats();
      expect(stats.l1Hits).toBeGreaterThanOrEqual(1);
      expect(stats.misses).toBeGreaterThanOrEqual(1);
      expect(stats.hitRatePct).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('coalesces concurrent cache misses via singleflight getOrComputeCachedJson', async () => {
    const compute = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return { value: 42 };
    });

    const results = await Promise.all([
      getOrComputeCachedJson('company:stripe.com', 300, compute),
      getOrComputeCachedJson('company:stripe.com', 300, compute),
      getOrComputeCachedJson('company:stripe.com', 300, compute),
    ]);

    expect(compute).toHaveBeenCalledTimes(1);
    expect(results).toEqual([{ value: 42 }, { value: 42 }, { value: 42 }]);
  });

  it('canonicalizes equivalent URLs in normalizeExtractUrl so repeat queries hit cache', () => {
    expect(normalizeExtractUrl('https://Example.COM')).toBe('https://example.com/');
    expect(normalizeExtractUrl('https://example.com/#section')).toBe('https://example.com/');
    expect(normalizeExtractUrl('  https://example.com/pricing  ')).toBe('https://example.com/pricing');
  });
});

describe('Upstream provider telemetry & X-Data-Provider header', () => {
  beforeEach(() => {
    clearMemoryCache();
    clearProviderTelemetry();
  });

  it('tracks per-provider call volume, error rates, avg and p95 latency', () => {
    recordProviderCall({ provider: 'alpha_vantage', endpoint: '/api/v1/sentiment', ok: false, latencyMs: 120, error: 'rate_limited' });
    recordProviderCall({ provider: 'finviz', endpoint: '/api/v1/sentiment', ok: true, latencyMs: 85 });
    recordProviderCall({ provider: 'finviz', endpoint: '/api/v1/sentiment', ok: true, latencyMs: 115 });
    recordProviderCall({ provider: 'finviz', endpoint: '/api/v1/sentiment', ok: true, latencyMs: 250 });

    const summary = getProviderTelemetrySummary();
    const finviz = summary.find((s) => s.provider === 'finviz');
    const av = summary.find((s) => s.provider === 'alpha_vantage');

    expect(finviz).toMatchObject({
      endpoint: '/api/v1/sentiment',
      calls: 3,
      successes: 3,
      errors: 0,
      errorRatePct: 0,
      avgLatencyMs: 150,
      p95LatencyMs: 250,
      lastStatus: 'ok',
      lastError: null,
    });
    expect(av).toMatchObject({
      endpoint: '/api/v1/sentiment',
      calls: 1,
      errors: 1,
      errorRatePct: 100,
      lastStatus: 'error',
      lastError: 'rate_limited',
    });
  });

  it('stamps X-Data-Provider with the live provider on cache miss and "cache" on L1 cache hit', async () => {
    const app = express();
    app.use(requestLogger);
    app.get('/api/v1/news/summary', async (_req, res) => {
      const data = await getOrComputeCachedJson('news:ai', 60, async () => {
        recordProviderCall({ provider: 'google_rss', endpoint: '/api/v1/news/summary', ok: true, latencyMs: 42 });
        return { query: 'ai', summaries: [] };
      });
      res.json(data);
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const first = await fetch(`${base}/api/v1/news/summary`);
      expect(first.status).toBe(200);
      expect(first.headers.get('x-data-provider')).toBe('google_rss');
      expect(first.headers.get('x-cache')).toBe('MISS');

      const second = await fetch(`${base}/api/v1/news/summary`);
      expect(second.status).toBe(200);
      expect(second.headers.get('x-data-provider')).toBe('cache');
      expect(second.headers.get('x-cache')).toBe('HIT-L1');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('verifies Alpha Vantage commercial-safe fallback chain (Finviz -> Yahoo RSS -> Google News RSS -> lexicon scorer)', async () => {
    const status = getSentimentProviderStatus();
    expect(status.commercialSafeFallbacksActive).toBe(true);
    expect(status.commercialSafeFallbacks).toEqual([
      'finviz',
      'yahoo_rss',
      'google_rss',
      'lexicon_scorer',
    ]);

    expect(
      scoreHeadlinesLexicon([
        'NVDA beats earnings expectations as AI chip demand surges to record high',
        'Analysts upgrade NVDA citing strong growth and bullish momentum',
      ])
    ).toBeGreaterThan(0.5);
    expect(
      scoreHeadlinesLexicon([
        'Company misses revenue forecast, faces lawsuit and layoffs amid weak demand',
      ])
    ).toBeLessThan(-0.5);

    const prevAvKey = process.env.ALPHA_VANTAGE_API_KEY;
    const prevGeminiKey = process.env.GEMINI_API_KEY;
    process.env.ALPHA_VANTAGE_API_KEY = 'test-av-key';
    delete process.env.GEMINI_API_KEY;

    const axiosSpy = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.includes('alphavantage.co')) {
        // Simulate Alpha Vantage rate-limit / empty feed response
        return { data: { Note: 'API call frequency exceeded' } } as never;
      }
      if (url.includes('finviz.com')) {
        // Simulate Finviz 404 (e.g. crypto ticker BTC)
        throw new Error('404 Not Found');
      }
      if (url.includes('feeds.finance.yahoo.com')) {
        // Simulate empty Yahoo RSS feed
        return { data: '<rss><channel></channel></rss>' } as never;
      }
      if (url.includes('news.google.com/rss')) {
        return {
          data: `<?xml version="1.0" encoding="UTF-8"?>
            <rss><channel>
              <item><title>Bitcoin surges to record high on strong institutional gains - Reuters</title><link>https://example.com/1</link><source>Reuters</source></item>
              <item><title>BTC rally continues with bullish breakout and expansion - Bloomberg</title><link>https://example.com/2</link><source>Bloomberg</source></item>
            </channel></rss>`,
        } as never;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    try {
      const result = await getSentimentData({} as express.Request, 'BTC');
      expect(result.ticker).toBe('BTC');
      expect(result.label).toBe('bullish');
      expect(result.score).toBeGreaterThan(0.5);
      expect(result.volume).toBe(2);
      expect(result.sources).toBe(2);

      const providerSummary = getProviderTelemetrySummary();
      expect(providerSummary.find((p) => p.provider === 'alpha_vantage')?.errors).toBe(1);
      expect(providerSummary.find((p) => p.provider === 'finviz')?.errors).toBe(1);
      expect(providerSummary.find((p) => p.provider === 'yahoo_rss')?.errors).toBe(1);
      expect(providerSummary.find((p) => p.provider === 'google_rss')?.successes).toBe(1);
    } finally {
      axiosSpy.mockRestore();
      if (prevAvKey === undefined) delete process.env.ALPHA_VANTAGE_API_KEY;
      else process.env.ALPHA_VANTAGE_API_KEY = prevAvKey;
      if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGeminiKey;
    }
  });
});
