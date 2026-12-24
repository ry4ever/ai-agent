import { describe, it, expect, afterEach } from 'vitest';
import http from 'http';
import express from 'express';
import { createHttpsRedirectMiddleware } from '../src/middleware/https-redirect';
import { openapiHandler } from '../src/discovery/openapi';
import { registryHandler } from '../src/discovery/registry';
import { llmsHandler, llmsFullHandler } from '../src/discovery/llms';
import { mcpCardHandler } from '../src/discovery/mcp-card';
import { SERVICE_DEFINITIONS } from '../src/config/services';
import { routeConfigs } from '../src/config/x402-bazaar-config';
import {
  buildValidationTargets,
  validatePaymentChallenge,
} from '../src/scripts/validate-x402';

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

function rawHttpRequest(
  baseUrl: string,
  pathAndQuery: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const target = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port),
        path: pathAndQuery,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('HTTPS redirect middleware', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await closeServer(servers.pop()!);
    }
  });

  function createRedirectApp(enabled: boolean) {
    const app = express();
    app.set('trust proxy', 1);
    app.use(createHttpsRedirectMiddleware({ enabled }));
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/api/v1/news/summary', (_req, res) => res.json({ ok: true }));
    app.post('/api/v1/extract', (_req, res) => res.json({ ok: true }));
    return app;
  }

  it('redirects HTTP GET requests on public hosts with 301 preserving query string', async () => {
    const { server, baseUrl } = await startServer(createRedirectApp(true));
    servers.push(server);

    const res = await rawHttpRequest(baseUrl, '/api/v1/news/summary?q=NVDA', {
      method: 'GET',
      headers: {
        Host: 'agents.aiscale.pro',
        'X-Forwarded-Proto': 'http',
      },
    });

    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('https://agents.aiscale.pro/api/v1/news/summary?q=NVDA');
  });

  it('redirects HTTP POST requests on public hosts with 308 to preserve method and body', async () => {
    const { server, baseUrl } = await startServer(createRedirectApp(true));
    servers.push(server);

    const payload = JSON.stringify({ url: 'https://example.com' });
    const res = await rawHttpRequest(baseUrl, '/api/v1/extract', {
      method: 'POST',
      headers: {
        Host: 'agents.aiscale.pro',
        'X-Forwarded-Proto': 'http',
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(payload)),
      },
      body: payload,
    });

    expect(res.status).toBe(308);
    expect(res.headers.location).toBe('https://agents.aiscale.pro/api/v1/extract');
  });

  it('allows HTTPS requests, /health probes, and localhost requests through without redirecting', async () => {
    const { server, baseUrl } = await startServer(createRedirectApp(true));
    servers.push(server);

    const httpsRes = await rawHttpRequest(baseUrl, '/api/v1/news/summary', {
      headers: {
        Host: 'agents.aiscale.pro',
        'X-Forwarded-Proto': 'https',
      },
    });
    expect(httpsRes.status).toBe(200);

    const healthRes = await rawHttpRequest(baseUrl, '/health', {
      headers: {
        Host: 'agents.aiscale.pro',
        'X-Forwarded-Proto': 'http',
      },
    });
    expect(healthRes.status).toBe(200);

    const localRes = await rawHttpRequest(baseUrl, '/api/v1/news/summary', {
      headers: {
        'X-Forwarded-Proto': 'http',
      },
    });
    expect(localRes.status).toBe(200);
  });
});

describe('Machine-readable discovery endpoints', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await closeServer(servers.pop()!);
    }
  });

  function createDiscoveryApp() {
    const app = express();
    app.get('/openapi.json', openapiHandler);
    app.get('/.well-known/x402', registryHandler);
    app.get('/.well-known/x402.json', registryHandler);
    app.get('/llms.txt', llmsHandler);
    app.get('/llms-full.txt', llmsFullHandler);
    app.get('/.well-known/mcp.json', mcpCardHandler);
    app.get('/.well-known/mcp/server-card.json', mcpCardHandler);
    return app;
  }

  it('serves OpenAPI 3.1 with accurate query/path params, POST requestBody schemas, and x-x402 extensions', async () => {
    const { server, baseUrl } = await startServer(createDiscoveryApp());
    servers.push(server);

    const res = await fetch(`${baseUrl}/openapi.json`);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      'x-x402-discovery': { version: number; facilitator: string; network: string };
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };

    expect(spec.openapi).toBe('3.1.0');
    expect(spec['x-x402-discovery'].version).toBe(2);
    expect(spec['x-x402-discovery'].facilitator).toBe('cdp');

    // News summary query params must be `in: 'query'` (previously misclassified as 'path')
    const newsParams = spec.paths['/api/v1/news/summary'].get.parameters as Array<{
      name: string;
      in: string;
      required: boolean;
    }>;
    const qParam = newsParams.find((p) => p.name === 'q');
    const limitParam = newsParams.find((p) => p.name === 'limit');
    expect(qParam).toMatchObject({ name: 'q', in: 'query', required: true });
    expect(limitParam).toMatchObject({ name: 'limit', in: 'query', required: false });

    // Sentiment path param must be `in: 'path'`
    const sentimentParams = spec.paths['/api/v1/sentiment/{ticker}'].get.parameters as Array<{
      name: string;
      in: string;
      required: boolean;
    }>;
    expect(sentimentParams[0]).toMatchObject({ name: 'ticker', in: 'path', required: true });

    // POST endpoints include requestBody JSON schema + example + x-x402 pricing metadata
    const codeReviewOp = spec.paths['/api/v1/review/code'].post;
    expect(codeReviewOp.requestBody).toBeDefined();
    expect(codeReviewOp['x-x402']).toMatchObject({
      version: 2,
      scheme: 'exact',
      facilitator: 'cdp',
      currency: 'USDC',
      priceDisplay: '$0.05',
      amountAtomic: '50000',
    });
    expect(codeReviewOp['x-payment']).toMatchObject({
      protocol: 'x402',
      price: '$0.05',
      amountAtomic: '50000',
    });

    // All 13 endpoints are present
    expect(Object.keys(spec.paths)).toHaveLength(SERVICE_DEFINITIONS.length);
  });

  it('serves enriched x402 v2 manifest on both /.well-known/x402 and /.well-known/x402.json', async () => {
    const { server, baseUrl } = await startServer(createDiscoveryApp());
    servers.push(server);

    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/.well-known/x402`),
      fetch(`${baseUrl}/.well-known/x402.json`),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    const body = (await res1.json()) as {
      x402Version: number;
      facilitator: string;
      chainId: string;
      resources: string[];
      discovery: Record<string, string>;
      services: Array<{
        url: string;
        endpoint: string;
        amountAtomic: string;
        inputSchema?: Record<string, unknown>;
        outputExample?: Record<string, unknown>;
      }>;
    };

    expect(body.x402Version).toBe(2);
    expect(body.facilitator).toBe('cdp');
    expect(body.chainId).toMatch(/^eip155:/);
    expect(body.resources).toHaveLength(SERVICE_DEFINITIONS.length);
    expect(body.discovery.llmsFullTxt).toContain('/llms-full.txt');
    expect(body.discovery.mcpCard).toContain('/.well-known/mcp.json');

    const reviewSvc = body.services.find((s) => s.endpoint === '/api/v1/review/code');
    expect(reviewSvc).toBeDefined();
    expect(reviewSvc?.amountAtomic).toBe('50000');
    expect(reviewSvc?.inputSchema).toBeDefined();
    expect(reviewSvc?.outputExample).toBeDefined();
  });

  it('serves /llms-full.txt and /.well-known/mcp.json with complete catalog & client snippets', async () => {
    const { server, baseUrl } = await startServer(createDiscoveryApp());
    servers.push(server);

    const fullRes = await fetch(`${baseUrl}/llms-full.txt`);
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get('content-type')).toContain('text/plain');
    const fullText = await fullRes.text();
    expect(fullText).toContain('AiScale Agent Services — Full Technical Reference');
    expect(fullText).toContain('@x402/fetch');
    expect(fullText).toContain('x402HttpxClient');
    expect(fullText).toContain('agent-services-platform');
    for (const svc of SERVICE_DEFINITIONS) {
      expect(fullText).toContain(`${svc.method} ${svc.endpoint}`);
    }

    const mcpRes = await fetch(`${baseUrl}/.well-known/mcp.json`);
    expect(mcpRes.status).toBe(200);
    const mcpCard = (await mcpRes.json()) as {
      transport: { type: string; endpoint: string };
      transports: Array<{ type: string }>;
      tools: Array<{ name: string }>;
      prompts: Array<{ name: string }>;
    };
    expect(mcpCard.transport.type).toBe('streamable-http');
    expect(mcpCard.transport.endpoint).toContain('/mcp');
    expect(mcpCard.transports.some((t) => t.type === 'stdio')).toBe(true);
    expect(mcpCard.tools.length).toBeGreaterThanOrEqual(14);
    expect(mcpCard.prompts.length).toBeGreaterThanOrEqual(4);
  });
});

describe('x402 preflight validator helpers', () => {
  it('builds concrete validation targets for every route in routeConfigs', () => {
    const targets = buildValidationTargets();
    expect(targets).toHaveLength(Object.keys(routeConfigs).length);
    for (const t of targets) {
      expect(t.concretePath).not.toContain(':');
    }
  });

  it('validates HTTP 402 PAYMENT-REQUIRED headers with extensions.bazaar and rejects 200/502 or missing bazaar', () => {
    const validPayload = {
      x402Version: 2,
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:8453',
          amount: '5000',
          payTo: '0x1234567890abcdef1234567890abcdef12345678',
          asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        },
      ],
      extensions: {
        bazaar: {
          info: { input: { type: 'http', method: 'GET' } },
          schema: { type: 'object' },
        },
      },
    };
    const encodedValid = Buffer.from(JSON.stringify(validPayload)).toString('base64');

    const okResult = validatePaymentChallenge(402, encodedValid);
    expect(okResult.ok).toBe(true);
    expect(okResult.hasBazaarExtension).toBe(true);
    expect(okResult.amount).toBe('5000');

    // Non-402 status (e.g. Superstables intermittent 200 / 502) must fail
    expect(validatePaymentChallenge(200, encodedValid).ok).toBe(false);
    expect(validatePaymentChallenge(502, null).ok).toBe(false);

    // Missing extensions.bazaar must fail
    const noBazaar = Buffer.from(
      JSON.stringify({ ...validPayload, extensions: {} })
    ).toString('base64');
    const noBazaarRes = validatePaymentChallenge(402, noBazaar);
    expect(noBazaarRes.ok).toBe(false);
    expect(noBazaarRes.hasBazaarExtension).toBe(false);
  });
});
