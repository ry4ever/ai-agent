import type { Request, Response, NextFunction, RequestHandler } from 'express';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export interface EnforceHttpsOptions {
  /**
   * Override whether HTTPS enforcement is active. Defaults to true when
   * NODE_ENV === 'production' or ENFORCE_HTTPS === 'true' (unless
   * ENFORCE_HTTPS === 'false').
   */
  enabled?: boolean;
}

function isEnforcementEnabled(options?: EnforceHttpsOptions): boolean {
  if (typeof options?.enabled === 'boolean') return options.enabled;
  const envFlag = process.env.ENFORCE_HTTPS?.trim().toLowerCase();
  if (envFlag === 'false' || envFlag === '0') return false;
  if (envFlag === 'true' || envFlag === '1') return true;
  return process.env.NODE_ENV === 'production';
}

function isLocalOrInternalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  // Strip port (handling IPv6 brackets like [::1]:3000)
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1).toLowerCase()
    : hostHeader.split(':')[0].toLowerCase();
  if (!hostname) return true;
  return LOCAL_HOSTS.has(hostname) || hostname.endsWith('.internal') || hostname.endsWith('.local');
}

function getForwardedProto(req: Request): string | null {
  const raw = req.headers['x-forwarded-proto'];
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(',')[0].trim().toLowerCase();
  }
  if (Array.isArray(raw) && raw[0]?.trim()) {
    return raw[0].split(',')[0].trim().toLowerCase();
  }
  return null;
}

function getEffectiveHost(req: Request): string | undefined {
  const forwarded = req.headers['x-forwarded-host'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]?.trim()) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.get('host')?.trim();
}

/**
 * Enforces HTTPS in production behind reverse proxies (Railway, Cloudflare, ALB).
 *
 * - Skips /health so internal container/platform HTTP health probes succeed.
 * - Skips localhost / *.internal hosts.
 * - Uses 301 for GET/HEAD (maximum compatibility with crawlers and browsers)
 *   and 308 for POST/PUT/PATCH/DELETE so API clients and x402 probes preserve
 *   HTTP method and JSON body across the redirect.
 */
export function createHttpsRedirectMiddleware(options?: EnforceHttpsOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isEnforcementEnabled(options)) {
      next();
      return;
    }

    if (req.path === '/health') {
      next();
      return;
    }

    const host = getEffectiveHost(req);
    if (isLocalOrInternalHost(host)) {
      next();
      return;
    }

    const forwardedProto = getForwardedProto(req);
    const isHttps = forwardedProto ? forwardedProto === 'https' : req.secure;
    if (isHttps) {
      next();
      return;
    }

    const target = `https://${host}${req.originalUrl}`;
    const method = req.method.toUpperCase();
    const status = method === 'GET' || method === 'HEAD' ? 301 : 308;
    res.redirect(status, target);
  };
}

export const enforceHttps = createHttpsRedirectMiddleware();
