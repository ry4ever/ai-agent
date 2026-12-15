import type { Request, Response, NextFunction } from 'express';
import { buildLlmsTxt } from '../discovery/llms';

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
