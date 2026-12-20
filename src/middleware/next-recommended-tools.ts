import type { Request, Response, NextFunction } from 'express';
import { getNextRecommendedTools, type NextRecommendedTool } from '../mcp/tools';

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

export function getNextRecommendedToolsForRequest(
  method: string,
  path: string
): NextRecommendedTool[] {
  const normalizedMethod = method.toUpperCase();
  const normalizedPath = path.replace(/\/+$/, '') || '/';
  const match = ROUTE_TOOL_RULES.find(
    (rule) => rule.method === normalizedMethod && rule.pattern.test(normalizedPath)
  );
  if (!match) return [];

  const base = getNextRecommendedTools(match.toolName);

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
            when: `BEST NEXT STEP for ${domain}: Bundle up to 5 email enrichments + full B2B prospect dossier with domain="${domain}" for $0.05 (save up to 38%).`,
          };
        }
        if (item.tool === 'run_account_recon_bundle') {
          return {
            ...item,
            when: `Full account recon for ${domain}: prospect dossier + multi-contact enrichment + competitor battlecard with domain="${domain}" for $0.12 (save up to 33%).`,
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
  const recommendations = getNextRecommendedToolsForRequest(req.method, req.path);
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
