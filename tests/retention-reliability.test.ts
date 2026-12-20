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
  resetRetentionStateForTests,
  assignRetentionExperimentVariant,
  getRetentionTelemetry,
  RETENTION_OFFER_HEADER,
  RETENTION_CREDIT_TOKEN_HEADER,
  RETENTION_CREDIT_REDEEMED_HEADER,
  RETENTION_CREDIT_STATUS_HEADER,
  RETENTION_EXPERIMENT_HEADER,
  X402_DISCOUNT_HEADER,
} from '../src/middleware/retention-triggers';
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
      };
      expect(offer1.trigger).toBe('first_call_return_credit');
      expect(offer1.sessionCalls).toBe(1);
      expect(offer1.creditToken).toBe(token);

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
});
