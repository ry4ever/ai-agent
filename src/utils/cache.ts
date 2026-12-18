import { createHash } from 'crypto';
import { getRedisClient } from './redis';
import { logger } from '../middleware/logger';

interface MemoryEntry {
  raw: string;
  expiresAt: number;
}

const MAX_MEMORY_ENTRIES = 500;
const MAX_MEMORY_TTL_SECONDS = 300; // cap L1 memory TTL to 5 min so memory stays fresh & bounded
const memoryCache = new Map<string, MemoryEntry>();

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
 * Clears the process-local L1 cache (primarily for deterministic unit tests).
 */
export function clearMemoryCache(): void {
  memoryCache.clear();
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

const REDIS_OP_TIMEOUT_MS = 250;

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
 * with a strict 250ms timeout so Redis flaps never blow the <600ms SLA.
 */
export async function getCachedJson<T>(key: string): Promise<T | null> {
  const local = readMemoryCache<T>(key);
  if (local !== null) return local;

  const redis = getRedisClient();
  if (!redis || !isRedisReady(redis)) return null;

  try {
    const raw = await withTimeout(redis.get(key), REDIS_OP_TIMEOUT_MS);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    writeMemoryCache(key, 60, raw);
    return parsed;
  } catch (err) {
    logger.warn('Redis cache read failed', { key, err });
    return null;
  }
}

/**
 * Writes a JSON-serializable value to both L1 memory cache and Redis L2 with a TTL.
 * Never throws and never blocks longer than 250ms on Redis.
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

  try {
    await withTimeout(redis.setex(key, ttlSeconds, raw), REDIS_OP_TIMEOUT_MS);
  } catch (err) {
    logger.warn('Redis cache write failed', { key, err });
  }
}
