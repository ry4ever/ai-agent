import { createHash } from 'crypto';
import { getRedisClient } from './redis';
import { logger } from '../middleware/logger';

/**
 * Computes a deterministic Redis key from a namespace prefix and request payload.
 */
export function hashCacheKey(prefix: string, payload: unknown): string {
  const hash = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
  return `${prefix}:${hash}`;
}

/**
 * Reads and parses a cached JSON value from Redis. Fails open (returns null)
 * when Redis is unavailable or returns corrupt data.
 */
export async function getCachedJson<T>(key: string): Promise<T | null> {
  const redis = getRedisClient();
  if (!redis) return null;

  try {
    const raw = await redis.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (err) {
    logger.warn('Redis cache read failed', { key, err });
    return null;
  }
}

/**
 * Writes a JSON-serializable value to Redis with a TTL. Never throws.
 */
export async function setCachedJson(
  key: string,
  ttlSeconds: number,
  value: unknown
): Promise<void> {
  const redis = getRedisClient();
  if (!redis) return;

  try {
    await redis.setex(key, ttlSeconds, JSON.stringify(value));
  } catch (err) {
    logger.warn('Redis cache write failed', { key, err });
  }
}
