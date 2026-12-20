import winston from 'winston';
import { Request, Response, NextFunction } from 'express';
import { runWithCacheContext, getRequestCacheMetrics } from '../utils/cache';
import { runWithProviderContext, getRequestProviders } from '../utils/provider-telemetry';

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL ?? 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    process.env.NODE_ENV === 'development'
      ? winston.format.prettyPrint()
      : winston.format.json()
  ),
  transports: [new winston.transports.Console()],
});

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();

  runWithCacheContext(() =>
    runWithProviderContext(() => {
      // Stamp Server-Timing, X-Response-Time-Ms, X-Cache, and X-Data-Provider
      // before headers flush so monitors and benchmarks can verify sub-50ms cache
      // hits and which upstream provider served the request.
      const originalWriteHead = res.writeHead.bind(res) as typeof res.writeHead;
      res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
        if (!res.headersSent) {
          const dur = Math.max(0, Date.now() - start);
          if (!res.getHeader('X-Response-Time-Ms')) {
            res.setHeader('X-Response-Time-Ms', String(dur));
          }

          const cacheMetrics = getRequestCacheMetrics();
          const providers = getRequestProviders();
          const timingParts: string[] = [];
          if (cacheMetrics && req.path.startsWith('/api/v1/')) {
            if (!res.getHeader('X-Cache')) {
              res.setHeader('X-Cache', cacheMetrics.status);
            }
            if (!res.getHeader('X-Cache-Latency-Ms')) {
              res.setHeader('X-Cache-Latency-Ms', String(cacheMetrics.latencyMs));
            }
            if (!res.getHeader('X-Data-Provider')) {
              const providerLabel =
                providers.length > 0
                  ? providers.join(',')
                  : cacheMetrics.status !== 'MISS'
                    ? 'cache'
                    : '';
              if (providerLabel) {
                res.setHeader('X-Data-Provider', providerLabel);
              }
            }
            timingParts.push(`cache;desc="${cacheMetrics.status}";dur=${cacheMetrics.latencyMs}`);
          }

          timingParts.push(`app;dur=${dur}`);
          const existingTiming = res.getHeader('Server-Timing');
          const metric = timingParts.join(', ');
          res.setHeader(
            'Server-Timing',
            existingTiming ? `${String(existingTiming)}, ${metric}` : metric
          );
        }
        return originalWriteHead(...args);
      }) as typeof res.writeHead;

      res.on('finish', () => {
        const ms = Date.now() - start;
        const cacheMetrics = getRequestCacheMetrics();
        const providers = getRequestProviders();
        const logData = {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ms,
          cache: req.path.startsWith('/api/v1/') ? cacheMetrics?.status : undefined,
          providers: providers.length > 0 ? providers : undefined,
          agent: req.headers['x-agent-address'] ?? req.ip,
          payment: req.headers['x-payment'] ? 'present' : 'absent',
        };

        if (res.statusCode >= 500) {
          logger.error('Request error', logData);
        } else if (res.statusCode === 402) {
          logger.info('Payment required', logData);
        } else {
          logger.info('Request completed', logData);
        }
      });

      next();
    })
  );
}

export function paymentLogger(params: {
  txHash: string;
  agentAddress: string;
  endpoint: string;
  amountUSDC: number;
}): void {
  logger.info('Payment received', {
    event: 'payment',
    ...params,
    timestamp: new Date().toISOString(),
  });
}
