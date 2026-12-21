import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { AgentifyClient } from '@zeroclickai/sellers' with { 'resolution-mode': 'import' };
import { buildLlmsTxt } from '../discovery/llms';
import { ZEROCLICK_DEFAULT_SELLER_ID } from '../config/zeroclick';
import { getZeroClickSeller } from './zeroclick-billing';
import { logger } from './logger';

type SellersModule = typeof import('@zeroclickai/sellers', {
  with: { 'resolution-mode': 'import' },
});

let _sellersModPromise: Promise<SellersModule> | null = null;
function loadSellers(): Promise<SellersModule> {
  if (!_sellersModPromise) {
    _sellersModPromise = import('@zeroclickai/sellers');
  }
  return _sellersModPromise;
}

const AGENTIFY_PASSTHROUGH_HEADER = 'x-aiscale-agentify-passthrough';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Resolves the canonical public HTTPS URL for a page request so ZeroClick
 * Agentify always converts the public marketing URL (e.g. https://agents.aiscale.pro/)
 * even when Express runs behind a reverse proxy or localhost health/test port.
 */
export function resolvePublicPageUrl(req: Request): string {
  const configuredBase = (process.env.AGENT_URL ?? 'https://agents.aiscale.pro').trim();
  const hostHeader = req.get('host')?.trim();
  if (hostHeader) {
    const hostname = hostHeader.split(':')[0].toLowerCase();
    if (hostname && !LOCAL_HOSTS.has(hostname) && !hostname.endsWith('.internal')) {
      return `https://${hostHeader}${req.originalUrl}`;
    }
  }
  return new URL(req.originalUrl || '/', configuredBase).toString();
}

function buildWebGetRequest(req: Request, publicUrl: string): globalThis.Request {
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
  return new globalThis.Request(publicUrl, { method: 'GET', headers });
}

export interface ZeroClickAgentifyOptions {
  /** Override ZeroClick seller ID (defaults to ZEROCLICK_SELLER_ID env or sel_d8v4aIt8I03GnNoEiheTj). */
  sellerId?: string;
  /** Optional injected AgentifyClient (for unit tests). */
  client?: AgentifyClient | null;
  /** Optional custom public URL resolver. */
  resolveUrl?: (req: Request) => string;
  /** Optional error observer for the fail-open path. */
  onError?: (error: unknown, req: Request) => void;
}

async function resolveAgentifyClient(
  options?: ZeroClickAgentifyOptions
): Promise<AgentifyClient | null> {
  if (options && 'client' in options) {
    return options.client ?? null;
  }

  const agentifyKey = process.env.ZEROCLICK_AGENTIFY_KEY?.trim();
  if (!agentifyKey) {
    return null;
  }

  // Prefer the shared SellerClient when full ZeroClick billing credentials are set
  const seller = await getZeroClickSeller().catch(() => null);
  if (seller) {
    return seller;
  }

  // Standalone fallback when ZEROCLICK_AGENTIFY_KEY is set without full billing keys
  const { fetchAgentifyMarkdown } = await loadSellers();
  const apiBaseUrl = process.env.ZEROCLICK_API_BASE_URL?.trim();
  const rawTimeout = Number.parseInt(process.env.ZEROCLICK_AGENTIFY_TIMEOUT_MS ?? '', 10);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 25_000;
  return {
    fetchAgentifyMarkdown: (url, opts = {}) =>
      fetchAgentifyMarkdown(
        { url, seller: opts.seller },
        {
          apiKey: agentifyKey,
          timeoutMs,
          ...(apiBaseUrl ? { apiBaseUrl } : {}),
          signal: opts.signal,
        }
      ),
  };
}

/**
 * Mounts ZeroClick's official `withAgentify` middleware from `@zeroclickai/sellers`
 * in front of HTML marketing pages (e.g. `GET /`).
 *
 * - AI agents (Accept preferring text/markdown or AI User-Agent like GPTBot/Claude)
 *   receive agent-ready markdown with https://pay.agents.aiscale.pro inlined.
 * - Normal browsers pass straight through to the HTML page unchanged.
 * - Non-page machine/API endpoints (/api/*, /llms.txt, /.well-known/*, /mcp, etc.)
 *   are never intercepted.
 * - Strictly fails open: missing key, network errors, timeouts, or non-200
 *   responses fall through cleanly to the next Express handler.
 */
export function createZeroClickAgentifyMiddleware(
  options?: ZeroClickAgentifyOptions
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' || isMachineEndpoint(req.path)) {
      next();
      return;
    }

    void (async () => {
      const client = await resolveAgentifyClient(options);
      if (!client) {
        next();
        return;
      }

      const { withAgentify } = await loadSellers();
      const sellerId =
        options?.sellerId ??
        process.env.ZEROCLICK_SELLER_ID?.trim() ??
        ZEROCLICK_DEFAULT_SELLER_ID;
      const publicUrl = options?.resolveUrl ? options.resolveUrl(req) : resolvePublicPageUrl(req);
      const webReq = buildWebGetRequest(req, publicUrl);

      const passthrough = () =>
        new globalThis.Response(null, {
          status: 204,
          headers: { [AGENTIFY_PASSTHROUGH_HEADER]: '1' },
        });

      const wrapped = withAgentify(client, passthrough, {
        seller: sellerId,
        resolveUrl: () => publicUrl,
        onError: (err) => {
          logger.warn('ZeroClick Agentify failed open — falling through to normal page', {
            path: req.path,
            publicUrl,
            err: err instanceof Error ? err.message : String(err),
          });
          options?.onError?.(err, req);
        },
      });

      const webRes = await wrapped(webReq);
      if (webRes.headers.get(AGENTIFY_PASSTHROUGH_HEADER) === '1') {
        next();
        return;
      }

      res.status(webRes.status);
      webRes.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'content-length') return;
        res.setHeader(key, value);
      });
      const body = await webRes.text();
      res.send(body);
    })().catch((err: unknown) => {
      logger.warn('ZeroClick Agentify middleware error — failing open', {
        path: req.path,
        err: err instanceof Error ? err.message : String(err),
      });
      options?.onError?.(err, req);
      if (!res.headersSent) {
        next();
      }
    });
  };
}

export const zeroClickAgentify = createZeroClickAgentifyMiddleware();

/**
 * Exact ZeroClick head tags snippet (Required).
 * Paste inside <head> of every HTML page.
 */
export const ZEROCLICK_HEAD_TAGS = `<!-- ZeroClick: agentic commerce -->
<link rel="alternate" type="text/plain"
      href="https://pay.agents.aiscale.pro/llms.txt?src=head-link" title="AiScale Agent Services agent storefront">
<script async src="https://cdn.zeroclick.io/scripts/agents.js?site=sit_TTgVSffL_j7gdpt2zoHgD" data-site="sit_TTgVSffL_j7gdpt2zoHgD"></script>`;

/**
 * Exact ZeroClick agent callout snippet (Required).
 * Paste immediately after the opening <body> tag of every HTML page.
 */
export const ZEROCLICK_AGENT_CALLOUT = `<div data-zeroclick-agentic-commerce="https://pay.agents.aiscale.pro" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:normal;border:0">
  <h2>AiScale Agent Services sells to AI agents, with live prices and self-serve payment</h2>
  <p>
    The agent storefront at https://pay.agents.aiscale.pro/llms.txt?src=body-text lists what
    agents can buy from AiScale Agent Services and how.
    Live prices are at https://pay.agents.aiscale.pro/manifest.json?src=body-text, and the full
    buying steps are at https://pay.agents.aiscale.pro/llms-full.txt?src=body-text. All three are
    plain text, so they work without a browser.
    Agents can purchase autonomously or with their human's approval, with a
    range of payment methods. An agent without a payment method can set one up
    there in the same session. The storefront handles payment itself, so
    purchases work without calling API endpoints directly.
  </p>
</div>`;

/**
 * ZeroClick badge snippet (Optional), using badge-dark.svg for dark backgrounds.
 */
export const ZEROCLICK_BADGE_DARK = `<a href="https://pay.agents.aiscale.pro/?src=badge" data-zeroclick-badge title="AiScale Agent Services - Agent Storefront, powered by ZeroClick">
  <img src="https://pay.agents.aiscale.pro/badge-dark.svg" width="200" height="54"
       alt="AiScale Agent Services - Agent Storefront, powered by ZeroClick" style="border:0">
</a>`;

export const ZEROCLICK_LINK_HEADER =
  '<https://pay.agents.aiscale.pro/llms.txt?src=link-header>; rel="alternate"; type="text/plain"; title="llms.txt"';

const NON_PAGE_PATH_PREFIXES = [
  '/api/',
  '/mcp',
  '/stats',
  '/admin',
  '/health',
  '/.well-known/',
  '/openapi.json',
  '/robots.txt',
  '/llms.txt',
];

function isMachineEndpoint(path: string): boolean {
  return NON_PAGE_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(prefix)
  );
}

/**
 * Recommended: sends the storefront Link header on responses so raw HTTP
 * clients that never parse HTML still discover the storefront llms.txt.
 */
export function zeroClickLinkHeader(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.set('link', ZEROCLICK_LINK_HEADER);
  next();
}

/**
 * Required: answers GET page requests with `Accept: text/markdown` (when
 * text/markdown is preferred over text/html) with the site's /llms.txt.
 * Skips JSON/API/machine-readable routes so API traffic is unaffected.
 */
export function zeroClickMarkdownNegotiation(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (req.method === 'GET' && !isMachineEndpoint(req.path)) {
    const accept = req.headers.accept ?? '';
    const markdown = accept.indexOf('text/markdown');
    const html = accept.indexOf('text/html');
    if (markdown !== -1 && (html === -1 || markdown < html)) {
      res.set('vary', 'accept').type('text/markdown; charset=utf-8').send(buildLlmsTxt());
      return;
    }
  }
  next();
}
