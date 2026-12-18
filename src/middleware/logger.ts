import winston from 'winston';
import { Request, Response, NextFunction } from 'express';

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

  // Stamp Server-Timing and X-Response-Time-Ms before headers flush so agent
  // routers and monitors can verify our latency SLA per request.
  const originalWriteHead = res.writeHead.bind(res) as typeof res.writeHead;
  res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
    if (!res.headersSent) {
      const dur = Math.max(0, Date.now() - start);
      if (!res.getHeader('X-Response-Time-Ms')) {
        res.setHeader('X-Response-Time-Ms', String(dur));
      }
      const existingTiming = res.getHeader('Server-Timing');
      const metric = `app;dur=${dur}`;
      res.setHeader(
        'Server-Timing',
        existingTiming ? `${String(existingTiming)}, ${metric}` : metric
      );
    }
    return originalWriteHead(...args);
  }) as typeof res.writeHead;

  res.on('finish', () => {
    const ms = Date.now() - start;
    const logData = {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms,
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
