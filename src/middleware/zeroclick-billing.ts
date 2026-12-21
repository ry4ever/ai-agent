import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { ZodSchema } from 'zod';
import type {
  SellerClient,
  SyncUsageItem,
  ZeroClickContext,
} from '@zeroclickai/sellers' with { 'resolution-mode': 'import' };
import {
  ZEROCLICK_DEFAULT_SIGNING_SECRET_KID,
  ZEROCLICK_ROUTES,
  priceUsdForSpec,
  type ZeroClickRouteKey,
  type ZeroClickRouteSpec,
} from '../config/zeroclick';
import { validateBody } from './validate-body';
import { logger, paymentLogger } from './logger';
import {
  BUNDLE_DISCOUNT_APPLIED_HEADER,
  BUNDLE_DISCOUNT_REQUEST_HEADER,
  BUNDLE_DISCOUNT_STATUS_HEADER,
  RETENTION_CREDIT_REDEEMED_HEADER,
  RETENTION_CREDIT_REQUEST_HEADER,
  RETENTION_CREDIT_STATUS_HEADER,
  X402_DISCOUNT_HEADER,
  isBundleDiscountEligibleRoute,
  isTrialCreditEligibleRoute,
  markBundleDiscountConsumedSync,
  recordBundleDiscountRejection,
  recordRetentionRejection,
  resolveAgentIdentifier,
  verifyAndConsumeRetentionCredit,
  verifyBundleDiscountToken,
  type RetentionRequest,
} from './retention-triggers';
import { readCostBreakdown, type CostBreakdown } from '../utils/cost-tracker';
import { insertTransaction, upsertDailyRevenue } from '../db/queries';

/**
 * Express request augmented with the raw body buffer (captured by express.json's
 * `verify` callback before JSON parsing) and verified ZeroClick context.
 */
export interface ZeroClickRequest extends Request {
  rawBody?: Buffer;
  zeroClick?: ZeroClickContext;
}

type SellersModule = typeof import('@zeroclickai/sellers', {
  with: { 'resolution-mode': 'import' },
});

let _sellersModulePromise: Promise<SellersModule> | null = null;
let _sellerPromise: Promise<SellerClient | null> | null = null;

function loadSellersModule(): Promise<SellersModule> {
  if (!_sellersModulePromise) {
    // @zeroclickai/sellers is ESM-only; native dynamic import works under
    // Node16 module resolution even when this project compiles to CommonJS.
    _sellersModulePromise = import('@zeroclickai/sellers');
  }
  return _sellersModulePromise;
}

/**
 * Returns true if the required ZeroClick credentials are present in process.env.
 */
export function isZeroClickConfigured(): boolean {
  const signingSecret = process.env.ZEROCLICK_SIGNING_SECRET?.trim();
  const usageReadKey = process.env.ZEROCLICK_USAGE_READ_KEY?.trim();
  const usageWriteKey = process.env.ZEROCLICK_USAGE_WRITE_KEY?.trim();
  return Boolean(signingSecret && usageReadKey && usageWriteKey);
}

/**
 * Returns true when an incoming request carries ZeroClick's signature header.
 * ZeroClick strips inbound `zc-*` headers and signs every forwarded call
 * (including unpaid probes and paid retries) with `zc-signature`.
 */
export function isZeroClickRequest(req: Request): boolean {
  const sig = req.headers['zc-signature'];
  if (typeof sig === 'string') return sig.trim().length > 0;
  if (Array.isArray(sig)) return sig.some((v) => v.trim().length > 0);
  return false;
}

/**
 * Returns true when an incoming request carries an x402 payment header
 * (`payment-signature` for x402 v2, `x-payment` for x402 v1).
 */
export function hasX402PaymentHeader(req: Request): boolean {
  for (const name of ['payment-signature', 'x-payment'] as const) {
    const val = req.headers[name];
    if (typeof val === 'string' && val.trim().length > 0) return true;
    if (Array.isArray(val) && val.some((v) => v.trim().length > 0)) return true;
  }
  return false;
}

/**
 * Lazily initializes and caches the singleton ZeroClick SellerClient.
 * Returns null if credentials are not configured in the environment.
 */
export async function getZeroClickSeller(): Promise<SellerClient | null> {
  if (_sellerPromise) return _sellerPromise;

  if (!isZeroClickConfigured()) {
    return null;
  }

  _sellerPromise = (async () => {
    const { createSeller } = await loadSellersModule();
    const kid =
      process.env.ZEROCLICK_SIGNING_SECRET_KID?.trim() ||
      ZEROCLICK_DEFAULT_SIGNING_SECRET_KID;
    const signingSecret = process.env.ZEROCLICK_SIGNING_SECRET!.trim();
    const usageReadKey = process.env.ZEROCLICK_USAGE_READ_KEY!.trim();
    const usageWriteKey = process.env.ZEROCLICK_USAGE_WRITE_KEY!.trim();
    const agentifyKey = process.env.ZEROCLICK_AGENTIFY_KEY?.trim() || undefined;
    const rawAgentifyTimeout = Number.parseInt(process.env.ZEROCLICK_AGENTIFY_TIMEOUT_MS ?? '', 10);
    const agentifyTimeoutMs =
      Number.isFinite(rawAgentifyTimeout) && rawAgentifyTimeout > 0 ? rawAgentifyTimeout : 25_000;
    const apiBaseUrl = process.env.ZEROCLICK_API_BASE_URL?.trim();

    // Default to fail-closed ('deny') so allowance outages never trigger
    // unbillable LLM spend on expensive AI endpoints.
    const envPolicy = process.env.ZEROCLICK_ALLOWANCE_UNAVAILABLE?.trim();
    const allowanceUnavailable = envPolicy === 'allow' ? 'allow' : 'deny';

    const seller = createSeller({
      signingSecrets: { [kid]: signingSecret },
      usageReadKey,
      usageWriteKey,
      ...(agentifyKey ? { agentifyKey, agentifyTimeoutMs } : {}),
      allowanceUnavailable,
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      onAllowanceUnavailable: (err) => {
        logger.warn('ZeroClick allowance API unavailable', {
          code: err.code,
          context: err.context,
          policy: allowanceUnavailable,
        });
      },
    });

    logger.info('ZeroClick billing client initialized', { kid, allowanceUnavailable });
    return seller;
  })();

  try {
    return await _sellerPromise;
  } catch (err) {
    _sellerPromise = null;
    throw err;
  }
}

/**
 * Warm up the ZeroClick seller client at server startup.
 * Non-fatal when ZeroClick env vars are absent so x402-only dev/CI setups still boot.
 */
export async function initZeroClickBilling(): Promise<void> {
  if (!isZeroClickConfigured()) {
    logger.warn(
      'ZeroClick billing credentials not fully set (ZEROCLICK_SIGNING_SECRET, ZEROCLICK_USAGE_READ_KEY, ZEROCLICK_USAGE_WRITE_KEY) — ZeroClick rail disabled'
    );
    return;
  }
  await getZeroClickSeller();
}

/**
 * Resets the cached seller singleton. Intended for unit tests only.
 */
export function resetZeroClickSellerForTests(): void {
  _sellerPromise = null;
}

/**
 * Converts an Express Request into a Web-standard Request for `@zeroclickai/sellers`,
 * preserving exact method, originalUrl (path + query), headers, and raw body bytes
 * so HMAC-SHA256 verification matches the wire payload byte-for-byte.
 */
export function toWebRequest(req: ZeroClickRequest): globalThis.Request {
  const protocol = req.protocol || 'http';
  const host = req.get('host') || 'localhost';
  const url = `${protocol}://${host}${req.originalUrl}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    }
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  let body: RequestInit['body'];
  if (hasBody) {
    if (req.rawBody !== undefined) {
      body = new Uint8Array(req.rawBody);
    } else if (req.body !== undefined && req.body !== null) {
      if (Buffer.isBuffer(req.body)) {
        body = new Uint8Array(req.body);
      } else if (typeof req.body === 'string') {
        body = req.body;
      } else if (typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        body = JSON.stringify(req.body);
      }
    }
  }

  return new globalThis.Request(url, { method, headers, body });
}

async function sendWebResponse(res: Response, webRes: globalThis.Response): Promise<void> {
  res.status(webRes.status);
  webRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'content-length') return;
    res.setHeader(key, value);
  });
  const body = Buffer.from(await webRes.arrayBuffer());
  res.send(body);
}

export interface ZeroClickSettlementRecord {
  txHash: string;
  agentAddress: string;
  endpoint: string;
  amountUSDC: number;
  serviceSlug: string;
  costBreakdown: CostBreakdown | null;
}

function recordZeroClickSettlement(
  req: ZeroClickRequest,
  spec: ZeroClickRouteSpec,
  context: ZeroClickContext,
  onSettled?: (record: ZeroClickSettlementRecord) => void
): void {
  const amountUSDC = priceUsdForSpec(spec);
  const costBreakdown = readCostBreakdown(req);
  const txHash = `zc:${context.zcRequestId}`.slice(0, 128);
  const agentAddress = (context.zcBuyerId ?? context.zcAgentId ?? 'zeroclick:anonymous')
    .toLowerCase()
    .slice(0, 128);

  const record: ZeroClickSettlementRecord = {
    txHash,
    agentAddress,
    endpoint: spec.endpointLabel,
    amountUSDC,
    serviceSlug: spec.serviceSlug,
    costBreakdown,
  };

  if (onSettled) {
    onSettled(record);
    return;
  }

  // Skip DB writes when DATABASE_URL is not configured (e.g. unit tests)
  if (!process.env.DATABASE_URL) return;

  void Promise.allSettled([
    insertTransaction({
      tx_hash: txHash,
      agent_address: agentAddress,
      service_endpoint: spec.endpointLabel,
      amount_usdc: amountUSDC,
      metadata: {
        settled_via: 'zeroclick',
        serviceSlug: spec.serviceSlug,
        zcRequestId: context.zcRequestId,
        zcAgentId: context.zcAgentId,
        zcBuyerId: context.zcBuyerId,
        method: req.method,
        path: req.path,
        estCostUSD: costBreakdown?.totalUSD ?? null,
        costBreakdown: costBreakdown?.entries ?? null,
      },
    }).then(() => {
      paymentLogger({
        txHash,
        agentAddress,
        endpoint: spec.endpointLabel,
        amountUSDC,
      });
    }),
    upsertDailyRevenue({
      service_endpoint: spec.endpointLabel,
      amount_usdc: amountUSDC,
      agent_address: agentAddress,
    }),
  ]).then((results) => {
    for (const r of results) {
      if (r.status === 'rejected') {
        logger.error('ZeroClick revenue DB write failed', {
          txHash,
          endpoint: spec.endpointLabel,
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
        });
      }
    }
  });
}

/**
 * Hooks `res.writeHead` so that once the downstream route handler produces a
 * successful 2xx response, the validated `zc-usage` header (built via
 * `seller.withUsage`) is stamped onto the response before headers flush, and
 * revenue + LLM cost are logged for profitability tracking.
 * Non-2xx responses (400 validation errors, 403 SSRF, 500/502/503 failures)
 * are NOT stamped so buyers are never billed for unserved work.
 */
function attachSyncUsageHeader(
  req: ZeroClickRequest,
  res: Response,
  seller: SellerClient,
  spec: ZeroClickRouteSpec,
  context: ZeroClickContext,
  usage: ReadonlyArray<SyncUsageItem>,
  onSettled?: (record: ZeroClickSettlementRecord) => void
): void {
  const originalWriteHead = res.writeHead.bind(res);
  let stamped = false;

  res.writeHead = function (
    this: Response,
    statusCode: number,
    ...args: unknown[]
  ) {
    if (!stamped && statusCode >= 200 && statusCode < 300 && !res.headersSent) {
      stamped = true;
      const responseWithUsage = seller.withUsage(
        new globalThis.Response(null, { status: 200 }),
        usage
      );
      const headerValue = responseWithUsage.headers.get('zc-usage');
      if (headerValue) {
        res.setHeader('zc-usage', headerValue);
      }
      recordZeroClickSettlement(req, spec, context, onSettled);
    }
    return (originalWriteHead as (...a: unknown[]) => Response)(statusCode, ...args);
  } as typeof res.writeHead;
}

export interface ZeroClickGuardOptions {
  /** Optional injected seller client (for unit tests). */
  seller?: SellerClient | null;
  /** Optional hook invoked when a 2xx ZeroClick response settles (for unit tests). */
  onSettled?: (record: ZeroClickSettlementRecord) => void;
}

/**
 * Creates an Express middleware that runs ZeroClick's billing guard before
 * downstream work and synchronously reports actual usage via `zc-usage` on
 * 2xx responses.
 */
export function createZeroClickGuard(
  spec: ZeroClickRouteSpec,
  options?: ZeroClickGuardOptions
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const seller =
        options && 'seller' in options
          ? options.seller
          : await getZeroClickSeller();

      if (!seller) {
        logger.error('ZeroClick request received but billing credentials are not configured', {
          path: req.path,
          serviceSlug: spec.serviceSlug,
        });
        res.status(503).json({ error: 'ZeroClick billing is not configured' });
        return;
      }

      const webRequest = toWebRequest(req as ZeroClickRequest);
      const decision = await seller.guard(webRequest, {
        serviceSlug: spec.serviceSlug,
        usage: [{ meterSlug: spec.meterSlug, quantity: spec.quantity }],
      });

      if (decision.action === 'deny') {
        logger.info('ZeroClick guard denied request', {
          path: req.path,
          serviceSlug: spec.serviceSlug,
          reason: decision.reason,
          status: decision.response.status,
        });
        await sendWebResponse(res, decision.response);
        return;
      }

      (req as ZeroClickRequest).zeroClick = decision.context;

      attachSyncUsageHeader(
        req as ZeroClickRequest,
        res,
        seller,
        spec,
        decision.context,
        [
          {
            serviceSlug: spec.serviceSlug,
            meterSlug: spec.meterSlug,
            quantity: spec.quantity,
          },
        ],
        options?.onSettled
      );

      next();
    })().catch((err: unknown) => {
      logger.error('ZeroClick billing guard failed', {
        path: req.path,
        serviceSlug: spec.serviceSlug,
        err: err instanceof Error ? err.message : String(err),
      });
      next(err);
    });
  };
}

/**
 * Dual-rail billing middleware for a billable route:
 * - Requests carrying `zc-signature` go through ZeroClick's billing guard first
 *   (so invalid signatures return 401 and unpaid/pricing probes return 402
 *   before body validation), then optional body validation, then the handler,
 *   with `zc-usage` stamped only on 2xx responses.
 * - Unpaid x402 requests (no `payment-signature` / `x-payment` header) hit the
 *   x402 paywall first so CDP Bazaar crawlers, `/v2/x402/validate`, and client
 *   discovery probes sending empty POST bodies receive HTTP 402 with
 *   `PAYMENT-REQUIRED` metadata instead of 400.
 * - Paid x402 requests (carrying `payment-signature` or `x-payment`) run
 *   optional body validation before the x402 paywall so malformed bodies return
 *   400 immediately without triggering a facilitator verify/settle round-trip.
 */
export function createBillingMiddleware(
  routeKey: ZeroClickRouteKey,
  x402Paywall: RequestHandler,
  bodySchema?: ZodSchema,
  options?: ZeroClickGuardOptions
): RequestHandler {
  const spec = ZEROCLICK_ROUTES[routeKey];
  const zcGuard = createZeroClickGuard(spec, options);
  const bodyValidator = bodySchema ? validateBody(bodySchema) : null;
  const trialCreditEligible = isTrialCreditEligibleRoute(routeKey);
  const bundleDiscountEligible = isBundleDiscountEligibleRoute(routeKey);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (isZeroClickRequest(req)) {
      zcGuard(req, res, (guardErr?: unknown) => {
        if (guardErr) return next(guardErr);
        if (bodyValidator) {
          return bodyValidator(req, res, next);
        }
        return next();
      });
      return;
    }

    // First-time caller automated bundle-shift discount token handling
    // (`X-Bundle-Discount` header -> dynamic 25% off x402 settlement on bundles).
    // On 402 probes, validates without consuming; on paid 2xx settlements, consumes
    // the single-use nonce and stamps X-Bundle-Discount-Applied: true.
    const rawBundleDiscount = req.headers[BUNDLE_DISCOUNT_REQUEST_HEADER];
    const bundleDiscountToken =
      typeof rawBundleDiscount === 'string'
        ? rawBundleDiscount.trim()
        : Array.isArray(rawBundleDiscount)
          ? rawBundleDiscount[0]?.trim() ?? ''
          : '';

    const proceedToX402Flow = (): void => {
      // Returning-agent single-use trial credit redemption (eligible low-COGS data routes only).
      // Validates POST body BEFORE consuming the token so malformed 400s never burn a credit.
      const rawCredit = req.headers[RETENTION_CREDIT_REQUEST_HEADER];
      const creditToken =
        typeof rawCredit === 'string'
          ? rawCredit.trim()
          : Array.isArray(rawCredit)
            ? rawCredit[0]?.trim() ?? ''
            : '';

      if (creditToken && !hasX402PaymentHeader(req)) {
        if (!trialCreditEligible) {
          recordRetentionRejection({
            agentId: resolveAgentIdentifier(req),
            reason: 'route_not_eligible',
            targetEndpoint: spec.endpointLabel,
          });
          res.setHeader(RETENTION_CREDIT_STATUS_HEADER, 'route_not_eligible');
        } else {
          const tryConsumeCredit = (): void => {
            void verifyAndConsumeRetentionCredit(creditToken, {
              expectedAgentId: resolveAgentIdentifier(req),
              routeKey,
            })
              .then((verification) => {
                if (verification.valid) {
                  const r = req as RetentionRequest;
                  r.retentionCreditRedeemed = true;
                  r.retentionCreditAgent = verification.agentId;
                  res.setHeader(RETENTION_CREDIT_REDEEMED_HEADER, 'true');
                  res.setHeader(RETENTION_CREDIT_STATUS_HEADER, 'redeemed');
                  logger.info('Returning-agent retention trial credit redeemed', {
                    routeKey,
                    agentId: verification.agentId,
                    nonce: verification.nonce,
                    variant: verification.variant,
                    entryEndpoint: verification.entryEndpoint,
                  });
                  next();
                  return;
                }

                res.setHeader(RETENTION_CREDIT_STATUS_HEADER, verification.reason);
                x402Paywall(req, res, next);
              })
              .catch(next);
          };

          if (bodyValidator) {
            bodyValidator(req, res, (valErr?: unknown) => {
              if (valErr) return next(valErr);
              tryConsumeCredit();
            });
          } else {
            tryConsumeCredit();
          }
          return;
        }
      }

      if (bodyValidator && hasX402PaymentHeader(req)) {
        bodyValidator(req, res, (valErr?: unknown) => {
          if (valErr) return next(valErr);
          return x402Paywall(req, res, next);
        });
        return;
      }

      x402Paywall(req, res, (paywallErr?: unknown) => {
        if (paywallErr) return next(paywallErr);
        if (bodyValidator) {
          return bodyValidator(req, res, next);
        }
        return next();
      });
    };

    if (bundleDiscountToken) {
      if (!bundleDiscountEligible) {
        recordBundleDiscountRejection({
          agentId: resolveAgentIdentifier(req),
          reason: 'route_not_eligible',
          targetEndpoint: spec.endpointLabel,
        });
        res.setHeader(BUNDLE_DISCOUNT_STATUS_HEADER, 'route_not_eligible');
        proceedToX402Flow();
        return;
      }

      void verifyBundleDiscountToken(bundleDiscountToken, {
        expectedAgentId: resolveAgentIdentifier(req),
        routeKey,
      })
        .then((check) => {
          if (!check.valid) {
            recordBundleDiscountRejection({
              agentId: check.agentId ?? resolveAgentIdentifier(req),
              reason: check.reason,
              targetEndpoint: spec.endpointLabel,
              entryEndpoint: check.entryEndpoint,
            });
            res.setHeader(BUNDLE_DISCOUNT_STATUS_HEADER, check.reason);
            proceedToX402Flow();
            return;
          }

          if (!hasX402PaymentHeader(req)) {
            res.setHeader(BUNDLE_DISCOUNT_STATUS_HEADER, 'eligible');
            res.setHeader(
              X402_DISCOUNT_HEADER,
              `bundle-shift-eligible=1; discount-pct=${check.discountPct}; list-usdc=${check.listPriceUsd}; discounted-usdc=${check.discountedPriceUsd}`
            );
            proceedToX402Flow();
            return;
          }

          // Paid retry with valid bundle discount token: consume the single-use
          // nonce ONLY once the bundle request succeeds with a 2xx response.
          const originalWriteHead = res.writeHead.bind(res);
          let consumed = false;
          res.writeHead = function (this: Response, statusCode: number, ...args: unknown[]) {
            if (!consumed && statusCode >= 200 && statusCode < 300 && !res.headersSent) {
              consumed = true;
              const ok = markBundleDiscountConsumedSync({
                agentId: check.agentId,
                nonce: check.nonce,
                exp: check.exp,
                entryEndpoint: check.entryEndpoint,
                routeKey,
                savingsUsd: check.savingsUsd,
              });
              if (ok) {
                res.setHeader(BUNDLE_DISCOUNT_APPLIED_HEADER, 'true');
                res.setHeader(BUNDLE_DISCOUNT_STATUS_HEADER, 'redeemed');
                res.setHeader(
                  X402_DISCOUNT_HEADER,
                  `bundle-discount-redeemed=1; discount-pct=${check.discountPct}; list-usdc=${check.listPriceUsd}; paid-usdc=${check.discountedPriceUsd}`
                );
                logger.info('First-time caller bundle-shift discount redeemed', {
                  routeKey,
                  agentId: check.agentId,
                  nonce: check.nonce,
                  discountPct: check.discountPct,
                  entryEndpoint: check.entryEndpoint,
                  paidUsd: check.discountedPriceUsd,
                });
              }
            }
            return (originalWriteHead as (...a: unknown[]) => Response)(statusCode, ...args);
          } as typeof res.writeHead;

          proceedToX402Flow();
        })
        .catch(next);
      return;
    }

    proceedToX402Flow();
  };
}
