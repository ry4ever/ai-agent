import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getRedisClient } from '../utils/redis';
import { logger } from './logger';
import type { ZeroClickRouteKey } from '../config/zeroclick';
import type { ZeroClickRequest } from './zeroclick-billing';

export const RETENTION_OFFER_HEADER = 'X-Retention-Offer';
export const RETENTION_CREDIT_TOKEN_HEADER = 'X-Retention-Credit-Token';
export const RETENTION_CREDIT_REQUEST_HEADER = 'x-retention-credit';
export const RETENTION_CREDIT_REDEEMED_HEADER = 'X-Retention-Credit-Redeemed';
export const RETENTION_CREDIT_STATUS_HEADER = 'X-Retention-Credit-Status';
export const X402_DISCOUNT_HEADER = 'X-X402-Discount';

export const RETENTION_CREDIT_TTL_SECONDS = 7 * 86_400; // 7 days
export const RETENTION_CREDIT_MAX_USD = 0.008;
const SESSION_TTL_SECONDS = 30 * 86_400; // 30 days
const MAX_LOCAL_SESSIONS = 10_000;
const MAX_USED_NONCES = 10_000;
const REDIS_RETENTION_TIMEOUT_MS = 40;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Low-COGS entry data endpoints eligible for returning-agent single-use trial
 * credit redemption (max $0.008 USDC). High-cost sub-agents are excluded to
 * protect gross margin while converting single-call evaluators into repeat callers.
 */
export const TRIAL_CREDIT_ELIGIBLE_ROUTES = new Set<ZeroClickRouteKey>([
  'GET /api/v1/sentiment/:ticker',
  'POST /api/v1/extract',
  'GET /api/v1/company/:domain',
  'GET /api/v1/news/summary',
  'GET /api/v1/enrich/email/:email',
]);

export interface RetentionRequest extends ZeroClickRequest {
  retentionCreditRedeemed?: boolean;
  retentionCreditAgent?: string;
}

interface CreditPayload {
  v: 1;
  sub: string;
  nonce: string;
  exp: number;
  maxUsd: number;
}

interface LocalSessionEntry {
  count: number;
  expiresAt: number;
}

// Per-process fallback secret if RETENTION_CREDIT_SECRET and ADMIN_API_KEY are unset
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

const localSessions = new Map<string, LocalSessionEntry>();
const usedCreditNonces = new Map<string, number>();

function getSigningSecret(): string {
  return (
    process.env.RETENTION_CREDIT_SECRET?.trim() ||
    process.env.ADMIN_API_KEY?.trim() ||
    EPHEMERAL_FALLBACK_SECRET
  );
}

function isRedisReady(redis: { status?: string }): boolean {
  return redis.status === undefined || redis.status === 'ready';
}

function withShortTimeout<T>(promise: Promise<T>, ms = REDIS_RETENTION_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Redis retention timeout after ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function pruneMapIfFull<K, V>(map: Map<K, V>, max: number): void {
  if (map.size < max) return;
  const oldestKey = map.keys().next().value;
  if (oldestKey !== undefined) map.delete(oldestKey);
}

/**
 * Resets in-memory retention session counters and consumed nonces (unit tests only).
 */
export function resetRetentionStateForTests(): void {
  localSessions.clear();
  usedCreditNonces.clear();
}

function signPayload(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
}

/**
 * Mints a single-use HMAC-SHA256 signed trial credit token bound to an agent ID
 * with a 7-day expiry, redeemable once on any eligible entry data endpoint.
 */
export function mintRetentionCreditToken(
  agentId: string,
  nowMs = Date.now()
): { token: string; expiresAt: string; nonce: string } {
  const normalizedAgent = agentId.toLowerCase().trim();
  const nonce = crypto.randomBytes(12).toString('hex');
  const exp = Math.floor(nowMs / 1000) + RETENTION_CREDIT_TTL_SECONDS;
  const payload: CreditPayload = {
    v: 1,
    sub: normalizedAgent,
    nonce,
    exp,
    maxUsd: RETENTION_CREDIT_MAX_USD,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encodedPayload);
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    nonce,
  };
}

/**
 * Verifies signature, expiry, optional agent binding, and atomically consumes
 * the token's single-use nonce (Redis NX + process-local guard).
 */
export async function verifyAndConsumeRetentionCredit(
  token: string,
  expectedAgentId?: string | null,
  nowMs = Date.now()
): Promise<{ valid: true; agentId: string; nonce: string } | { valid: false; reason: string }> {
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return { valid: false, reason: 'malformed_token' };
  }

  const encodedPayload = trimmed.slice(0, dotIdx);
  const providedSig = trimmed.slice(dotIdx + 1);
  const expectedSig = signPayload(encodedPayload);

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'invalid_signature' };
  }

  let payload: CreditPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as CreditPayload;
  } catch {
    return { valid: false, reason: 'invalid_payload' };
  }

  if (
    payload.v !== 1 ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof payload.nonce !== 'string' ||
    !payload.nonce ||
    typeof payload.exp !== 'number'
  ) {
    return { valid: false, reason: 'invalid_claims' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec >= payload.exp) {
    return { valid: false, reason: 'expired' };
  }

  const normalizedExpected = expectedAgentId?.toLowerCase().trim();
  if (
    normalizedExpected &&
    normalizedExpected !== ZERO_ADDRESS &&
    normalizedExpected !== payload.sub
  ) {
    return { valid: false, reason: 'agent_mismatch' };
  }

  // Local replay check
  const existingLocalExp = usedCreditNonces.get(payload.nonce);
  if (existingLocalExp !== undefined && existingLocalExp > nowMs) {
    return { valid: false, reason: 'already_used' };
  }

  // Cross-instance atomic single-use check via Redis SET NX EX
  const remainingTtlSec = Math.max(60, payload.exp - nowSec);
  const redis = getRedisClient();
  if (redis && isRedisReady(redis) && typeof redis.set === 'function') {
    try {
      const setRes = await withShortTimeout(
        redis.set(`retention:used:${payload.nonce}`, '1', 'EX', remainingTtlSec, 'NX')
      );
      if (setRes !== 'OK') {
        pruneMapIfFull(usedCreditNonces, MAX_USED_NONCES);
        usedCreditNonces.set(payload.nonce, payload.exp * 1000);
        return { valid: false, reason: 'already_used' };
      }
    } catch (err) {
      logger.warn('Redis retention credit nonce check failed, using local guard', { err });
    }
  }

  pruneMapIfFull(usedCreditNonces, MAX_USED_NONCES);
  usedCreditNonces.set(payload.nonce, payload.exp * 1000);

  return { valid: true, agentId: payload.sub, nonce: payload.nonce };
}

export function isTrialCreditEligibleRoute(routeKey: ZeroClickRouteKey): boolean {
  return TRIAL_CREDIT_ELIGIBLE_ROUTES.has(routeKey);
}

/**
 * Extracts a canonical agent identifier from ZeroClick context, x402 payment
 * authorization header, retention credit redemption, or `x-agent-address`.
 */
export function resolveAgentIdentifier(req: Request): string | null {
  const r = req as RetentionRequest;
  if (r.retentionCreditAgent) {
    return r.retentionCreditAgent.toLowerCase().trim();
  }

  if (r.zeroClick) {
    const zcId = r.zeroClick.zcBuyerId ?? r.zeroClick.zcAgentId;
    if (zcId && zcId.trim()) return zcId.toLowerCase().trim();
  }

  // Try extracting payer address from x402 payment header payload
  for (const headerName of ['payment-signature', 'x-payment'] as const) {
    const raw = req.headers[headerName];
    const headerVal = Array.isArray(raw) ? raw[0] : raw;
    if (typeof headerVal === 'string' && headerVal.trim().length > 0) {
      try {
        const decoded = JSON.parse(Buffer.from(headerVal.trim(), 'base64').toString('utf8')) as {
          payload?: { authorization?: { from?: string } };
        };
        const from = decoded?.payload?.authorization?.from;
        if (typeof from === 'string' && from.trim().length > 0) {
          return from.toLowerCase().trim();
        }
      } catch {
        // Non-JSON or opaque payment header — fall through to x-agent-address
      }
    }
  }

  const explicit = req.headers['x-agent-address'];
  const addr = Array.isArray(explicit) ? explicit[0] : explicit;
  if (typeof addr === 'string') {
    const normalized = addr.toLowerCase().trim();
    if (normalized && normalized !== ZERO_ADDRESS) {
      return normalized;
    }
  }

  return null;
}

function isPaidSessionRequest(req: Request): boolean {
  const r = req as RetentionRequest;
  if (r.zeroClick) return true;
  for (const name of ['payment-signature', 'x-payment'] as const) {
    const val = req.headers[name];
    if (typeof val === 'string' && val.trim().length > 0) return true;
    if (Array.isArray(val) && val.some((v) => v.trim().length > 0)) return true;
  }
  return false;
}

function incrementLocalSessionCount(agentId: string, nowMs = Date.now()): number {
  const existing = localSessions.get(agentId);
  const nextCount = existing && existing.expiresAt > nowMs ? existing.count + 1 : 1;
  if (localSessions.has(agentId)) localSessions.delete(agentId);
  else pruneMapIfFull(localSessions, MAX_LOCAL_SESSIONS);
  localSessions.set(agentId, {
    count: nextCount,
    expiresAt: nowMs + SESSION_TTL_SECONDS * 1000,
  });

  // Sync to Redis asynchronously so returning sessions persist across deploys
  const redis = getRedisClient();
  if (redis && isRedisReady(redis) && typeof redis.incr === 'function') {
    const redisKey = `retention:sessions:${agentId}`;
    void withShortTimeout(redis.incr(redisKey))
      .then((redisCount) => {
        if (typeof redisCount === 'number' && redisCount > nextCount) {
          localSessions.set(agentId, {
            count: redisCount,
            expiresAt: nowMs + SESSION_TTL_SECONDS * 1000,
          });
        }
        if (typeof redis.expire === 'function') {
          return withShortTimeout(redis.expire(redisKey, SESSION_TTL_SECONDS));
        }
        return undefined;
      })
      .catch(() => {
        // Non-fatal: L1 session count remains authoritative for this process
      });
  }

  return nextCount;
}

/**
 * Records a completed session call for an agent (used on credit redemption as
 * well as normal paid settlements so session counts stay accurate).
 */
export function recordAgentSessionCall(agentId: string, nowMs = Date.now()): number {
  return incrementLocalSessionCount(agentId.toLowerCase().trim(), nowMs);
}

/**
 * Recommends the best-fit discounted bundle based on the endpoint the agent just called.
 */
function recommendedBundleForPath(path: string): { endpoint: string; priceUSDC: string; maxSavingsPct: number } {
  if (path.startsWith('/api/v1/company') || path.startsWith('/api/v1/extract') || path.startsWith('/api/v1/competitor')) {
    return {
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      maxSavingsPct: 33,
    };
  }
  return {
    endpoint: 'POST /api/v1/bundle/prospect-enrich',
    priceUSDC: '$0.05',
    maxSavingsPct: 38,
  };
}

/**
 * Middleware that stamps automated retention triggers onto successful (2xx)
 * `/api/v1/*` responses:
 * - On an agent's FIRST verified paid call: mints a single-use HMAC-signed
 *   returning-session trial credit token (`X-Retention-Credit-Token`) and
 *   stamps `X-Retention-Offer` + `X-X402-Discount` so single-call evaluators
 *   automatically receive a frictionless return incentive.
 * - On repeat calls (2+): stamps returning-tier bundle discount headers
 *   guiding repeat agents into discounted composite workflows.
 *
 * Never mints credits on unpaid 402/4xx/5xx responses or on credit-redeemed calls.
 */
export function retentionTriggersHeader(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!req.path.startsWith('/api/v1/')) {
    next();
    return;
  }

  const originalWriteHead = res.writeHead.bind(res);
  let stamped = false;

  res.writeHead = function (this: Response, statusCode: number, ...args: unknown[]) {
    if (!stamped && statusCode >= 200 && statusCode < 300 && !res.headersSent) {
      stamped = true;
      const r = req as RetentionRequest;
      const agentId = resolveAgentIdentifier(req);
      const paid = isPaidSessionRequest(req);
      const redeemedCredit = Boolean(r.retentionCreditRedeemed);

      if (agentId && (paid || redeemedCredit)) {
        const sessionCalls = incrementLocalSessionCount(agentId);
        const recBundle = recommendedBundleForPath(req.path);

        if (sessionCalls === 1 && paid && !redeemedCredit) {
          const { token, expiresAt } = mintRetentionCreditToken(agentId);
          const offer = {
            trigger: 'first_call_return_credit',
            sessionCalls: 1,
            creditToken: token,
            creditHeader: 'X-Retention-Credit',
            maxCreditUSDC: '$0.008',
            eligibleEndpoints: Array.from(TRIAL_CREDIT_ELIGIBLE_ROUTES),
            bundleDiscountPct: recBundle.maxSavingsPct,
            recommendedBundle: recBundle.endpoint,
            expiresAt,
          };
          res.setHeader(RETENTION_OFFER_HEADER, JSON.stringify(offer));
          res.setHeader(RETENTION_CREDIT_TOKEN_HEADER, token);
          res.setHeader(
            X402_DISCOUNT_HEADER,
            `trial-credit=1; max-usdc=${RETENTION_CREDIT_MAX_USD}; bundle-savings-pct=${recBundle.maxSavingsPct}`
          );
        } else {
          const offer = {
            trigger: 'repeat_agent_bundle_discount',
            sessionCalls,
            bundleDiscountPct: 38,
            recommendedBundles: [
              { endpoint: 'POST /api/v1/bundle/prospect-enrich', priceUSDC: '$0.05', maxSavingsPct: 38 },
              { endpoint: 'POST /api/v1/bundle/recon', priceUSDC: '$0.12', maxSavingsPct: 33 },
            ],
          };
          res.setHeader(RETENTION_OFFER_HEADER, JSON.stringify(offer));
          res.setHeader(
            X402_DISCOUNT_HEADER,
            `repeat-tier=active; session-calls=${sessionCalls}; bundle-savings-pct=38`
          );
        }
      }
    }
    return (originalWriteHead as (...a: unknown[]) => Response)(statusCode, ...args);
  } as typeof res.writeHead;

  next();
}
