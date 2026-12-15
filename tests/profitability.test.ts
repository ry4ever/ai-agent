import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { hashCacheKey } from '../src/utils/cache';
import { parseGoogleNewsRssXml } from '../src/utils/news-rss';
import { recordEstimatedCost } from '../src/utils/cost-tracker';
import {
  createBillingMiddleware,
  type ZeroClickRequest,
  type ZeroClickSettlementRecord,
} from '../src/middleware/zeroclick-billing';

const TEST_KID = 'hsec_profit_test_kid';
const TEST_SECRET = 'zcsec_profit_test_secret_value';

function signRequest(method: string, pathAndQuery: string, zcRequestId: string, zcAgentId: string) {
  const t = String(Math.floor(Date.now() / 1000));
  const bodyHash = crypto.createHash('sha256').update(Buffer.from('')).digest('hex');
  const canonical = [t, method.toUpperCase(), pathAndQuery, bodyHash, zcRequestId, zcAgentId].join('\n');
  const v1 = crypto.createHmac('sha256', TEST_SECRET).update(canonical).digest('hex');
  return {
    'zc-signature': `t=${t},kid=${TEST_KID},v1=${v1}`,
    'zc-request-id': zcRequestId,
    'zc-agent-id': zcAgentId,
  };
}

async function startServer(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('hashCacheKey', () => {
  it('produces deterministic SHA-256 keys per prefix and payload', () => {
    const k1 = hashCacheKey('research', { question: 'ai agents', depth: 'deep' });
    const k2 = hashCacheKey('research', { question: 'ai agents', depth: 'deep' });
    const k3 = hashCacheKey('research', { question: 'ai agents', depth: 'quick' });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).toMatch(/^research:[a-f0-9]{64}$/);
  });
});

describe('parseGoogleNewsRssXml', () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <item>
        <title>AI Agents Reach Commercial Scale - Reuters</title>
        <link>https://news.google.com/rss/articles/1</link>
        <pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate>
        <description>&lt;a href="https://example.com"&gt;AI Agents Reach Commercial Scale&lt;/a&gt; &amp;nbsp; Reuters</description>
        <source url="https://reuters.com">Reuters</source>
      </item>
      <item>
        <title>Gemini Flash-Lite Cuts Inference Costs</title>
        <link>https://news.google.com/rss/articles/2</link>
        <pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate>
        <description>Developers report 90% gross margins.</description>
        <source url="https://techcrunch.com">TechCrunch</source>
      </item>
    </channel>
  </rss>`;

  it('extracts normalized articles, strips duplicate source suffix and HTML tags, and respects limit', () => {
    const articles = parseGoogleNewsRssXml(sampleXml, 10);
    expect(articles).toHaveLength(2);
    expect(articles[0]).toEqual({
      title: 'AI Agents Reach Commercial Scale',
      description: 'AI Agents Reach Commercial Scale Reuters',
      source: 'Reuters',
      url: 'https://news.google.com/rss/articles/1',
      publishedAt: '2026-12-14T10:00:00.000Z',
    });
    expect(articles[1].title).toBe('Gemini Flash-Lite Cuts Inference Costs');

    expect(parseGoogleNewsRssXml(sampleXml, 1)).toHaveLength(1);
  });
});

describe('ZeroClick fail-closed policy and settlement profit tracking', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await new Promise<void>((resolve, reject) =>
        servers.pop()!.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('records revenue and handler LLM cost on 2xx settlement and skips on 502', async () => {
    const { createSeller } = await import('@zeroclickai/sellers');
    const seller = createSeller({
      signingSecrets: { [TEST_KID]: TEST_SECRET },
      usageReadKey: 'zc_read_test',
      usageWriteKey: 'zc_write_test',
      allowanceUnavailable: 'deny',
      fetch: (async () =>
        new Response(JSON.stringify({ allowed: true, reason: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof globalThis.fetch,
    });

    const settled: ZeroClickSettlementRecord[] = [];
    const x402Spy = vi.fn((_req, _res, next) => next());

    const app = express();
    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', x402Spy, undefined, {
        seller,
        onSettled: (rec) => settled.push(rec),
      }),
      (req, res) => {
        if (req.params.domain === 'fail.com') {
          res.status(502).json({ error: 'failed' });
          return;
        }
        recordEstimatedCost(req, { provider: 'gemini', source: 'gemini-2.5-flash-lite', usd: 0.00025 });
        res.json({ domain: req.params.domain });
      }
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const okRes = await fetch(`${baseUrl}/api/v1/company/stripe.com`, {
      headers: signRequest('GET', '/api/v1/company/stripe.com', 'zcreq_ok_1', 'agt_1'),
    });
    expect(okRes.status).toBe(200);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({
      txHash: 'zc:zcreq_ok_1',
      agentAddress: 'agt_1',
      endpoint: '/api/v1/company',
      amountUSDC: 0.005,
      serviceSlug: 'company-profile',
    });
    expect(settled[0].costBreakdown?.totalUSD).toBeCloseTo(0.00025, 6);

    const errRes = await fetch(`${baseUrl}/api/v1/company/fail.com`, {
      headers: signRequest('GET', '/api/v1/company/fail.com', 'zcreq_fail_1', 'agt_1'),
    });
    expect(errRes.status).toBe(502);
    expect(settled).toHaveLength(1); // still 1 — 502 did not settle
  });

  it('returns 503 without executing handler when allowance API is unreachable under fail-closed policy', async () => {
    const { createSeller } = await import('@zeroclickai/sellers');
    const seller = createSeller({
      signingSecrets: { [TEST_KID]: TEST_SECRET },
      usageReadKey: 'zc_read_test',
      usageWriteKey: 'zc_write_test',
      allowanceUnavailable: 'deny',
      fetch: (async () => {
        throw new Error('network timeout');
      }) as typeof globalThis.fetch,
    });

    const handlerSpy = vi.fn((_req, res) => res.json({ ok: true }));
    const x402Spy = vi.fn((_req, _res, next) => next());

    const app = express();
    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', x402Spy, undefined, { seller }),
      handlerSpy
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const res = await fetch(`${baseUrl}/api/v1/company/stripe.com`, {
      headers: signRequest('GET', '/api/v1/company/stripe.com', 'zcreq_outage', 'agt_1'),
    });

    expect(res.status).toBe(503);
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(res.headers.get('zc-usage')).toBeNull();
  });
});
