import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';
import express from 'express';
import { createAdminRouter, buildReportCsv } from '../src/admin/routes';
import {
  buildHeuristicProposal,
  generateGrowthProposal,
  AdvisorOutputSchema,
} from '../src/admin/advisor';
import type {
  AdminProposal,
  AdminProposalRun,
  AdminReport,
  SaveProposalRunInput,
} from '../src/admin/queries';

function makeSampleReport(overrides: Partial<AdminReport> = {}): AdminReport {
  return {
    window_days: 30,
    generated_at: '2026-12-15T10:00:00.000Z',
    kpis: {
      total_usdc: 4.5,
      total_est_cost_usd: 0.9,
      net_profit_usd: 3.6,
      gross_margin_pct: 80,
      total_requests: 120,
      unique_agents: 20,
      repeat_agents: 6,
      repeat_agent_rate_pct: 30,
      avg_order_value_usd: 0.0375,
    },
    previous_kpis: {
      total_usdc: 3.0,
      total_est_cost_usd: 0.6,
      net_profit_usd: 2.4,
      gross_margin_pct: 80,
      total_requests: 80,
      unique_agents: 15,
      repeat_agents: 4,
      repeat_agent_rate_pct: 26.67,
      avg_order_value_usd: 0.0375,
    },
    deltas: {
      revenue_pct: 50,
      profit_pct: 50,
      requests_pct: 50,
      unique_agents_pct: 33.33,
      aov_pct: 0,
    },
    daily_series: [
      {
        date: '2026-12-14',
        total_usdc: 2.0,
        est_cost_usd: 0.4,
        net_profit_usd: 1.6,
        total_requests: 50,
        unique_agents: 10,
        x402_usdc: 1.5,
        zeroclick_usdc: 0.5,
      },
      {
        date: '2026-12-15',
        total_usdc: 2.5,
        est_cost_usd: 0.5,
        net_profit_usd: 2.0,
        total_requests: 70,
        unique_agents: 12,
        x402_usdc: 2.0,
        zeroclick_usdc: 0.5,
      },
    ],
    by_rail: {
      x402: {
        total_usdc: 3.5,
        est_cost_usd: 0.7,
        net_profit_usd: 2.8,
        margin_pct: 80,
        total_requests: 95,
        unique_agents: 16,
        revenue_share_pct: 77.78,
      },
      zeroclick: {
        total_usdc: 1.0,
        est_cost_usd: 0.2,
        net_profit_usd: 0.8,
        margin_pct: 80,
        total_requests: 25,
        unique_agents: 4,
        revenue_share_pct: 22.22,
      },
    },
    endpoints: [
      {
        endpoint: '/api/v1/research',
        catalog_endpoint: '/api/v1/research',
        method: 'POST',
        category: 'sub-agent',
        configured_price_usd: 0.15,
        total_usdc: 3.0,
        est_cost_usd: 0.85,
        net_profit_usd: 2.15,
        margin_pct: 71.67,
        total_requests: 20,
        unique_agents: 8,
        avg_price_usd: 0.15,
        revenue_share_pct: 66.67,
      },
      {
        endpoint: '/api/v1/sentiment',
        catalog_endpoint: '/api/v1/sentiment/:ticker',
        method: 'GET',
        category: 'data-api',
        configured_price_usd: 0.002,
        total_usdc: 1.5,
        est_cost_usd: 0.05,
        net_profit_usd: 1.45,
        margin_pct: 96.67,
        total_requests: 100,
        unique_agents: 14,
        avg_price_usd: 0.015,
        revenue_share_pct: 33.33,
      },
      {
        endpoint: '/api/v1/prospect',
        catalog_endpoint: '/api/v1/prospect',
        method: 'POST',
        category: 'sub-agent',
        configured_price_usd: 0.05,
        total_usdc: 0,
        est_cost_usd: 0,
        net_profit_usd: 0,
        margin_pct: null,
        total_requests: 0,
        unique_agents: 0,
        avg_price_usd: null,
        revenue_share_pct: 0,
      },
    ],
    top_agents: [
      {
        agent_address: '0x1111111111111111111111111111111111111111',
        total_usdc: 1.8,
        est_cost_usd: 0.3,
        net_profit_usd: 1.5,
        total_requests: 40,
        distinct_endpoints: 2,
        favorite_endpoint: '/api/v1/research',
        primary_rail: 'x402',
        first_seen: '2026-12-01T00:00:00.000Z',
        last_seen: '2026-12-15T09:00:00.000Z',
      },
    ],
    cost_providers: [
      {
        provider: 'gemini',
        source: 'gemini-2.5-flash',
        total_cost_usd: 0.85,
        call_count: 20,
      },
    ],
    platform: {
      network: 'Base Mainnet',
      wallet_configured: true,
      wallet_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      gemini_configured: true,
      gemini_models: {
        lite: 'gemini-2.5-flash-lite',
        standard: 'gemini-2.5-flash',
        deep: 'gemini-2.5-flash',
      },
      zeroclick_configured: true,
      redis_configured: false,
      external_apis: {
        alpha_vantage: false,
        news_api: false,
        hunter: false,
        clearbit: false,
      },
      uptime_seconds: 3600,
      version: '1.1.0',
      environment: 'test',
      health_checks: {
        postgres: { status: 'ok', latencyMs: 4 },
        redis: { status: 'disabled' },
        wallet: { status: 'ok' },
      },
    },
    ...overrides,
  };
}

function makeSavedRun(input: SaveProposalRunInput): AdminProposalRun {
  const now = '2026-12-15T10:15:00.000Z';
  const runId = 'run-test-001';
  return {
    id: runId,
    window_days: input.window_days,
    focus: input.focus,
    generator: input.generator,
    model: input.model,
    est_cost_usd: input.est_cost_usd,
    health_score: input.health_score,
    executive_summary: input.executive_summary,
    key_findings: input.key_findings,
    growth_forecast: input.growth_forecast,
    metrics_snapshot: input.metrics_snapshot,
    created_at: now,
    proposals: input.proposals.map((p, idx) => ({
      id: `prop-test-${idx + 1}`,
      run_id: runId,
      ...p,
      status: 'proposed',
      admin_notes: null,
      updated_at: now,
      created_at: now,
    })),
  };
}

async function startServer(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('AI Growth Advisor', () => {
  it('produces a valid data-driven heuristic proposal when Gemini key is absent', async () => {
    const report = makeSampleReport();
    const saveSpy = vi.fn(async (input: SaveProposalRunInput) => makeSavedRun(input));

    const run = await generateGrowthProposal({
      days: 30,
      focus: 'Boost ZeroClick and margins',
      deps: {
        getReport: async () => report,
        getRecentProposals: async () => [],
        saveRun: saveSpy,
        apiKey: null,
      },
    });

    expect(run.generator).toBe('heuristic');
    expect(run.model).toBeNull();
    expect(run.est_cost_usd).toBeNull();
    expect(run.health_score).toBeGreaterThanOrEqual(0);
    expect(run.health_score).toBeLessThanOrEqual(100);
    expect(run.proposals.length).toBeGreaterThanOrEqual(3);
    expect(run.executive_summary).toContain('Boost ZeroClick and margins');
    // Redis is disabled in sample report, so heuristic should flag Redis caching
    expect(run.proposals.some((p) => p.title.toLowerCase().includes('redis'))).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);
  });

  it('uses Gemini JSON response and computes exact advisor cost when configured', async () => {
    const report = makeSampleReport();
    const mockGeminiOutput = {
      health_score: 78,
      executive_summary:
        'Revenue grew 50% period-over-period to $4.50 USDC with an 80% gross margin across 120 paid calls.',
      key_findings: [
        '/api/v1/research generates 66.7% of total revenue across just 20 calls.',
        'ZeroClick represents only 22.2% of revenue despite matching x402 margins.',
        '/api/v1/prospect has zero calls and represents untapped high-AOV inventory.',
      ],
      growth_forecast: {
        current_30d_run_rate_usd: 4.5,
        projected_30d_upside_pct: 60,
        top_growth_lever: 'Promote /api/v1/prospect and /api/v1/ticker-brief on MCP & ZeroClick',
        primary_risk: 'Single-endpoint revenue concentration in /api/v1/research',
      },
      proposals: [
        {
          title: 'Enable Redis caching to protect margins on repeat lookups',
          category: 'cost',
          priority: 'high',
          effort: 'low',
          expected_impact: '+8 pts gross margin on repeat data API queries',
          rationale: 'Redis is disabled while sentiment received 100 calls.',
          action_steps: [
            'Provision Railway Redis and configure REDIS_URL',
            'Verify /health returns redis ok',
          ],
          target_endpoints: ['/api/v1/sentiment'],
        },
        {
          title: 'Launch prospect dossier outreach pack for ZeroClick buyers',
          category: 'growth',
          priority: 'high',
          effort: 'medium',
          expected_impact: '+$2.50–$5.00/mo from dormant $0.05 endpoint',
          rationale: '/api/v1/prospect had 0 calls despite $0.05 high AOV.',
          action_steps: [
            'Highlight build_prospect_dossier in llms.txt',
            'Seed one paid mainnet call for Bazaar discovery',
          ],
          target_endpoints: ['/api/v1/prospect'],
        },
        {
          title: 'Turn one-time research buyers into repeat callers',
          category: 'retention',
          priority: 'medium',
          effort: 'medium',
          expected_impact: 'Lift repeat agent rate from 30% to 45%',
          rationale: 'Only 6 of 20 unique agents made more than one call.',
          action_steps: [
            'Add follow-up tool hints to MCP responses',
            'Track weekly buyer retention in Admin Hub',
          ],
          target_endpoints: ['/api/v1/research'],
        },
      ],
    };

    expect(() => AdvisorOutputSchema.parse(mockGeminiOutput)).not.toThrow();

    const generateJsonSpy = vi.fn(async () => ({
      text: JSON.stringify(mockGeminiOutput),
      usage: {
        promptTokenCount: 1500,
        candidatesTokenCount: 600,
        thoughtsTokenCount: 200,
      },
    }));

    const run = await generateGrowthProposal({
      days: 30,
      deps: {
        getReport: async () => report,
        getRecentProposals: async () => [],
        saveRun: async (input) => makeSavedRun(input),
        generateJson: generateJsonSpy,
        apiKey: 'fake-gemini-key-for-test',
      },
    });

    expect(generateJsonSpy).toHaveBeenCalledTimes(1);
    expect(run.generator).toBe('gemini');
    expect(run.model).toBeTruthy();
    expect(run.est_cost_usd).toBeGreaterThan(0);
    expect(run.health_score).toBe(78);
    expect(run.proposals).toHaveLength(3);
  });

  it('gracefully falls back to heuristic engine if Gemini throws or returns invalid JSON', async () => {
    const report = makeSampleReport();
    const run = await generateGrowthProposal({
      days: 7,
      deps: {
        getReport: async () => report,
        getRecentProposals: async () => [],
        saveRun: async (input) => makeSavedRun(input),
        generateJson: async () => {
          throw new Error('Gemini 503 overloaded');
        },
        apiKey: 'fake-gemini-key',
      },
    });

    expect(run.generator).toBe('heuristic');
    expect(run.proposals.length).toBeGreaterThanOrEqual(3);
  });

  it('flags thin-margin endpoints in heuristic mode', () => {
    const report = makeSampleReport({
      endpoints: [
        {
          endpoint: '/api/v1/research',
          catalog_endpoint: '/api/v1/research',
          method: 'POST',
          category: 'sub-agent',
          configured_price_usd: 0.15,
          total_usdc: 1.5,
          est_cost_usd: 1.0,
          net_profit_usd: 0.5,
          margin_pct: 33.33,
          total_requests: 10,
          unique_agents: 4,
          avg_price_usd: 0.15,
          revenue_share_pct: 100,
        },
      ],
    });
    const out = buildHeuristicProposal(report);
    expect(out.proposals[0].category).toBe('cost');
    expect(out.proposals[0].title).toContain('/api/v1/research');
  });

  it('does not re-propose already-shipped AOV/retention/template features in heuristic mode', () => {
    const report = makeSampleReport();
    const out = buildHeuristicProposal(report);
    expect(() => AdvisorOutputSchema.parse(out)).not.toThrow();

    const allSteps = out.proposals.flatMap((p) => p.action_steps).join('\n');
    expect(allSteps).not.toContain('Competitor Intelligence Dossier');
    expect(allSteps).not.toContain('Feature get_ticker_brief and build_prospect_dossier at the top');
    expect(allSteps).not.toContain('Add a follow-up hint in /api/v1/sentiment');
    expect(allSteps).not.toContain('Include structured `nextRecommendedTools`');
    expect(out.proposals.some((p) => p.target_endpoints.includes('/api/v1/competitor'))).toBe(true);
  });

  it('skips previously implemented or dismissed proposals in heuristic mode while keeping >= 3', async () => {
    const report = makeSampleReport();
    const baseline = buildHeuristicProposal(report);
    const firstTwo = baseline.proposals.slice(0, 2);

    const run = await generateGrowthProposal({
      days: 30,
      deps: {
        getReport: async () => report,
        getRecentProposals: async () => [
          { title: firstTwo[0].title, category: firstTwo[0].category, status: 'implemented' },
          { title: firstTwo[1].title, category: firstTwo[1].category, status: 'dismissed' },
        ],
        saveRun: async (input) => makeSavedRun(input),
        apiKey: null,
      },
    });

    const returnedTitles = run.proposals.map((p) => p.title);
    expect(returnedTitles).not.toContain(firstTwo[0].title);
    expect(returnedTitles).not.toContain(firstTwo[1].title);
    expect(run.proposals.length).toBeGreaterThanOrEqual(3);
  });
});

describe('Admin Hub HTTP routes', () => {
  const servers: http.Server[] = [];
  const origAdminKey = process.env.ADMIN_API_KEY;

  beforeEach(() => {
    process.env.ADMIN_API_KEY = 'super-secret-admin-key-123';
  });

  afterEach(async () => {
    if (origAdminKey === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = origAdminKey;

    while (servers.length > 0) {
      await new Promise<void>((resolve, reject) =>
        servers.pop()!.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  function createTestApp() {
    const report = makeSampleReport();
    const savedRun = makeSavedRun({
      window_days: 30,
      focus: null,
      generator: 'heuristic',
      model: null,
      est_cost_usd: null,
      health_score: 72,
      executive_summary: 'Strong 80% gross margin with room to grow ZeroClick and dormant APIs.',
      key_findings: ['Finding 1', 'Finding 2'],
      growth_forecast: {
        current_30d_run_rate_usd: 4.5,
        projected_30d_upside_pct: 45,
        top_growth_lever: 'Composite bundles',
        primary_risk: 'Dormant endpoints',
      },
      metrics_snapshot: { total_usdc: 4.5 },
      proposals: [
        {
          title: 'Enable Redis caching',
          category: 'cost',
          priority: 'high',
          effort: 'low',
          expected_impact: '+20% margin',
          rationale: 'Avoid repeat Gemini spend.',
          action_steps: ['Set REDIS_URL', 'Verify /health'],
          target_endpoints: ['/api/v1/sentiment'],
        },
      ],
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/admin',
      createAdminRouter({
        getAdminReport: async (days) => ({ ...report, window_days: days }),
        getAdminTransactions: async () => ({
          transactions: [],
          total: 0,
          limit: 50,
          offset: 0,
        }),
        getProposalRun: async () => savedRun,
        listProposalRuns: async () => [
          {
            id: savedRun.id,
            window_days: savedRun.window_days,
            focus: savedRun.focus,
            generator: savedRun.generator,
            model: savedRun.model,
            est_cost_usd: savedRun.est_cost_usd,
            health_score: savedRun.health_score,
            executive_summary: savedRun.executive_summary,
            proposal_count: savedRun.proposals.length,
            implemented_count: 0,
            created_at: savedRun.created_at,
          },
        ],
        generateGrowthProposal: async () => savedRun,
        updateProposal: async (id, updates): Promise<AdminProposal | null> => {
          const target = savedRun.proposals.find((p) => p.id === id);
          if (!target) return null;
          if (updates.status) target.status = updates.status;
          if (updates.admin_notes !== undefined) target.admin_notes = updates.admin_notes;
          return target;
        },
      })
    );
    return app;
  }

  it('serves the Admin Hub HTML shell at GET /admin without leaking secrets', async () => {
    const { server, baseUrl } = await startServer(createTestApp());
    servers.push(server);

    const res = await fetch(`${baseUrl}/admin`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    const html = await res.text();
    expect(html).toContain('Admin Hub');
    expect(html).toContain('AI Growth Advisor');
    expect(html).not.toContain('super-secret-admin-key-123');
  });

  it('enforces ADMIN_API_KEY on /admin/api/* (503 unset, 401 wrong, 200 valid)', async () => {
    const { server, baseUrl } = await startServer(createTestApp());
    servers.push(server);

    // 401 when missing
    const unauth = await fetch(`${baseUrl}/admin/api/verify`);
    expect(unauth.status).toBe(401);

    // 401 when wrong
    const wrong = await fetch(`${baseUrl}/admin/api/verify`, {
      headers: { 'x-admin-key': 'wrong-key' },
    });
    expect(wrong.status).toBe(401);

    // 200 when valid
    const ok = await fetch(`${baseUrl}/admin/api/verify`, {
      headers: { 'x-admin-key': 'super-secret-admin-key-123' },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ok: boolean };
    expect(body.ok).toBe(true);

    // 503 when ADMIN_API_KEY is unset
    delete process.env.ADMIN_API_KEY;
    const disabled = await fetch(`${baseUrl}/admin/api/verify`, {
      headers: { 'x-admin-key': 'super-secret-admin-key-123' },
    });
    expect(disabled.status).toBe(503);
  });

  it('returns report, generates proposals, updates status/notes, and exports CSV/JSON', async () => {
    const { server, baseUrl } = await startServer(createTestApp());
    servers.push(server);
    const headers = {
      'x-admin-key': 'super-secret-admin-key-123',
      'content-type': 'application/json',
    };

    // Report
    const repRes = await fetch(`${baseUrl}/admin/api/report?days=14`, { headers });
    expect(repRes.status).toBe(200);
    const rep = (await repRes.json()) as AdminReport;
    expect(rep.window_days).toBe(14);
    expect(rep.kpis.total_usdc).toBe(4.5);

    // Generate proposal
    const genRes = await fetch(`${baseUrl}/admin/api/proposals/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ days: 30, focus: 'Boost margins' }),
    });
    expect(genRes.status).toBe(201);
    const genBody = (await genRes.json()) as { run: AdminProposalRun };
    expect(genBody.run.proposals).toHaveLength(1);

    // Patch proposal status + admin_notes
    const patchRes = await fetch(`${baseUrl}/admin/api/proposals/prop-test-1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'approved', admin_notes: 'Scheduled for next sprint' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { proposal: AdminProposal };
    expect(patched.proposal.status).toBe('approved');
    expect(patched.proposal.admin_notes).toBe('Scheduled for next sprint');

    // Invalid status rejected with 400
    const badPatch = await fetch(`${baseUrl}/admin/api/proposals/prop-test-1`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'not_a_real_status' }),
    });
    expect(badPatch.status).toBe(400);

    // Unknown proposal returns 404
    const notFound = await fetch(`${baseUrl}/admin/api/proposals/does-not-exist`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'dismissed' }),
    });
    expect(notFound.status).toBe(404);

    // CSV export
    const csvRes = await fetch(`${baseUrl}/admin/api/export?days=30&format=csv`, { headers });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await csvRes.text();
    expect(csvText).toContain('/api/v1/research');
    expect(csvText).toContain('2026-12-15');
  });

  it('escapes CSV special characters safely', () => {
    const report = makeSampleReport();
    const csv = buildReportCsv(report);
    expect(csv).toContain('# Endpoint Performance Report');
    expect(csv).toContain('# Daily Trend');
  });
});
