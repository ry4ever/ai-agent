import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import http from 'http';
import express from 'express';
import { landingHandler } from '../src/discovery/landing';
import { llmsHandler, buildLlmsTxt } from '../src/discovery/llms';
import { registryHandler } from '../src/discovery/registry';
import { agentCardHandler } from '../src/discovery/agent-card';
import { openapiHandler } from '../src/discovery/openapi';
import {
  ZEROCLICK_AGENT_CALLOUT,
  ZEROCLICK_BADGE_DARK,
  ZEROCLICK_HEAD_TAGS,
  ZEROCLICK_LINK_HEADER,
  zeroClickLinkHeader,
  zeroClickMarkdownNegotiation,
} from '../src/middleware/zeroclick-site';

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

describe('ZeroClick website integration', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await closeServer(servers.pop()!);
    }
  });

  function createSiteApp() {
    const app = express();
    app.use(zeroClickLinkHeader);
    app.use(zeroClickMarkdownNegotiation);
    app.get('/', landingHandler);
    app.get('/llms.txt', llmsHandler);
    app.get('/.well-known/agent-services', registryHandler);
    app.get('/.well-known/x402', registryHandler);
    app.get('/.well-known/agent.json', agentCardHandler);
    app.get('/.well-known/agent-card.json', agentCardHandler);
    app.get('/openapi.json', openapiHandler);
    app.get('/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/api/v1/company/:domain', (req, res) => res.json({ domain: req.params.domain }));
    return app;
  }

  it('embeds exact ZeroClick head tags, agent callout, dark badge, and Link header on GET /', async () => {
    const { server, baseUrl } = await startServer(createSiteApp());
    servers.push(server);

    const res = await fetch(`${baseUrl}/`, {
      headers: { accept: 'text/html,application/xhtml+xml' },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('link')).toBe(ZEROCLICK_LINK_HEADER);
    expect(res.headers.get('vary')?.toLowerCase()).toContain('accept');

    const html = await res.text();
    const headClose = html.indexOf('</head>');
    const bodyOpen = html.indexOf('<body>');
    const navOpen = html.indexOf('<nav>');
    const footerOpen = html.indexOf('<footer>');
    const footerClose = html.indexOf('</footer>');

    // Head tags inside <head>
    const headIdx = html.indexOf(ZEROCLICK_HEAD_TAGS);
    expect(headIdx).toBeGreaterThan(-1);
    expect(headIdx).toBeLessThan(headClose);

    // Agent callout right after <body> (before <nav>)
    const calloutIdx = html.indexOf(ZEROCLICK_AGENT_CALLOUT);
    expect(calloutIdx).toBeGreaterThan(bodyOpen);
    expect(calloutIdx).toBeLessThan(navOpen);

    // Dark badge inside <footer>
    const badgeIdx = html.indexOf(ZEROCLICK_BADGE_DARK);
    expect(badgeIdx).toBeGreaterThan(footerOpen);
    expect(badgeIdx).toBeLessThan(footerClose);
  });

  it('answers Accept: text/markdown on GET / with llms.txt and Vary: Accept', async () => {
    const { server, baseUrl } = await startServer(createSiteApp());
    servers.push(server);

    const res = await fetch(`${baseUrl}/`, {
      headers: { accept: 'text/markdown' },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(res.headers.get('vary')?.toLowerCase()).toContain('accept');
    expect(res.headers.get('link')).toBe(ZEROCLICK_LINK_HEADER);

    const body = await res.text();
    expect(body).toBe(buildLlmsTxt());
    expect(body).toContain('## Agentic commerce');
    expect(body).toContain('https://pay.agents.aiscale.pro/llms.txt?src=llms-txt');
    expect(body).toContain('https://pay.agents.aiscale.pro/llms-full.txt?src=llms-txt');
    expect(body).toContain('https://pay.agents.aiscale.pro/manifest.json?src=llms-txt');
  });

  it('prefers markdown when text/markdown precedes text/html, and HTML when text/html precedes text/markdown', async () => {
    const { server, baseUrl } = await startServer(createSiteApp());
    servers.push(server);

    const mdFirst = await fetch(`${baseUrl}/`, {
      headers: { accept: 'text/markdown, text/html' },
    });
    expect(mdFirst.headers.get('content-type')).toContain('text/markdown');

    const htmlFirst = await fetch(`${baseUrl}/`, {
      headers: { accept: 'text/html, text/markdown' },
    });
    expect(htmlFirst.headers.get('content-type')).toContain('text/html');
  });

  it('serves the Agentic commerce section near the top of GET /llms.txt', async () => {
    const { server, baseUrl } = await startServer(createSiteApp());
    servers.push(server);

    const res = await fetch(`${baseUrl}/llms.txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('link')).toBe(ZEROCLICK_LINK_HEADER);

    const body = await res.text();
    const agenticIdx = body.indexOf('## Agentic commerce');
    const discoveryIdx = body.indexOf('## Discovery');
    expect(agenticIdx).toBeGreaterThan(-1);
    expect(agenticIdx).toBeLessThan(discoveryIdx);
  });

  it('does not hijack API or health endpoints when Accept: text/markdown is sent', async () => {
    const { server, baseUrl } = await startServer(createSiteApp());
    servers.push(server);

    const apiRes = await fetch(`${baseUrl}/api/v1/company/stripe.com`, {
      headers: { accept: 'text/markdown, application/json' },
    });
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('content-type')).toContain('application/json');
    expect(await apiRes.json()).toEqual({ domain: 'stripe.com' });

    const healthRes = await fetch(`${baseUrl}/health`, {
      headers: { accept: 'text/markdown' },
    });
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok' });
  });

  it('publishes ZeroClick quick-start guides and signed usage metering examples on /.well-known/* and /openapi.json', async () => {
    const { server, baseUrl } = await startServer(createSiteApp());
    servers.push(server);

    // /.well-known/agent-services & /.well-known/x402
    for (const wkPath of ['/.well-known/agent-services', '/.well-known/x402']) {
      const res = await fetch(`${baseUrl}${wkPath}`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        billingRails: string[];
        zeroclick: {
          storefrontUrl: string;
          llmsTxtUrl: string;
          manifestUrl: string;
          signingProtocol: { inboundHeaders: string[]; outboundUsageHeader: string };
          quickStartSteps: string[];
          featuredSignedMeteringExamples: Array<{
            endpoint: string;
            serviceSlug: string;
            responseUsageHeader: string;
            curlExample: string;
          }>;
        };
        services: Array<{
          endpoint: string;
          zeroClick?: { serviceSlug: string; meterSlug: string; storefrontUrl: string };
        }>;
      };

      expect(data.billingRails).toEqual(['x402', 'zeroclick']);
      expect(data.zeroclick.storefrontUrl).toBe('https://pay.agents.aiscale.pro');
      expect(data.zeroclick.signingProtocol.inboundHeaders).toContain('zc-signature');
      expect(data.zeroclick.signingProtocol.outboundUsageHeader).toBe('zc-usage');
      expect(data.zeroclick.quickStartSteps.length).toBeGreaterThanOrEqual(3);

      const exampleEndpoints = data.zeroclick.featuredSignedMeteringExamples.map((e) => e.endpoint);
      expect(exampleEndpoints).toEqual(['/api/v1/research', '/api/v1/prospect', '/api/v1/company/:domain']);
      for (const ex of data.zeroclick.featuredSignedMeteringExamples) {
        expect(ex.curlExample).toContain('https://pay.agents.aiscale.pro');
        expect(ex.responseUsageHeader).toContain(ex.serviceSlug);
      }

      const researchSvc = data.services.find((s) => s.endpoint === '/api/v1/research');
      const prospectSvc = data.services.find((s) => s.endpoint === '/api/v1/prospect');
      const companySvc = data.services.find((s) => s.endpoint === '/api/v1/company/:domain');
      expect(researchSvc?.zeroClick?.serviceSlug).toBe('research-synthesis');
      expect(prospectSvc?.zeroClick?.serviceSlug).toBe('prospect-dossier');
      expect(companySvc?.zeroClick?.serviceSlug).toBe('company-profile');
    }

    // /.well-known/agent.json & /.well-known/agent-card.json
    for (const cardPath of ['/.well-known/agent.json', '/.well-known/agent-card.json']) {
      const res = await fetch(`${baseUrl}${cardPath}`);
      expect(res.status).toBe(200);
      const card = (await res.json()) as {
        security: string[];
        securitySchemes: Record<string, { name?: string }>;
        _zeroclick_quickstart: { storefrontUrl: string; featuredSignedMeteringExamples: unknown[] };
      };
      expect(card.security).toContain('zeroclick');
      expect(card.securitySchemes.zeroclick?.name).toBe('zc-signature');
      expect(card._zeroclick_quickstart.storefrontUrl).toBe('https://pay.agents.aiscale.pro');
      expect(card._zeroclick_quickstart.featuredSignedMeteringExamples).toHaveLength(3);
    }

    // /openapi.json
    const oaRes = await fetch(`${baseUrl}/openapi.json`);
    expect(oaRes.status).toBe(200);
    const spec = (await oaRes.json()) as {
      'x-zeroclick-storefront': { storefrontUrl: string };
      components: { securitySchemes: Record<string, { name?: string }> };
      paths: Record<string, Record<string, { 'x-zeroclick-service-slug'?: string; responses: Record<string, { headers?: Record<string, unknown> }> }>>;
    };
    expect(spec['x-zeroclick-storefront'].storefrontUrl).toBe('https://pay.agents.aiscale.pro');
    expect(spec.components.securitySchemes.zeroclick?.name).toBe('zc-signature');
    expect(spec.paths['/api/v1/research']?.post?.['x-zeroclick-service-slug']).toBe('research-synthesis');
    expect(spec.paths['/api/v1/prospect']?.post?.responses?.['200']?.headers?.['zc-usage']).toBeDefined();
  });

  it('documents ZeroClick SDK integration and signed usage metering examples in MCP README, root README, and /llms.txt', () => {
    const mcpReadme = fs.readFileSync(path.resolve(__dirname, '../src/mcp/README.md'), 'utf8');
    const rootReadme = fs.readFileSync(path.resolve(__dirname, '../README.md'), 'utf8');
    const llms = buildLlmsTxt();

    expect(mcpReadme).toContain('@zeroclickai/sellers');
    expect(mcpReadme).toContain('pay.agents.aiscale.pro');
    expect(mcpReadme).toContain('zc-usage');
    expect(mcpReadme).toContain('research-synthesis');
    expect(mcpReadme).toContain('prospect-dossier');
    expect(mcpReadme).toContain('company-profile');

    expect(rootReadme).toContain('pay.agents.aiscale.pro');
    expect(rootReadme).toContain('zc-usage');
    expect(rootReadme).toContain('@zeroclickai/sellers');

    expect(llms).toContain('research-synthesis');
    expect(llms).toContain('prospect-dossier');
    expect(llms).toContain('company-profile');
  });
});
