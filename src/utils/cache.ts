import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';
import { getRedisClient } from './redis';
import { logger } from '../middleware/logger';

interface MemoryEntry {
  raw: string;
  expiresAt: number;
}

export type CacheStatus = 'HIT-L1' | 'HIT-L2' | 'MISS';

export interface RequestCacheMetrics {
  status: CacheStatus;
  latencyMs: number;
}

export interface CacheStats {
  l1Hits: number;
  l2Hits: number;
  misses: number;
  l1Size: number;
  maxL1Entries: number;
  hitRatePct: number | null;
  avgHitLatencyMs: number | null;
}

// Tuned for sub-50ms repeat agent queries:
// - 2,000-entry L1 LRU holds hot tickers, company profiles, and extractions in <1ms
// - L1 TTL capped at 15m; L2 Redis hits promote into L1 for 5m
// - Strict 40ms Redis L2 read timeout guarantees cache lookups stay sub-50ms
const MAX_MEMORY_ENTRIES = 2_000;
const MAX_MEMORY_TTL_SECONDS = 900;
const L2_PROMOTE_TTL_SECONDS = 300;
export const REDIS_READ_TIMEOUT_MS = 40;
const REDIS_WRITE_TIMEOUT_MS = 200;

const memoryCache = new Map<string, MemoryEntry>();
const inFlightComputations = new Map<string, Promise<unknown>>();
const requestCacheStore = new AsyncLocalStorage<RequestCacheMetrics>();

const stats = {
  l1Hits: 0,
  l2Hits: 0,
  misses: 0,
  totalHitLatencyMs: 0,
};

function recordCacheOutcome(status: CacheStatus, latencyMs: number): void {
  const roundedMs = Math.max(0, Math.round(latencyMs * 100) / 100);
  if (status === 'HIT-L1') {
    stats.l1Hits++;
    stats.totalHitLatencyMs += roundedMs;
  } else if (status === 'HIT-L2') {
    stats.l2Hits++;
    stats.totalHitLatencyMs += roundedMs;
  } else {
    stats.misses++;
  }

  const reqMetrics = requestCacheStore.getStore();
  if (reqMetrics) {
    // Prefer surfacing hits when a composite endpoint performs multiple lookups,
    // or record the primary lookup outcome and accumulate cache time.
    const isHit = status === 'HIT-L1' || status === 'HIT-L2';
    const currentIsHit = reqMetrics.status === 'HIT-L1' || reqMetrics.status === 'HIT-L2';
    if (!currentIsHit || isHit) {
      reqMetrics.status = status;
    }
    reqMetrics.latencyMs = Math.round((reqMetrics.latencyMs + roundedMs) * 100) / 100;
  }
}

/**
 * Runs a request handler inside a cache-observability context so HTTP middleware
 * can stamp `X-Cache` (`HIT-L1` | `HIT-L2` | `MISS`) and `Server-Timing`.
 */
export function runWithCacheContext<T>(fn: () => T): T {
  return requestCacheStore.run({ status: 'MISS', latencyMs: 0 }, fn);
}

/**
 * Returns the cache status recorded during the active request, or null if no
 * cache lookup occurred inside a `runWithCacheContext` scope.
 */
export function getRequestCacheMetrics(): RequestCacheMetrics | null {
  return requestCacheStore.getStore() ?? null;
}

/**
 * Returns process-wide L1/L2 cache hit rate and average hit latency metrics.
 */
export function getCacheStats(): CacheStats {
  const hits = stats.l1Hits + stats.l2Hits;
  const total = hits + stats.misses;
  return {
    l1Hits: stats.l1Hits,
    l2Hits: stats.l2Hits,
    misses: stats.misses,
    l1Size: memoryCache.size,
    maxL1Entries: MAX_MEMORY_ENTRIES,
    hitRatePct: total > 0 ? Math.round((hits / total) * 10_000) / 100 : null,
    avgHitLatencyMs: hits > 0 ? Math.round((stats.totalHitLatencyMs / hits) * 100) / 100 : null,
  };
}

function readMemoryCache<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  try {
    return JSON.parse(entry.raw) as T;
  } catch {
    memoryCache.delete(key);
    return null;
  }
}

function writeMemoryCache(key: string, ttlSeconds: number, raw: string): void {
  if (ttlSeconds <= 0) return;
  const boundedTtl = Math.min(ttlSeconds, MAX_MEMORY_TTL_SECONDS);
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  } else if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, {
    raw,
    expiresAt: Date.now() + boundedTtl * 1000,
  });
}

/**
 * Clears the process-local L1 cache and resets hit/miss counters (for tests).
 */
export function clearMemoryCache(): void {
  memoryCache.clear();
  inFlightComputations.clear();
  stats.l1Hits = 0;
  stats.l2Hits = 0;
  stats.misses = 0;
  stats.totalHitLatencyMs = 0;
}

/**
 * Computes a deterministic Redis/L1 key from a namespace prefix and request payload.
 */
export function hashCacheKey(prefix: string, payload: unknown): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
  return `${prefix}:${hash}`;
}

function isRedisReady(redis: { status?: string }): boolean {
  // Mocked clients in tests omit `.status`; real ioredis clients expose `.status`.
  return redis.status === undefined || redis.status === 'ready';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Redis timeout after ${ms}ms`)), ms);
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

/**
 * Reads and parses a cached JSON value: checks process-local L1 cache first
 * (<1ms, works even when Redis is unconfigured), then falls back to Redis L2
 * with a strict 40ms timeout so repeat queries stay sub-50ms even during
 * Redis latency spikes.
 */
export async function getCachedJson<T>(key: string): Promise<T | null> {
  const start = performance.now();
  const local = readMemoryCache<T>(key);
  if (local !== null) {
    recordCacheOutcome('HIT-L1', performance.now() - start);
    return local;
  }

  const redis = getRedisClient();
  if (!redis || !isRedisReady(redis)) {
    recordCacheOutcome('MISS', performance.now() - start);
    return null;
  }

  try {
    const raw = await withTimeout(redis.get(key), REDIS_READ_TIMEOUT_MS);
    if (!raw) {
      recordCacheOutcome('MISS', performance.now() - start);
      return null;
    }
    const parsed = JSON.parse(raw) as T;
    writeMemoryCache(key, L2_PROMOTE_TTL_SECONDS, raw);
    recordCacheOutcome('HIT-L2', performance.now() - start);
    return parsed;
  } catch (err) {
    logger.warn('Redis cache read failed', { key, err });
    recordCacheOutcome('MISS', performance.now() - start);
    return null;
  }
}

/**
 * Writes a JSON-serializable value to L1 memory cache synchronously (<1ms)
 * and persists to Redis L2 in the background so responses never block on
 * Redis write round-trips.
 */
export async function setCachedJson(
  key: string,
  ttlSeconds: number,
  value: unknown
): Promise<void> {
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch (err) {
    logger.warn('Cache serialization failed', { key, err });
    return;
  }

  writeMemoryCache(key, ttlSeconds, raw);

  const redis = getRedisClient();
  if (!redis || !isRedisReady(redis)) return;

  // Fire-and-forget Redis write with bounded timeout so callers get immediate responses
  void withTimeout(redis.setex(key, ttlSeconds, raw), REDIS_WRITE_TIMEOUT_MS).catch((err) => {
    logger.warn('Redis cache write failed', { key, err });
  });
}

/**
 * Singleflight cache-through helper: serves L1/L2 cache hits immediately and
 * coalesces concurrent misses for the same key so bursty repeat agent queries
 * share a single upstream computation instead of stampeding external APIs.
 */
export async function getOrComputeCachedJson<T>(
  key: string,
  ttlSeconds: number,
  compute: () => Promise<T>
): Promise<T> {
  const cached = await getCachedJson<T>(key);
  if (cached !== null) return cached;

  const existing = inFlightComputations.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const pending = (async () => {
    const result = await compute();
    await setCachedJson(key, ttlSeconds, result);
    return result;
  })();

  inFlightComputations.set(key, pending);
  try {
    return await pending;
  } finally {
    inFlightComputations.delete(key);
  }
}
