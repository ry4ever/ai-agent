import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { z } from 'zod';
import {
  createBillingMiddleware,
  hasX402PaymentHeader,
  isZeroClickRequest,
  type ZeroClickRequest,
} from '../src/middleware/zeroclick-billing';
import { ZEROCLICK_ROUTES } from '../src/config/zeroclick';
import { SERVICE_DEFINITIONS } from '../src/config/services';
import { routeConfigs } from '../src/config/x402-bazaar-config';
import {
  bazaarResourceServerExtension,
  validateDiscoveryExtension,
  validateDiscoveryExtensionSpec,
} from '@x402/extensions/bazaar';

const TEST_KID = 'hsec_test_kid_123';
const TEST_SECRET = 'zcsec_test_signing_secret_for_unit_tests';
const TEST_READ_KEY = 'zc_test_read_key';
const TEST_WRITE_KEY = 'zc_test_write_key';

function signZeroClickRequest(params: {
  method: string;
  pathAndQuery: string;
  rawBody?: string;
  zcRequestId: string;
  zcAgentId?: string;
  timestamp?: number;
  kid?: string;
  secret?: string;
}): Record<string, string> {
  const t = String(params.timestamp ?? Math.floor(Date.now() / 1000));
  const kid = params.kid ?? TEST_KID;
  const secret = params.secret ?? TEST_SECRET;
  const bodyBytes = Buffer.from(params.rawBody ?? '', 'utf8');
  const bodyHash = crypto.createHash('sha256').update(bodyBytes).digest('hex');

  const canonical = [
    t,
    params.method.toUpperCase(),
    params.pathAndQuery,
    bodyHash,
    params.zcRequestId,
    params.zcAgentId ?? '',
  ].join('\n');

  const v1 = crypto.createHmac('sha256', secret).update(canonical).digest('hex');

  const headers: Record<string, string> = {
    'zc-signature': `t=${t},kid=${kid},v1=${v1}`,
    'zc-request-id': params.zcRequestId,
  };
  if (params.zcAgentId) {
    headers['zc-agent-id'] = params.zcAgentId;
  }
  return headers;
}

async function startServer(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('ZeroClick route configuration', () => {
  it('maps every billable service definition to a unique ZeroClick serviceSlug', () => {
    const slugs = new Set<string>();
    for (const svc of SERVICE_DEFINITIONS) {
      const key = `${svc.method} ${svc.endpoint}` as keyof typeof ZEROCLICK_ROUTES;
      const spec = ZEROCLICK_ROUTES[key];
      expect(spec, `Missing ZEROCLICK_ROUTES entry for ${key}`).toBeDefined();
      expect(spec.meterSlug).toBe('requests');
      expect(spec.quantity).toBe(1);
      slugs.add(spec.serviceSlug);
    }
    expect(slugs.size).toBe(SERVICE_DEFINITIONS.length);
  });

  it('detects ZeroClick requests via zc-signature header', () => {
    expect(isZeroClickRequest({ headers: { 'zc-signature': 't=1,kid=k,v1=abc' } } as unknown as express.Request)).toBe(true);
    expect(isZeroClickRequest({ headers: { 'zc-signature': '' } } as unknown as express.Request)).toBe(false);
    expect(isZeroClickRequest({ headers: {} } as unknown as express.Request)).toBe(false);
  });

  it('detects x402 payment headers (payment-signature and x-payment)', () => {
    expect(hasX402PaymentHeader({ headers: { 'payment-signature': 'eyJ4NDAyVmVyc2lvbiI6Mn0=' } } as unknown as express.Request)).toBe(true);
    expect(hasX402PaymentHeader({ headers: { 'x-payment': 'eyJ4NDAyVmVyc2lvbiI6MX0=' } } as unknown as express.Request)).toBe(true);
    expect(hasX402PaymentHeader({ headers: { 'payment-signature': '   ' } } as unknown as express.Request)).toBe(false);
    expect(hasX402PaymentHeader({ headers: {} } as unknown as express.Request)).toBe(false);
  });

  it('produces valid x402 Bazaar discovery extensions for every configured route', () => {
    for (const [key, config] of Object.entries(routeConfigs)) {
      const [method, path] = key.split(' ');
      const rawExt = config.extensions?.bazaar;
      expect(rawExt, `Missing bazaar extension for ${key}`).toBeDefined();
      const enriched = bazaarResourceServerExtension.enrichDeclaration!(rawExt, {
        method,
        routePattern: path,
        adapter: { getPath: () => path.replace(/:[^/]+/g, 'sample') },
      } as never);
      expect(validateDiscoveryExtension(enriched as never), `Schema validation failed for ${key}`).toEqual({ valid: true });
      expect(validateDiscoveryExtensionSpec(enriched as never), `Spec validation failed for ${key}`).toEqual({ valid: true });
      if (method === 'POST') {
        const bodySchema = (enriched as { schema?: { properties?: { input?: { properties?: { body?: { type?: string; properties?: Record<string, unknown> } } } } } }).schema?.properties?.input?.properties?.body;
        expect(bodySchema?.type, `POST ${path} missing body schema type: object`).toBe('object');
        expect(Object.keys(bodySchema?.properties ?? {}).length, `POST ${path} missing body schema properties`).toBeGreaterThan(0);
      }
    }
  });
});

describe('ZeroClick + x402 dual-rail billing middleware', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await closeServer(s);
    }
  });

  async function buildTestSeller(allowanceResponse: { allowed: boolean; reason: string | null }) {
    const { createSeller } = await import('@zeroclickai/sellers');
    const mockFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      return new Response(JSON.stringify(allowanceResponse), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const seller = createSeller({
      signingSecrets: { [TEST_KID]: TEST_SECRET },
      usageReadKey: TEST_READ_KEY,
      usageWriteKey: TEST_WRITE_KEY,
      fetch: mockFetch as typeof globalThis.fetch,
    });

    return { seller, mockFetch };
  }

  function createTestApp() {
    const app = express();
    app.use(
      express.json({
        limit: '1mb',
        verify: (req, _res, buf) => {
          (req as ZeroClickRequest).rawBody = buf;
        },
      })
    );
    return app;
  }

  it('verifies GET signature, checks allowance, runs handler, and stamps zc-usage on 200', async () => {
    const { seller, mockFetch } = await buildTestSeller({ allowed: true, reason: null });
    const x402Spy = vi.fn((_req, _res, next) => next());
    let seenContext: ZeroClickRequest['zeroClick'];

    const app = createTestApp();
    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', x402Spy, undefined, { seller }),
      (req, res) => {
        seenContext = (req as ZeroClickRequest).zeroClick;
        res.json({ domain: req.params.domain, name: 'Stripe' });
      }
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const headers = signZeroClickRequest({
      method: 'GET',
      pathAndQuery: '/api/v1/company/stripe.com',
      zcRequestId: 'zcreq_company_001',
      zcAgentId: 'agt_buyer_123',
    });

    const res = await fetch(`${baseUrl}/api/v1/company/stripe.com`, { headers });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ domain: 'stripe.com', name: 'Stripe' });
    expect(res.headers.get('zc-usage')).toBe(
      JSON.stringify([{ serviceSlug: 'company-profile', meterSlug: 'requests', quantity: 1 }])
    );
    expect(x402Spy).not.toHaveBeenCalled();
    expect(seenContext).toMatchObject({
      zcRequestId: 'zcreq_company_001',
      zcAgentId: 'agt_buyer_123',
      kid: TEST_KID,
    });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [fetchUrl, fetchInit] = mockFetch.mock.calls[0];
    expect(String(fetchUrl)).toContain('/v1/usage/check');
    expect(JSON.parse(String(fetchInit?.body))).toEqual({
      zcRequestId: 'zcreq_company_001',
      serviceSlug: 'company-profile',
      usage: [{ meterSlug: 'requests', quantity: 1 }],
    });
  });

  it('preserves raw POST body bytes with irregular whitespace for HMAC-SHA256 verification', async () => {
    const { seller } = await buildTestSeller({ allowed: true, reason: null });
    const x402Spy = vi.fn((_req, _res, next) => next());
    const BodySchema = z.object({ question: z.string().min(5), depth: z.string().default('standard') });

    const app = createTestApp();
    app.post(
      '/api/v1/research',
      createBillingMiddleware('POST /api/v1/research', x402Spy, BodySchema, { seller }),
      (req, res) => {
        res.json({ ok: true, question: req.body.question });
      }
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    // Non-canonical JSON whitespace that JSON.stringify(req.body) would alter
    const rawBody = '{  "question" :  "Quantum computing commercialization" , "depth" : "quick"  }';
    const headers = {
      'content-type': 'application/json',
      ...signZeroClickRequest({
        method: 'POST',
        pathAndQuery: '/api/v1/research',
        rawBody,
        zcRequestId: 'zcreq_research_001',
        zcAgentId: 'agt_buyer_456',
      }),
    };

    const res = await fetch(`${baseUrl}/api/v1/research`, {
      method: 'POST',
      headers,
      body: rawBody,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, question: 'Quantum computing commercialization' });
    expect(res.headers.get('zc-usage')).toBe(
      JSON.stringify([{ serviceSlug: 'research-synthesis', meterSlug: 'requests', quantity: 1 }])
    );
    expect(x402Spy).not.toHaveBeenCalled();
  });

  it('denies tampered zc-signature with 401 before body validation or handler work', async () => {
    const { seller } = await buildTestSeller({ allowed: true, reason: null });
    const x402Spy = vi.fn((_req, _res, next) => next());
    const handlerSpy = vi.fn((_req, res) => res.json({ ok: true }));
    const BodySchema = z.object({ question: z.string().min(5) });

    const app = createTestApp();
    app.post(
      '/api/v1/research',
      createBillingMiddleware('POST /api/v1/research', x402Spy, BodySchema, { seller }),
      handlerSpy
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const headers = {
      'content-type': 'application/json',
      ...signZeroClickRequest({
        method: 'POST',
        pathAndQuery: '/api/v1/research',
        rawBody: '{}',
        zcRequestId: 'zcreq_bad_sig',
        secret: 'zcsec_wrong_secret',
      }),
    };

    const res = await fetch(`${baseUrl}/api/v1/research`, {
      method: 'POST',
      headers,
      body: '{}',
    });

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'invalid_zeroclick_signature' });
    expect(res.headers.get('zc-usage')).toBeNull();
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(x402Spy).not.toHaveBeenCalled();
  });

  it('denies unpaid/insufficient allowance with 402 payment_required before body validation or handler work', async () => {
    const { seller } = await buildTestSeller({ allowed: false, reason: 'access_not_found' });
    const x402Spy = vi.fn((_req, _res, next) => next());
    const handlerSpy = vi.fn((_req, res) => res.json({ ok: true }));
    const BodySchema = z.object({ url: z.string().url() });

    const app = createTestApp();
    app.post(
      '/api/v1/extract',
      createBillingMiddleware('POST /api/v1/extract', x402Spy, BodySchema, { seller }),
      handlerSpy
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const rawBody = '{}';
    const headers = {
      'content-type': 'application/json',
      ...signZeroClickRequest({
        method: 'POST',
        pathAndQuery: '/api/v1/extract',
        rawBody,
        zcRequestId: 'zcreq_probe_001',
      }),
    };

    const res = await fetch(`${baseUrl}/api/v1/extract`, {
      method: 'POST',
      headers,
      body: rawBody,
    });

    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({
      error: 'payment_required',
      serviceSlug: 'structured-extraction',
      usage: [{ meterSlug: 'requests', quantity: 1 }],
    });
    expect(res.headers.get('zc-usage')).toBeNull();
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(x402Spy).not.toHaveBeenCalled();
  });

  it('does NOT stamp zc-usage on 400 validation errors or 502 upstream errors', async () => {
    const { seller } = await buildTestSeller({ allowed: true, reason: null });
    const x402Spy = vi.fn((_req, _res, next) => next());
    const BodySchema = z.object({ url: z.string().url() });

    const app = createTestApp();
    app.post(
      '/api/v1/extract',
      createBillingMiddleware('POST /api/v1/extract', x402Spy, BodySchema, { seller }),
      (_req, res) => res.json({ ok: true })
    );
    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', x402Spy, undefined, { seller }),
      (_req, res) => res.status(502).json({ error: 'Upstream failed' })
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    // 400 invalid body after guard allows
    const badBody = JSON.stringify({ url: 'not-a-url' });
    const res400 = await fetch(`${baseUrl}/api/v1/extract`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...signZeroClickRequest({
          method: 'POST',
          pathAndQuery: '/api/v1/extract',
          rawBody: badBody,
          zcRequestId: 'zcreq_bad_body',
          zcAgentId: 'agt_1',
        }),
      },
      body: badBody,
    });
    expect(res400.status).toBe(400);
    expect(res400.headers.get('zc-usage')).toBeNull();

    // 502 upstream failure after guard allows
    const res502 = await fetch(`${baseUrl}/api/v1/company/example.com`, {
      headers: signZeroClickRequest({
        method: 'GET',
        pathAndQuery: '/api/v1/company/example.com',
        zcRequestId: 'zcreq_upstream_502',
        zcAgentId: 'agt_1',
      }),
    });
    expect(res502.status).toBe(502);
    expect(res502.headers.get('zc-usage')).toBeNull();
  });

  it('returns 402 on unpaid x402 POST probes (even with empty body) and validates paid x402 bodies before paywall', async () => {
    const { seller, mockFetch } = await buildTestSeller({ allowed: true, reason: null });
    const x402Spy = vi.fn((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!hasX402PaymentHeader(req)) {
        res.status(402).json({ error: 'x402_payment_required' });
        return;
      }
      next();
    });
    const handlerSpy = vi.fn((req: express.Request, res: express.Response) => {
      res.json({ ok: true, question: req.body.question });
    });
    const BodySchema = z.object({ question: z.string().min(5) });

    const app = createTestApp();
    app.post(
      '/api/v1/research',
      createBillingMiddleware('POST /api/v1/research', x402Spy, BodySchema, { seller }),
      handlerSpy
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    // 1. Unpaid probe with empty body (as sent by CDP Bazaar crawler / /v2/x402/validate)
    //    must reach x402 paywall and return 402, NOT 400.
    const emptyProbeRes = await fetch(`${baseUrl}/api/v1/research`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(emptyProbeRes.status).toBe(402);
    expect(await emptyProbeRes.json()).toEqual({ error: 'x402_payment_required' });
    expect(x402Spy).toHaveBeenCalledTimes(1);
    expect(handlerSpy).not.toHaveBeenCalled();

    // 2. Paid request (with payment-signature) and invalid body short-circuits at 400
    //    BEFORE x402 paywall so no facilitator verify/settle round-trip happens.
    const badPaidRes = await fetch(`${baseUrl}/api/v1/research`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'payment-signature': 'eyJ4NDAyVmVyc2lvbiI6Mn0=',
      },
      body: JSON.stringify({ question: 'no' }),
    });
    expect(badPaidRes.status).toBe(400);
    expect(x402Spy).toHaveBeenCalledTimes(1); // still 1 — paywall not invoked
    expect(handlerSpy).not.toHaveBeenCalled();

    // 3. Paid request (v1 x-payment header) with invalid body also short-circuits at 400
    const badV1PaidRes = await fetch(`${baseUrl}/api/v1/research`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-payment': 'eyJ4NDAyVmVyc2lvbiI6MX0=',
      },
      body: JSON.stringify({ question: 'no' }),
    });
    expect(badV1PaidRes.status).toBe(400);
    expect(x402Spy).toHaveBeenCalledTimes(1);

    // 4. Paid request with valid body passes validation, hits x402 paywall, and runs handler
    const goodPaidRes = await fetch(`${baseUrl}/api/v1/research`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'payment-signature': 'eyJ4NDAyVmVyc2lvbiI6Mn0=',
      },
      body: JSON.stringify({ question: 'Valid research question', extra: 'stripped' }),
    });
    expect(goodPaidRes.status).toBe(200);
    expect(await goodPaidRes.json()).toEqual({ ok: true, question: 'Valid research question' });
    expect(x402Spy).toHaveBeenCalledTimes(2);
    expect(handlerSpy).toHaveBeenCalledOnce();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns 503 when a ZeroClick request arrives but credentials are not configured', async () => {
    const x402Spy = vi.fn((_req, _res, next) => next());
    const handlerSpy = vi.fn((_req, res) => res.json({ ok: true }));

    const app = createTestApp();
    app.get(
      '/api/v1/company/:domain',
      createBillingMiddleware('GET /api/v1/company/:domain', x402Spy, undefined, { seller: null }),
      handlerSpy
    );

    const { server, baseUrl } = await startServer(app);
    servers.push(server);

    const res = await fetch(`${baseUrl}/api/v1/company/stripe.com`, {
      headers: { 'zc-signature': 't=123,kid=k,v1=abc' },
    });

    expect(res.status).toBe(503);
    expect(handlerSpy).not.toHaveBeenCalled();
    expect(x402Spy).not.toHaveBeenCalled();
  });
});
