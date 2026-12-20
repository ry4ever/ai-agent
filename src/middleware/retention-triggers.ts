import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getRedisClient } from '../utils/redis';
import { logger } from './logger';
import { ZEROCLICK_ROUTES, priceUsdForSpec, type ZeroClickRouteKey } from '../config/zeroclick';
import type { ZeroClickRequest } from './zeroclick-billing';

export const RETENTION_OFFER_HEADER = 'X-Retention-Offer';
export const RETENTION_CREDIT_TOKEN_HEADER = 'X-Retention-Credit-Token';
export const RETENTION_CREDIT_REQUEST_HEADER = 'x-retention-credit';
export const RETENTION_CREDIT_REDEEMED_HEADER = 'X-Retention-Credit-Redeemed';
export const RETENTION_CREDIT_STATUS_HEADER = 'X-Retention-Credit-Status';
export const RETENTION_EXPERIMENT_HEADER = 'X-Retention-Experiment';
export const X402_DISCOUNT_HEADER = 'X-X402-Discount';

export const RETENTION_EXPERIMENT_ID = 'single_call_exit_v1';
export const RETENTION_CREDIT_TTL_SECONDS = 7 * 86_400; // 7 days (Variant A default)
export const RETENTION_CREDIT_MAX_USD = 0.008;
const SESSION_TTL_SECONDS = 30 * 86_400; // 30 days
const MAX_LOCAL_SESSIONS = 10_000;
const MAX_USED_NONCES = 10_000;
const MAX_RECENT_EVENTS = 25;
const REDIS_RETENTION_TIMEOUT_MS = 40;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

export type RetentionExperimentVariantId = 'A' | 'B';

export interface RetentionExperimentVariantConfig {
  id: RetentionExperimentVariantId;
  label: string;
  maxCreditUsd: number;
  ttlDays: number;
  bundleDiscountPct: number;
  eligibleRoutes: readonly ZeroClickRouteKey[];
}

/**
 * Low-COGS entry data endpoints eligible for returning-agent single-use trial
 * credit redemption under Variant A (max $0.008 USDC).
 */
export const TRIAL_CREDIT_ELIGIBLE_ROUTES = new Set<ZeroClickRouteKey>([
  'GET /api/v1/sentiment/:ticker',
  'POST /api/v1/extract',
  'GET /api/v1/company/:domain',
  'GET /api/v1/news/summary',
  'GET /api/v1/enrich/email/:email',
]);

/**
 * Expanded eligible routes for Variant B (max $0.02 USDC — also unlocks the
 * $0.02 composite /api/v1/ticker-brief while keeping high-COGS sub-agents gated).
 */
export const TRIAL_CREDIT_EXPANDED_ROUTES = new Set<ZeroClickRouteKey>([
  ...TRIAL_CREDIT_ELIGIBLE_ROUTES,
  'GET /api/v1/ticker-brief/:ticker',
]);

export const RETENTION_AB_VARIANTS: Record<
  RetentionExperimentVariantId,
  RetentionExperimentVariantConfig
> = {
  A: {
    id: 'A',
    label: 'control_credit_008_7d',
    maxCreditUsd: 0.008,
    ttlDays: 7,
    bundleDiscountPct: 38,
    eligibleRoutes: Array.from(TRIAL_CREDIT_ELIGIBLE_ROUTES),
  },
  B: {
    id: 'B',
    label: 'boost_credit_020_3d',
    maxCreditUsd: 0.02,
    ttlDays: 3,
    bundleDiscountPct: 38,
    eligibleRoutes: Array.from(TRIAL_CREDIT_EXPANDED_ROUTES),
  },
};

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
  variant?: RetentionExperimentVariantId;
  entry?: string;
}

interface LocalSessionEntry {
  count: number;
  expiresAt: number;
}

export interface RetentionVariantStats {
  variant: RetentionExperimentVariantId;
  label: string;
  maxCreditUsd: number;
  ttlDays: number;
  minted: number;
  redeemed: number;
  redemptionRatePct: number;
}

export interface RetentionCreditEvent {
  type: 'minted' | 'redeemed' | 'rejected';
  agentId: string;
  variant: RetentionExperimentVariantId | null;
  entryEndpoint: string | null;
  targetEndpoint: string | null;
  reason?: string;
  timestamp: string;
}

export interface RetentionTelemetrySummary {
  experimentId: string;
  creditsMinted: number;
  creditsRedeemed: number;
  creditsRejected: number;
  redemptionRatePct: number | null;
  byEntryEndpoint: Record<string, { minted: number; redeemed: number; redemptionRatePct: number }>;
  byRedeemedEndpoint: Record<string, number>;
  rejectionsByReason: Record<string, number>;
  abVariants: RetentionVariantStats[];
  leadingVariant: RetentionExperimentVariantId | null;
  recentEvents: RetentionCreditEvent[];
}

// Per-process fallback secret if RETENTION_CREDIT_SECRET and ADMIN_API_KEY are unset
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

const localSessions = new Map<string, LocalSessionEntry>();
const usedCreditNonces = new Map<string, number>();

interface TelemetryCounters {
  creditsMinted: number;
  creditsRedeemed: number;
  creditsRejected: number;
  byEntryMinted: Map<string, number>;
  byEntryRedeemed: Map<string, number>;
  byRedeemedEndpoint: Map<string, number>;
  rejectionsByReason: Map<string, number>;
  variantMinted: Record<RetentionExperimentVariantId, number>;
  variantRedeemed: Record<RetentionExperimentVariantId, number>;
  recentEvents: RetentionCreditEvent[];
}

const telemetry: TelemetryCounters = {
  creditsMinted: 0,
  creditsRedeemed: 0,
  creditsRejected: 0,
  byEntryMinted: new Map(),
  byEntryRedeemed: new Map(),
  byRedeemedEndpoint: new Map(),
  rejectionsByReason: new Map(),
  variantMinted: { A: 0, B: 0 },
  variantRedeemed: { A: 0, B: 0 },
  recentEvents: [],
};

function pushEvent(event: RetentionCreditEvent): void {
  telemetry.recentEvents.unshift(event);
  if (telemetry.recentEvents.length > MAX_RECENT_EVENTS) {
    telemetry.recentEvents.length = MAX_RECENT_EVENTS;
  }
}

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
 * Resets in-memory retention session counters, consumed nonces, and telemetry
 * (unit tests only).
 */
export function resetRetentionStateForTests(): void {
  localSessions.clear();
  usedCreditNonces.clear();
  telemetry.creditsMinted = 0;
  telemetry.creditsRedeemed = 0;
  telemetry.creditsRejected = 0;
  telemetry.byEntryMinted.clear();
  telemetry.byEntryRedeemed.clear();
  telemetry.byRedeemedEndpoint.clear();
  telemetry.rejectionsByReason.clear();
  telemetry.variantMinted = { A: 0, B: 0 };
  telemetry.variantRedeemed = { A: 0, B: 0 };
  telemetry.recentEvents = [];
}

/**
 * Deterministically assigns a single-call agent to A/B experiment variant A or B
 * using SHA-256(experimentId:agentId) so each wallet gets a consistent offer.
 * Set `RETENTION_AB_FORCE_VARIANT=A|B` to lock a winning variant in production.
 */
export function assignRetentionExperimentVariant(
  agentId: string
): RetentionExperimentVariantConfig {
  const forced = process.env.RETENTION_AB_FORCE_VARIANT?.trim().toUpperCase();
  if (forced === 'A' || forced === 'B') {
    return RETENTION_AB_VARIANTS[forced];
  }
  const digest = crypto
    .createHash('sha256')
    .update(`${RETENTION_EXPERIMENT_ID}:${agentId.toLowerCase().trim()}`)
    .digest();
  const variantId: RetentionExperimentVariantId = digest[0] % 2 === 0 ? 'A' : 'B';
  return RETENTION_AB_VARIANTS[variantId];
}

/**
 * Canonicalizes a request path (e.g. `/api/v1/company/stripe.com` -> `/api/v1/company`)
 * for retention telemetry attribution.
 */
export function canonicalEndpointLabel(path: string): string {
  if (path.startsWith('/api/v1/sentiment/')) return '/api/v1/sentiment';
  if (path.startsWith('/api/v1/company/')) return '/api/v1/company';
  if (path.startsWith('/api/v1/enrich/email/')) return '/api/v1/enrich/email';
  if (path.startsWith('/api/v1/ticker-brief/')) return '/api/v1/ticker-brief';
  return path.replace(/\/+$/, '') || '/';
}

function signPayload(encodedPayload: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
}

export interface MintRetentionCreditOptions {
  nowMs?: number;
  variant?: RetentionExperimentVariantId;
  entryEndpoint?: string;
}

/**
 * Mints a single-use HMAC-SHA256 signed trial credit token bound to an agent ID,
 * A/B experiment variant, credit cap, and entry endpoint.
 */
export function mintRetentionCreditToken(
  agentId: string,
  nowMsOrOptions?: number | MintRetentionCreditOptions
): {
  token: string;
  expiresAt: string;
  nonce: string;
  variant: RetentionExperimentVariantConfig;
} {
  const opts: MintRetentionCreditOptions =
    typeof nowMsOrOptions === 'number' ? { nowMs: nowMsOrOptions } : (nowMsOrOptions ?? {});
  const nowMs = opts.nowMs ?? Date.now();
  const normalizedAgent = agentId.toLowerCase().trim();
  const variantCfg = opts.variant
    ? RETENTION_AB_VARIANTS[opts.variant]
    : assignRetentionExperimentVariant(normalizedAgent);

  const nonce = crypto.randomBytes(12).toString('hex');
  const exp = Math.floor(nowMs / 1000) + variantCfg.ttlDays * 86_400;
  const payload: CreditPayload = {
    v: 1,
    sub: normalizedAgent,
    nonce,
    exp,
    maxUsd: variantCfg.maxCreditUsd,
    variant: variantCfg.id,
    ...(opts.entryEndpoint ? { entry: opts.entryEndpoint } : {}),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encodedPayload);
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    nonce,
    variant: variantCfg,
  };
}

export function recordRetentionMint(params: {
  agentId: string;
  variant: RetentionExperimentVariantId;
  entryEndpoint: string;
}): void {
  telemetry.creditsMinted += 1;
  telemetry.variantMinted[params.variant] += 1;
  telemetry.byEntryMinted.set(
    params.entryEndpoint,
    (telemetry.byEntryMinted.get(params.entryEndpoint) ?? 0) + 1
  );
  pushEvent({
    type: 'minted',
    agentId: params.agentId,
    variant: params.variant,
    entryEndpoint: params.entryEndpoint,
    targetEndpoint: null,
    timestamp: new Date().toISOString(),
  });
}

export function recordRetentionRejection(params: {
  agentId?: string | null;
  reason: string;
  targetEndpoint?: string | null;
  variant?: RetentionExperimentVariantId | null;
  entryEndpoint?: string | null;
}): void {
  telemetry.creditsRejected += 1;
  telemetry.rejectionsByReason.set(
    params.reason,
    (telemetry.rejectionsByReason.get(params.reason) ?? 0) + 1
  );
  pushEvent({
    type: 'rejected',
    agentId: params.agentId ?? 'unknown',
    variant: params.variant ?? null,
    entryEndpoint: params.entryEndpoint ?? null,
    targetEndpoint: params.targetEndpoint ?? null,
    reason: params.reason,
    timestamp: new Date().toISOString(),
  });
}

export interface VerifyRetentionCreditOptions {
  expectedAgentId?: string | null;
  routeKey?: ZeroClickRouteKey;
  nowMs?: number;
}

/**
 * Verifies signature, expiry, optional agent binding, route price eligibility
 * against the token's A/B `maxUsd` cap, and atomically consumes the single-use
 * nonce (Redis NX + process-local guard) while recording redemption telemetry.
 */
export async function verifyAndConsumeRetentionCredit(
  token: string,
  expectedAgentIdOrOpts?: string | null | VerifyRetentionCreditOptions,
  legacyNowMs?: number
): Promise<
  | {
      valid: true;
      agentId: string;
      nonce: string;
      variant: RetentionExperimentVariantId;
      entryEndpoint: string | null;
      maxUsd: number;
    }
  | { valid: false; reason: string }
> {
  const opts: VerifyRetentionCreditOptions =
    expectedAgentIdOrOpts && typeof expectedAgentIdOrOpts === 'object'
      ? expectedAgentIdOrOpts
      : { expectedAgentId: expectedAgentIdOrOpts, nowMs: legacyNowMs };

  const nowMs = opts.nowMs ?? Date.now();
  const targetEndpoint = opts.routeKey ? ZEROCLICK_ROUTES[opts.routeKey].endpointLabel : null;

  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    recordRetentionRejection({ reason: 'malformed_token', targetEndpoint });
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
    recordRetentionRejection({ reason: 'invalid_signature', targetEndpoint });
    return { valid: false, reason: 'invalid_signature' };
  }

  let payload: CreditPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as CreditPayload;
  } catch {
    recordRetentionRejection({ reason: 'invalid_payload', targetEndpoint });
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
    recordRetentionRejection({ reason: 'invalid_claims', targetEndpoint });
    return { valid: false, reason: 'invalid_claims' };
  }

  const variantId: RetentionExperimentVariantId = payload.variant === 'B' ? 'B' : 'A';
  const entryEndpoint = typeof payload.entry === 'string' ? payload.entry : null;
  const maxUsd =
    typeof payload.maxUsd === 'number' && Number.isFinite(payload.maxUsd)
      ? payload.maxUsd
      : RETENTION_AB_VARIANTS[variantId].maxCreditUsd;

  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec >= payload.exp) {
    recordRetentionRejection({
      agentId: payload.sub,
      reason: 'expired',
      targetEndpoint,
      variant: variantId,
      entryEndpoint,
    });
    return { valid: false, reason: 'expired' };
  }

  const normalizedExpected = opts.expectedAgentId?.toLowerCase().trim();
  if (
    normalizedExpected &&
    normalizedExpected !== ZERO_ADDRESS &&
    normalizedExpected !== payload.sub
  ) {
    recordRetentionRejection({
      agentId: payload.sub,
      reason: 'agent_mismatch',
      targetEndpoint,
      variant: variantId,
      entryEndpoint,
    });
    return { valid: false, reason: 'agent_mismatch' };
  }

  // Enforce route eligibility against the token's signed A/B maxUsd cap
  if (opts.routeKey) {
    const spec = ZEROCLICK_ROUTES[opts.routeKey];
    const routePrice = priceUsdForSpec(spec);
    if (!TRIAL_CREDIT_EXPANDED_ROUTES.has(opts.routeKey) || routePrice > maxUsd + 1e-9) {
      recordRetentionRejection({
        agentId: payload.sub,
        reason: 'route_not_eligible',
        targetEndpoint,
        variant: variantId,
        entryEndpoint,
      });
      return { valid: false, reason: 'route_not_eligible' };
    }
  }

  // Local replay check
  const existingLocalExp = usedCreditNonces.get(payload.nonce);
  if (existingLocalExp !== undefined && existingLocalExp > nowMs) {
    recordRetentionRejection({
      agentId: payload.sub,
      reason: 'already_used',
      targetEndpoint,
      variant: variantId,
      entryEndpoint,
    });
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
        recordRetentionRejection({
          agentId: payload.sub,
          reason: 'already_used',
          targetEndpoint,
          variant: variantId,
          entryEndpoint,
        });
        return { valid: false, reason: 'already_used' };
      }
    } catch (err) {
      logger.warn('Redis retention credit nonce check failed, using local guard', { err });
    }
  }

  pruneMapIfFull(usedCreditNonces, MAX_USED_NONCES);
  usedCreditNonces.set(payload.nonce, payload.exp * 1000);

  // Record successful redemption telemetry
  telemetry.creditsRedeemed += 1;
  telemetry.variantRedeemed[variantId] += 1;
  if (entryEndpoint) {
    telemetry.byEntryRedeemed.set(
      entryEndpoint,
      (telemetry.byEntryRedeemed.get(entryEndpoint) ?? 0) + 1
    );
  }
  if (targetEndpoint) {
    telemetry.byRedeemedEndpoint.set(
      targetEndpoint,
      (telemetry.byRedeemedEndpoint.get(targetEndpoint) ?? 0) + 1
    );
  }
  pushEvent({
    type: 'redeemed',
    agentId: payload.sub,
    variant: variantId,
    entryEndpoint,
    targetEndpoint,
    timestamp: new Date(nowMs).toISOString(),
  });

  return {
    valid: true,
    agentId: payload.sub,
    nonce: payload.nonce,
    variant: variantId,
    entryEndpoint,
    maxUsd,
  };
}

/**
 * Returns true if the route can accept returning-agent trial credit tokens
 * (individual token maxUsd caps are still enforced during verification).
 */
export function isTrialCreditEligibleRoute(routeKey: ZeroClickRouteKey): boolean {
  return TRIAL_CREDIT_EXPANDED_ROUTES.has(routeKey);
}

/**
 * Returns live trial-credit redemption metrics and A/B discount experiment
 * performance for `/health`, Admin Hub, and the AI Growth Advisor.
 */
export function getRetentionTelemetry(): RetentionTelemetrySummary {
  const byEntryEndpoint: Record<
    string,
    { minted: number; redeemed: number; redemptionRatePct: number }
  > = {};
  const allEntries = new Set([
    ...telemetry.byEntryMinted.keys(),
    ...telemetry.byEntryRedeemed.keys(),
  ]);
  for (const ep of allEntries) {
    const minted = telemetry.byEntryMinted.get(ep) ?? 0;
    const redeemed = telemetry.byEntryRedeemed.get(ep) ?? 0;
    byEntryEndpoint[ep] = {
      minted,
      redeemed,
      redemptionRatePct: minted > 0 ? Math.round((redeemed / minted) * 10_000) / 100 : 0,
    };
  }

  const abVariants: RetentionVariantStats[] = (['A', 'B'] as const).map((id) => {
    const cfg = RETENTION_AB_VARIANTS[id];
    const minted = telemetry.variantMinted[id];
    const redeemed = telemetry.variantRedeemed[id];
    return {
      variant: id,
      label: cfg.label,
      maxCreditUsd: cfg.maxCreditUsd,
      ttlDays: cfg.ttlDays,
      minted,
      redeemed,
      redemptionRatePct: minted > 0 ? Math.round((redeemed / minted) * 10_000) / 100 : 0,
    };
  });

  let leadingVariant: RetentionExperimentVariantId | null = null;
  if (abVariants[0].redeemed > 0 || abVariants[1].redeemed > 0) {
    if (abVariants[0].redemptionRatePct > abVariants[1].redemptionRatePct) {
      leadingVariant = 'A';
    } else if (abVariants[1].redemptionRatePct > abVariants[0].redemptionRatePct) {
      leadingVariant = 'B';
    }
  }

  return {
    experimentId: RETENTION_EXPERIMENT_ID,
    creditsMinted: telemetry.creditsMinted,
    creditsRedeemed: telemetry.creditsRedeemed,
    creditsRejected: telemetry.creditsRejected,
    redemptionRatePct:
      telemetry.creditsMinted > 0
        ? Math.round((telemetry.creditsRedeemed / telemetry.creditsMinted) * 10_000) / 100
        : null,
    byEntryEndpoint,
    byRedeemedEndpoint: Object.fromEntries(telemetry.byRedeemedEndpoint.entries()),
    rejectionsByReason: Object.fromEntries(telemetry.rejectionsByReason.entries()),
    abVariants,
    leadingVariant,
    recentEvents: [...telemetry.recentEvents],
  };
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
 * Records a completed session call for an agent.
 */
export function recordAgentSessionCall(agentId: string, nowMs = Date.now()): number {
  return incrementLocalSessionCount(agentId.toLowerCase().trim(), nowMs);
}

/**
 * Recommends the best-fit discounted bundle based on the endpoint the agent just called.
 * Single-call `/api/v1/company` users are steered directly into `/api/v1/bundle/prospect-enrich`
 * ($0.05, up to 38% off) as the lowest-friction upgrade path before `/api/v1/bundle/recon`.
 */
function recommendedBundleForPath(path: string): {
  endpoint: string;
  priceUSDC: string;
  maxSavingsPct: number;
  secondaryEndpoint?: string;
} {
  if (path.startsWith('/api/v1/company')) {
    return {
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      maxSavingsPct: 38,
      secondaryEndpoint: 'POST /api/v1/bundle/recon',
    };
  }
  if (path.startsWith('/api/v1/extract') || path.startsWith('/api/v1/competitor')) {
    return {
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      maxSavingsPct: 33,
      secondaryEndpoint: 'POST /api/v1/bundle/prospect-enrich',
    };
  }
  return {
    endpoint: 'POST /api/v1/bundle/prospect-enrich',
    priceUSDC: '$0.05',
    maxSavingsPct: 38,
  };
}

/**
 * Middleware that stamps automated retention triggers & A/B discount headers
 * onto successful (2xx) `/api/v1/*` responses:
 * - On an agent's FIRST verified paid call: assigns an A/B experiment variant
 *   (A: $0.008 / 7d vs B: $0.02 / 3d), mints a single-use HMAC-signed trial
 *   credit token (`X-Retention-Credit-Token`), and stamps `X-Retention-Offer`,
 *   `X-Retention-Experiment`, and `X-X402-Discount`.
 * - On repeat calls (2+): stamps returning-tier bundle discount headers guiding
 *   repeat agents into discounted composite workflows.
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
        const entryEndpoint = canonicalEndpointLabel(req.path);
        const recBundle = recommendedBundleForPath(req.path);

        if (sessionCalls === 1 && paid && !redeemedCredit) {
          const { token, expiresAt, variant } = mintRetentionCreditToken(agentId, {
            entryEndpoint,
          });
          recordRetentionMint({
            agentId,
            variant: variant.id,
            entryEndpoint,
          });

          const maxCreditLabel =
            variant.maxCreditUsd >= 0.01
              ? `$${variant.maxCreditUsd.toFixed(2)}`
              : `$${variant.maxCreditUsd.toFixed(3)}`;

          const offer = {
            trigger: 'first_call_return_credit',
            experiment: RETENTION_EXPERIMENT_ID,
            variant: variant.id,
            variantLabel: variant.label,
            sessionCalls: 1,
            creditToken: token,
            creditHeader: 'X-Retention-Credit',
            maxCreditUSDC: maxCreditLabel,
            eligibleEndpoints: variant.eligibleRoutes,
            bundleDiscountPct: recBundle.maxSavingsPct,
            recommendedBundle: recBundle.endpoint,
            ...(recBundle.secondaryEndpoint
              ? { secondaryBundle: recBundle.secondaryEndpoint }
              : {}),
            expiresAt,
          };
          res.setHeader(RETENTION_OFFER_HEADER, JSON.stringify(offer));
          res.setHeader(RETENTION_CREDIT_TOKEN_HEADER, token);
          res.setHeader(
            RETENTION_EXPERIMENT_HEADER,
            `exp=${RETENTION_EXPERIMENT_ID}; variant=${variant.id}; max-credit-usdc=${variant.maxCreditUsd}; ttl-days=${variant.ttlDays}`
          );
          res.setHeader(
            X402_DISCOUNT_HEADER,
            `trial-credit=1; variant=${variant.id}; max-usdc=${variant.maxCreditUsd}; bundle-savings-pct=${recBundle.maxSavingsPct}`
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
