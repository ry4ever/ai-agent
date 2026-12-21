import type { Request, Response, NextFunction } from 'express';
import { getNextRecommendedTools, type NextRecommendedTool } from '../mcp/tools';
import { extractBusinessDomain } from '../utils/email-domain';

export const NEXT_RECOMMENDED_TOOLS_HEADER = 'X-Next-Recommended-Tools';

interface RouteToolRule {
  method: string;
  pattern: RegExp;
  toolName: string;
}

/**
 * Single mapping from paid HTTP routes to their corresponding MCP tool names so
 * HTTP API responses and MCP tool calls share one source of truth for workflow
 * steering (`MCP_NEXT_RECOMMENDED_TOOLS`).
 */
const ROUTE_TOOL_RULES: RouteToolRule[] = [
  { method: 'GET', pattern: /^\/api\/v1\/sentiment\/[^/]+$/, toolName: 'get_sentiment' },
  { method: 'GET', pattern: /^\/api\/v1\/company\/[^/]+$/, toolName: 'get_company_profile' },
  { method: 'GET', pattern: /^\/api\/v1\/enrich\/email\/[^/]+$/, toolName: 'enrich_email' },
  { method: 'GET', pattern: /^\/api\/v1\/news\/summary$/, toolName: 'get_news_summary' },
  { method: 'POST', pattern: /^\/api\/v1\/extract$/, toolName: 'extract_structured_data' },
  { method: 'GET', pattern: /^\/api\/v1\/ticker-brief\/[^/]+$/, toolName: 'get_ticker_brief' },
  { method: 'POST', pattern: /^\/api\/v1\/prospect$/, toolName: 'build_prospect_dossier' },
  { method: 'POST', pattern: /^\/api\/v1\/competitor$/, toolName: 'build_competitor_dossier' },
  { method: 'POST', pattern: /^\/api\/v1\/bundle\/prospect-enrich$/, toolName: 'run_prospect_enrich_bundle' },
  { method: 'POST', pattern: /^\/api\/v1\/bundle\/recon$/, toolName: 'run_account_recon_bundle' },
  { method: 'POST', pattern: /^\/api\/v1\/analyze\/contract$/, toolName: 'analyze_contract' },
  { method: 'POST', pattern: /^\/api\/v1\/review\/code$/, toolName: 'review_code' },
  { method: 'POST', pattern: /^\/api\/v1\/research$/, toolName: 'synthesize_research' },
];

/**
 * Ensures header values strictly contain printable ASCII characters (0x20–0x7E)
 * so Node's HTTP layer never throws ERR_INVALID_CHAR on Unicode punctuation.
 */
function sanitizeHeaderAscii(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, '');
}

export interface RecommendationContext {
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
}

function extractHostnameFromUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.hostname.replace(/^www\./i, '').toLowerCase() || null;
  } catch {
    return null;
  }
}

export function getNextRecommendedToolsForRequest(
  method: string,
  path: string,
  ctx?: RecommendationContext
): NextRecommendedTool[] {
  const normalizedMethod = method.toUpperCase();
  const normalizedPath = path.replace(/\/+$/, '') || '/';
  const match = ROUTE_TOOL_RULES.find(
    (rule) => rule.method === normalizedMethod && rule.pattern.test(normalizedPath)
  );
  if (!match) return [];

  const base = getNextRecommendedTools(match.toolName);

  // Personalize GET /api/v1/sentiment/:ticker with the exact ticker symbol so
  // $0.002 sentiment checks chain directly into GET /api/v1/ticker-brief/:ticker ($0.02).
  if (match.toolName === 'get_sentiment') {
    const rawSegment = normalizedPath.split('/').pop() ?? '';
    let ticker = rawSegment;
    try {
      ticker = decodeURIComponent(rawSegment);
    } catch {
      // Keep raw segment if percent-decoding fails
    }
    ticker = ticker.toUpperCase().trim();
    if (ticker) {
      const briefEndpoint = `GET /api/v1/ticker-brief/${encodeURIComponent(ticker)}`;
      return base.map((item) => {
        if (item.tool === 'get_ticker_brief') {
          return {
            ...item,
            endpoint: briefEndpoint,
            when: `BEST NEXT STEP for ${ticker}: Escalate from $0.002 sentiment to ${briefEndpoint} ($0.02) for summarized news headlines, bullish catalysts, risks, and an executive market briefing.`,
          };
        }
        if (item.tool === 'synthesize_research') {
          return {
            ...item,
            when: `Deep-dive into the fundamental thesis and catalysts driving ${ticker} sentiment ($0.15).`,
          };
        }
        return item;
      });
    }
  }

  // Personalize /api/v1/company/:domain recommendations with the exact target
  // domain so single-call company agents transition directly into the discounted
  // prospect-enrich ($0.05) or recon ($0.12) bundle.
  if (match.toolName === 'get_company_profile') {
    const domain = decodeURIComponent(normalizedPath.split('/').pop() ?? '').trim();
    if (domain) {
      return base.map((item) => {
        if (item.tool === 'run_prospect_enrich_bundle') {
          return {
            ...item,
            when: `BEST NEXT STEP for ${domain}: Bundle up to 5 email enrichments + full B2B prospect dossier with domain="${domain}" for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).`,
          };
        }
        if (item.tool === 'run_account_recon_bundle') {
          return {
            ...item,
            when: `Full account recon for ${domain}: prospect dossier + multi-contact enrichment + competitor battlecard with domain="${domain}" for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).`,
          };
        }
        return item;
      });
    }
  }

  // Personalize /api/v1/enrich/email/:email recommendations with the enriched
  // email (and inferred business domain) so single-call email-enrichment agents
  // transition directly into POST /api/v1/bundle/prospect-enrich ($0.05, 38% off).
  if (match.toolName === 'enrich_email') {
    const rawSegment = normalizedPath.split('/').pop() ?? '';
    let email = rawSegment;
    try {
      email = decodeURIComponent(rawSegment);
    } catch {
      // Keep raw segment if percent-decoding fails
    }
    email = email.toLowerCase().trim();
    if (email) {
      const businessDomain = extractBusinessDomain(email);
      const domainSuffix = businessDomain ? ` at ${businessDomain}` : '';
      const domainArg = businessDomain ? ` and domain="${businessDomain}"` : '';
      return base.map((item) => {
        if (item.tool === 'run_prospect_enrich_bundle') {
          return {
            ...item,
            when: `BEST NEXT STEP for ${email}: Bundle up to 5 email enrichments${domainSuffix} + full B2B prospect dossier with emails=["${email}"]${domainArg} for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).`,
          };
        }
        if (item.tool === 'run_account_recon_bundle') {
          return {
            ...item,
            when: `Full account recon for ${email}: multi-contact enrichment + prospect dossier + competitor battlecard with email="${email}"${domainArg} for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).`,
          };
        }
        if (item.tool === 'build_prospect_dossier') {
          return {
            ...item,
            when: `Generate pain points, personalization hooks, and a ready-to-send outreach opener for ${email} ($0.05).`,
          };
        }
        return item;
      });
    }
  }

  // Personalize POST /api/v1/extract with the extracted URL hostname so agents
  // shift directly into POST /api/v1/bundle/recon ($0.12, save up to 33%).
  if (match.toolName === 'extract_structured_data') {
    const domain = extractHostnameFromUrl(ctx?.body?.url);
    if (domain) {
      return base.map((item) => {
        if (item.tool === 'run_account_recon_bundle') {
          return {
            ...item,
            when: `BEST NEXT STEP for ${domain}: Combine pricing/page extraction + competitor SWOT + prospect dossier + up to 5 email enrichments with domain="${domain}" for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).`,
          };
        }
        if (item.tool === 'run_prospect_enrich_bundle') {
          return {
            ...item,
            when: `Bundle up to 5 email enrichments + B2B prospect dossier for ${domain} with domain="${domain}" for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).`,
          };
        }
        return item;
      });
    }
  }

  // Personalize POST /api/v1/prospect and POST /api/v1/competitor with domain/email
  // so single-dossier callers discover discounted multi-endpoint bundles.
  if (match.toolName === 'build_prospect_dossier' || match.toolName === 'build_competitor_dossier') {
    const rawDomain = typeof ctx?.body?.domain === 'string' ? ctx.body.domain.trim().toLowerCase() : '';
    const rawEmail = typeof ctx?.body?.email === 'string' ? ctx.body.email.trim().toLowerCase() : '';
    const targetDomain = rawDomain || extractBusinessDomain(rawEmail) || '';
    if (targetDomain) {
      return base.map((item) => {
        if (item.tool === 'run_account_recon_bundle') {
          return {
            ...item,
            when: `BEST NEXT STEP for ${targetDomain}: Bundle multi-contact enrichment + prospect intel + competitor SWOT battlecard with domain="${targetDomain}" for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).`,
          };
        }
        if (item.tool === 'run_prospect_enrich_bundle') {
          return {
            ...item,
            when: `Expand outreach at ${targetDomain}: enrich up to 5 buyer emails + full prospect dossier with domain="${targetDomain}" for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).`,
          };
        }
        return item;
      });
    }
  }

  // Personalize GET /api/v1/news/summary?q=... with topic context pointing to recon bundle
  if (match.toolName === 'get_news_summary') {
    const rawQ = ctx?.query?.q;
    const topic = typeof rawQ === 'string' ? rawQ.trim() : '';
    if (topic) {
      return base.map((item) => {
        if (item.tool === 'run_account_recon_bundle') {
          return {
            ...item,
            when: `Turn "${topic}" news into a full prospect + up to 5 email enrichments + competitor battlecard bundle for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).`,
          };
        }
        return item;
      });
    }
  }

  return base;
}

export function formatNextRecommendedToolsHeader(tools: NextRecommendedTool[]): string {
  const sanitized = tools.map((t) => ({
    tool: sanitizeHeaderAscii(t.tool),
    endpoint: sanitizeHeaderAscii(t.endpoint),
    priceUSDC: sanitizeHeaderAscii(t.priceUSDC),
    when: sanitizeHeaderAscii(t.when),
  }));
  return JSON.stringify(sanitized);
}

/**
 * Stamps `X-Next-Recommended-Tools` on successful (2xx) responses from paid
 * `/api/v1/*` endpoints so autonomous HTTP/x402/ZeroClick agents are guided
 * into higher-tier composite dossiers and discounted multi-endpoint bundles
 * without needing to parse endpoint-specific body fields.
 */
export function nextRecommendedToolsHeader(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const recommendations = getNextRecommendedToolsForRequest(req.method, req.path, {
    body: req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : undefined,
    query: req.query && typeof req.query === 'object' ? (req.query as Record<string, unknown>) : undefined,
  });
  if (recommendations.length === 0) {
    next();
    return;
  }

  const headerValue = formatNextRecommendedToolsHeader(recommendations);
  const originalWriteHead = res.writeHead.bind(res);

  res.writeHead = function (this: Response, statusCode: number, ...args: unknown[]) {
    if (
      statusCode >= 200 &&
      statusCode < 300 &&
      !res.headersSent &&
      !res.getHeader(NEXT_RECOMMENDED_TOOLS_HEADER)
    ) {
      res.setHeader(NEXT_RECOMMENDED_TOOLS_HEADER, headerValue);
    }
    return (originalWriteHead as (...a: unknown[]) => Response)(statusCode, ...args);
  } as typeof res.writeHead;

  next();
}
