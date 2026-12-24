import 'dotenv/config';
import express from 'express';
import { Server } from 'http';
import cors from 'cors';
import helmet from 'helmet';
import { requestLogger, logger } from './middleware/logger';
import {
  nextRecommendedToolsHeader,
  NEXT_RECOMMENDED_TOOLS_HEADER,
} from './middleware/next-recommended-tools';
import {
  retentionTriggersHeader,
  RETENTION_OFFER_HEADER,
  RETENTION_CREDIT_TOKEN_HEADER,
  RETENTION_CREDIT_REDEEMED_HEADER,
  RETENTION_CREDIT_STATUS_HEADER,
  RETENTION_EXPERIMENT_HEADER,
  X402_DISCOUNT_HEADER,
  BUNDLE_DISCOUNT_TOKEN_HEADER,
  BUNDLE_DISCOUNT_APPLIED_HEADER,
  BUNDLE_DISCOUNT_STATUS_HEADER,
} from './middleware/retention-triggers';
import { initRateLimiter, rateLimitByAgent } from './middleware/rate-limiter';
import { enforceHttps } from './middleware/https-redirect';
import { getPaywall, warmPaywall } from './middleware/x402-paywall';
import {
  createBillingMiddleware,
  initZeroClickBilling,
  type ZeroClickRequest,
} from './middleware/zeroclick-billing';
import {
  zeroClickAgentify,
  zeroClickLinkHeader,
  zeroClickMarkdownNegotiation,
  zeroClickPageViews,
} from './middleware/zeroclick-site';
import { initWallet } from './payments/wallet';
import { runMigrations, closePool } from './db/queries';
import { closeRedis } from './utils/redis';

// Route handlers
import { sentimentHandler } from './services/data-api/sentiment';
import { companyHandler } from './services/data-api/company';
import { enrichHandler } from './services/data-api/enrich';
import { newsHandler } from './services/data-api/news';
import { extractHandler } from './services/data-api/extract';
import { tickerBriefHandler } from './services/data-api/ticker-brief';
import { prospectHandler, ProspectRequestSchema } from './services/data-api/prospect';
import { competitorHandler, CompetitorRequestSchema } from './services/data-api/competitor';
import {
  prospectEnrichBundleHandler,
  ProspectEnrichBundleRequestSchema,
  reconBundleHandler,
  ReconBundleRequestSchema,
} from './services/data-api/bundle';
import { contractAnalyzerHandler } from './services/sub-agents/contract-analyzer';
import { codeReviewerHandler } from './services/sub-agents/code-reviewer';
import { researchSynthHandler } from './services/sub-agents/research-synth';
import { registryHandler } from './discovery/registry';
import { agentCardHandler } from './discovery/agent-card';
import { healthHandler } from './discovery/health';
import { statsHandler } from './discovery/stats';
import { transactionsHandler } from './discovery/transactions';
import { landingHandler } from './discovery/landing';
import { robotsHandler } from './discovery/robots';
import { llmsHandler, llmsFullHandler } from './discovery/llms';
import { openapiHandler } from './discovery/openapi';
import { mcpCardHandler } from './discovery/mcp-card';
import { requireAdmin } from './middleware/admin-auth';
import { createAdminRouter } from './admin/routes';
import { methodNotAllowedHandler } from './middleware/method-not-allowed';
import { mcpHttpHandler } from './mcp/http-server';
import { ExtractRequestSchema } from './services/data-api/extract';
import { ContractRequestSchema } from './services/sub-agents/contract-analyzer';
import { CodeReviewRequestSchema } from './services/sub-agents/code-reviewer';
import { ResearchRequestSchema } from './services/sub-agents/research-synth';

const app = express();
const PORT = parseInt(process.env.PORT ?? '3000', 10);

// Trust proxy so req.ip and req.protocol reflect the real client behind Railway / load balancers
app.set('trust proxy', 1);

// Enforce HTTPS in production (301 for GET/HEAD, 308 for POST/etc.; skips /health and localhost)
app.use(enforceHttps);

// --- Core middleware ---
// Helmet with CSP permitting inline-styled landing + paywall pages and ZeroClick storefront assets
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.zeroclick.io'],
      connectSrc: ["'self'", 'https://api.zeroclick.io'],
      frameSrc: ["'self'", 'https://pay.agents.aiscale.pro'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https://pay.agents.aiscale.pro'],
    },
  },
}));
// CORS: honour ALLOWED_ORIGINS (comma-separated) when set, else fall back to '*'.
// In production the fallback logs a warning so operators know to lock it down.
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
if (allowedOrigins.length === 0 && process.env.NODE_ENV === 'production') {
  logger.warn('ALLOWED_ORIGINS is unset in production — CORS is open to all origins');
}
app.use(
  cors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : '*',
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    exposedHeaders: [
      NEXT_RECOMMENDED_TOOLS_HEADER,
      RETENTION_OFFER_HEADER,
      RETENTION_CREDIT_TOKEN_HEADER,
      RETENTION_CREDIT_REDEEMED_HEADER,
      RETENTION_CREDIT_STATUS_HEADER,
      RETENTION_EXPERIMENT_HEADER,
      X402_DISCOUNT_HEADER,
      BUNDLE_DISCOUNT_TOKEN_HEADER,
      BUNDLE_DISCOUNT_APPLIED_HEADER,
      BUNDLE_DISCOUNT_STATUS_HEADER,
      'X-Cache',
      'X-Cache-Latency-Ms',
      'X-Data-Provider',
      'X-Response-Time-Ms',
      'Server-Timing',
      'PAYMENT-REQUIRED',
      'PAYMENT-RESPONSE',
    ],
  })
);
// 1mb comfortably exceeds the largest paid-endpoint zod schema (~500kb) while
// shrinking the unpaid-rejection payload budget by 10x.
// Preserve exact raw body bytes so ZeroClick's HMAC-SHA256 signature check
// hashes the wire payload rather than re-serialized JSON.
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      (req as ZeroClickRequest).rawBody = buf;
    },
  })
);
app.use(requestLogger);
app.use(nextRecommendedToolsHeader);
app.use(retentionTriggersHeader);
app.use(rateLimitByAgent);
app.use(zeroClickLinkHeader);
// ZeroClick Page Views wraps Agentify on the outside so both browser HTML views
// and Agentify markdown views (with x-zcj-id journey stitching) are reported.
app.use(zeroClickPageViews);
app.use(zeroClickAgentify);
app.use(zeroClickMarkdownNegotiation);

// --- Discovery / utility (no paywall) ---
app.get('/', landingHandler);
app.get('/health', healthHandler);
app.get('/stats', requireAdmin, statsHandler);
app.get('/stats/transactions', requireAdmin, transactionsHandler);
app.use('/admin', createAdminRouter());
app.get('/.well-known/agent-services', registryHandler);
app.get('/.well-known/agent.json', agentCardHandler);
app.get('/.well-known/agent-card.json', agentCardHandler);
// x402 standard discovery URLs (crawlers probe both /.well-known/x402 and /.well-known/x402.json).
// Same payload as /.well-known/agent-services — one source of truth.
app.get('/.well-known/x402', registryHandler);
app.get('/.well-known/x402.json', registryHandler);
// MCP discovery card (Streamable HTTP + stdio manifest for directories & agent frameworks).
app.get('/.well-known/mcp.json', mcpCardHandler);
app.get('/.well-known/mcp/server-card.json', mcpCardHandler);
// Compliant-crawler discovery (OpenAPI, llms.txt, llms-full.txt, robots.txt, /docs).
app.get('/openapi.json', openapiHandler);
app.get('/llms.txt', llmsHandler);
app.get('/llms-full.txt', llmsFullHandler);
app.get('/robots.txt', robotsHandler);
app.get('/docs', (_req, res) => res.redirect(302, '/llms-full.txt'));

// --- MCP Streamable HTTP endpoint ---
// Smithery and remote MCP clients connect here. Tool calls route to the
// paywalled API endpoints internally — payment is handled per-call.
app.post('/mcp', mcpHttpHandler());
app.get('/mcp', mcpHttpHandler()); // SSE stream for server-initiated notifications
app.delete('/mcp', mcpHttpHandler()); // session termination

// --- Billable Routes (ZeroClick + x402 dual-rail) ---
// Requests carrying `zc-signature` go through ZeroClick's billing guard and
// report synchronous usage via `zc-usage` on 2xx responses.
// Direct / MCP requests without `zc-signature` use the x402 paywall.

function mountPaywalledRoutes(): void {
  const paywall = getPaywall();

  // x402 revenue is recorded by the resource server's AfterSettleHook
  // (see src/middleware/x402-paywall.ts), and ZeroClick usage is stamped
  // synchronously on 2xx responses by createBillingMiddleware.

  // Data API
  app.get(
    '/api/v1/sentiment/:ticker',
    createBillingMiddleware('GET /api/v1/sentiment/:ticker', paywall),
    sentimentHandler
  );
  app.get(
    '/api/v1/company/:domain',
    createBillingMiddleware('GET /api/v1/company/:domain', paywall),
    companyHandler
  );
  app.get(
    '/api/v1/enrich/email/:email',
    createBillingMiddleware('GET /api/v1/enrich/email/:email', paywall),
    enrichHandler
  );
  app.get(
    '/api/v1/news/summary',
    createBillingMiddleware('GET /api/v1/news/summary', paywall),
    newsHandler
  );
  // POST routes: unpaid x402 probes (no payment-signature / x-payment header)
  // hit the paywall first so CDP Bazaar crawlers get 402; paid x402 requests
  // validate body before the paywall (avoiding a facilitator round-trip on 400);
  // ZeroClick requests run the billing guard first so probes/denials return
  // 401/402, then validate body and never stamp zc-usage on 400s.
  app.post(
    '/api/v1/extract',
    createBillingMiddleware('POST /api/v1/extract', paywall, ExtractRequestSchema),
    extractHandler
  );
  app.get(
    '/api/v1/ticker-brief/:ticker',
    createBillingMiddleware('GET /api/v1/ticker-brief/:ticker', paywall),
    tickerBriefHandler
  );
  app.post(
    '/api/v1/prospect',
    createBillingMiddleware('POST /api/v1/prospect', paywall, ProspectRequestSchema),
    prospectHandler
  );
  app.post(
    '/api/v1/competitor',
    createBillingMiddleware('POST /api/v1/competitor', paywall, CompetitorRequestSchema),
    competitorHandler
  );
  app.post(
    '/api/v1/bundle/prospect-enrich',
    createBillingMiddleware(
      'POST /api/v1/bundle/prospect-enrich',
      paywall,
      ProspectEnrichBundleRequestSchema
    ),
    prospectEnrichBundleHandler
  );
  app.post(
    '/api/v1/bundle/recon',
    createBillingMiddleware('POST /api/v1/bundle/recon', paywall, ReconBundleRequestSchema),
    reconBundleHandler
  );

  // Sub-agent services
  app.post(
    '/api/v1/analyze/contract',
    createBillingMiddleware('POST /api/v1/analyze/contract', paywall, ContractRequestSchema),
    contractAnalyzerHandler
  );
  app.post(
    '/api/v1/review/code',
    createBillingMiddleware('POST /api/v1/review/code', paywall, CodeReviewRequestSchema),
    codeReviewerHandler
  );
  app.post(
    '/api/v1/research',
    createBillingMiddleware('POST /api/v1/research', paywall, ResearchRequestSchema),
    researchSynthHandler
  );
}

// --- Startup ---
let server: Server | null = null;

async function start(): Promise<void> {
  try {
    logger.info('Starting Agent Services Platform...');

    // Pre-flight: critical env vars.
    // Without WALLET_ADDRESS, every paywalled route advertises an empty payTo
    // (getPayTo in x402-bazaar-config) and cannot route x402 payments — a silent
    // failure best caught at boot rather than as malformed 402s in production.
    const missing: string[] = [];
    if (!process.env.DATABASE_URL) missing.push('DATABASE_URL');
    if (!process.env.WALLET_ADDRESS) missing.push('WALLET_ADDRESS');

    if (missing.length > 0) {
      const hints: Record<string, string> = {
        DATABASE_URL: 'Add a PostgreSQL service on Railway and ensure DATABASE_URL is set.',
        WALLET_ADDRESS: 'Set WALLET_ADDRESS to the USDC (Base) address that should receive x402 payments.',
      };
      const detail = missing.map((m) => `  • ${m}: ${hints[m] ?? ''}`).join('\n');
      const msg = `Missing required environment variables:\n${detail}`;
      logger.error('Configuration error', { missing, detail: msg });
      console.error(`[FATAL] ${msg}`);
      process.exit(1);
    }

    // Run DB migrations
    await runMigrations();
    logger.info('Database migrations complete');

    // Initialize wallet management
    await initWallet();

    // Initialize rate limiter
    initRateLimiter();

    // Initialize ZeroClick billing client (optional if env vars are unset)
    await initZeroClickBilling();

    // Mount all billable routes (ZeroClick + x402)
    mountPaywalledRoutes();

    // Eagerly sync x402 resource server with CDP facilitator before listening so
    // cold-start unpaid probes reliably return HTTP 402 instead of transient 502s.
    await warmPaywall();

    // 405 for wrong-method requests on known paid routes (so an indexer
    // probing `POST /api/v1/news/summary` on our GET-only endpoint gets
    // `Allow: GET` instead of a bare 404). Must come after mountPaywalledRoutes().
    app.use(methodNotAllowedHandler);

    // Error handler must be registered AFTER all routes to catch their errors
    app.use(
      (
        err: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        logger.error('Unhandled error', { err: err.message, stack: err.stack });
        res.status(500).json({ error: 'Internal server error' });
      }
    );

    server = app.listen(PORT, () => {
      logger.info(`Server listening on port ${PORT}`, {
        network: process.env.NETWORK ?? 'base-sepolia',
        wallet: process.env.WALLET_ADDRESS ?? 'NOT SET',
        env: process.env.NODE_ENV ?? 'development',
      });
    });
  } catch (err) {
    // Extract a human-readable message — winston swallows Error.message
    // when passed as a nested { err } property, and pg AggregateError has
    // an empty .message with the real info in .code, so flatten everything.
    const errMsg = err instanceof Error
      ? (err.message || (err as NodeJS.ErrnoException).code || err.constructor.name)
      : String(err);
    const errStack = err instanceof Error ? err.stack : undefined;
    logger.error(`Startup failed: ${errMsg}`, { stack: errStack });
    console.error('[FATAL] Startup failed:', errMsg);
    if (errStack) console.error(errStack);
    process.exit(1);
  }
}

// --- Graceful shutdown ---
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received — shutting down gracefully`);

  // Stop accepting new connections and drain in-flight requests
  if (server) {
    await new Promise<void>((resolve) => {
      server!.close(() => resolve());
    });
    logger.info('HTTP server closed — all requests drained');
  }

  await Promise.all([closePool(), closeRedis()]);
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// --- Global crash handlers ---
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', { reason: String(reason) });
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { err: err.message, stack: err.stack });
  // Give the process a moment to flush logs, then exit — the container
  // orchestrator (Railway / Docker / k8s) will restart it.
  shutdown('uncaughtException');
});

start();
