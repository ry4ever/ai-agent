import { Redis } from 'ioredis';
import { logger } from '../middleware/logger';

let redisClient: Redis | null = null;

export function getRedisClient(): Redis | null {
  if (redisClient) return redisClient;

  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    return null;
  }

  try {
    redisClient = new Redis(redisUrl, {
      // Buffer commands briefly during reconnect instead of failing them
      // immediately with "Stream isn't writeable". `maxRetriesPerRequest: 3`
      // caps the wait per command, and callers already handle errors (cache
      // falls back to origin, rate limiter fails open), so a short queue
      // avoids spurious error logs during normal Redis flaps.
      enableOfflineQueue: true,
      // Batch concurrent Redis commands within the same event-loop tick into a
      // single pipeline round-trip and disable Nagle's algorithm so L2 cache
      // hits stay well below our 50ms latency budget.
      enableAutoPipelining: true,
      noDelay: true,
      keepAlive: 10_000,
      connectTimeout: 2_000,
      retryStrategy: (times) => {
        if (times > 10) {
          logger.warn('Redis retry limit reached — backing off for 30s');
          return 30_000;
        }
        return Math.min(times * 200, 2000);
      },
      maxRetriesPerRequest: 3,
      reconnectOnError: (err) => {
        const targetErrors = ['READONLY', 'ETIMEDOUT', 'ECONNRESET'];
        if (targetErrors.some((e) => err.message.includes(e))) {
          return 2;
        }
        return false;
      },
    });

    redisClient.on('error', (err) => {
      logger.warn('Redis error', { err: (err as Error).message });
    });

    redisClient.on('connect', () => {
      logger.info('Redis connected');
    });

    redisClient.on('reconnecting', (delay: number) => {
      logger.info('Redis reconnecting', { delayMs: delay });
    });

    return redisClient;
  } catch {
    logger.warn('Redis client creation failed — caching disabled');
    return null;
  }
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
}
