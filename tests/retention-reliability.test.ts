import { describe, it, expect, beforeEach } from 'vitest';
import http from 'http';
import express from 'express';
import { MCP_TOOLS, getNextRecommendedTools } from '../src/mcp/tools';
import { clearMemoryCache, getCachedJson, setCachedJson } from '../src/utils/cache';
import { requestLogger } from '../src/middleware/logger';
import { normalizeCodeReviewResult } from '../src/services/sub-agents/code-reviewer';
import { classifyAgentRetention } from '../src/admin/queries';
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

  it('renders weekly churn monitor controls in the Admin Hub UI', () => {
    const html = renderAdminHubHtml();
    expect(html).toContain('Weekly Churn Monitor');
    expect(html).toContain('id="agents-retention-summary"');
    expect(html).toContain('id="agents-filter-status"');
  });
});
