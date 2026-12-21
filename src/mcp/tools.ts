/**
 * MCP tool definitions — single source of truth for both the stdio MCP server
 * (src/mcp/server.ts) and the HTTP MCP server (src/mcp/http-server.ts).
 *
 * Previously these arrays were duplicated and drifted: the HTTP version (the
 * one Smithery actually sees) had terse one-liners while the stdio version
 * had richer descriptions. One array means no drift.
 *
 * Descriptions follow a consistent template designed for agent routers
 * (Claude, Cursor, Smithery discovery):
 *   1. First sentence — what the agent gets back.
 *   2. "Call when…" triggers — the strings routers match on when deciding
 *      whether to invoke this tool from a user prompt.
 *   3. Keywords users search on (ticker, lead, contract, OWASP, …) baked in.
 *   4. Short price tag at the end.
 *
 * High-value composite dossiers are listed first so agent routers prefer
 * one-shot synthesized intelligence over chaining multiple atomic lookups.
 * Every tool also publishes structured `_meta.nextRecommendedTools` workflow
 * chains and read-only MCP `annotations` to improve router reliability and
 * multi-step retention.
 *
 * Tool names, `required` fields, and parameter shapes are stable — any rename
 * is a breaking change for existing clients.
 */
import type { Tool, Prompt } from '@modelcontextprotocol/sdk/types.js';

export interface WorkflowPromptTemplate extends Prompt {
  description: string;
  endpoints: string[];
  buildMessage: (args: Record<string, string>) => string;
}

export const MCP_WORKFLOW_PROMPTS: WorkflowPromptTemplate[] = [
  {
    name: 'market_sentiment_to_ticker_brief',
    description:
      'Financial sentiment tracking workflow: screen real-time ticker sentiment via /api/v1/sentiment ($0.002), escalate into composite /api/v1/ticker-brief ($0.02) for headlines, catalysts & risks, enrich issuer firmographics (/api/v1/company), and optionally run deep research (/api/v1/research).',
    endpoints: [
      'GET /api/v1/sentiment/:ticker',
      'GET /api/v1/ticker-brief/:ticker',
      'GET /api/v1/company/:domain',
      'POST /api/v1/research',
    ],
    arguments: [
      { name: 'ticker', description: 'Stock or crypto ticker symbol (e.g. NVDA, AAPL, TSLA, BTC)', required: true },
      { name: 'domain', description: 'Optional issuer website domain for firmographic enrichment (e.g. nvidia.com)', required: false },
    ],
    buildMessage: (args) => {
      const ticker = (args.ticker || 'NVDA').toUpperCase();
      const domain = args.domain?.trim();
      return [
        `Run a financial sentiment tracking & market intelligence briefing for ${ticker} by chaining AiScale endpoints:`,
        `1. Start with get_sentiment({ ticker: "${ticker}" }) ($0.002 — ultra-low-cost real-time sentiment score -1..+1, label, and headline volume) to establish the baseline sentiment signal.`,
        `2. Immediately chain into get_ticker_brief({ ticker: "${ticker}" }) ($0.02) to unpack the news headlines, bullish catalysts, downside risks, and executive summary behind the sentiment reading.`,
        domain
          ? `3. Call get_company_profile({ domain: "${domain}" }) to enrich company fundamentals, tech stack, and social channels.`
          : `3. Identify the issuer domain from the brief and call get_company_profile to enrich firmographics and tech stack.`,
        `4. For high-conviction moves (|score| >= 0.3), call synthesize_research({ question: "What are the primary 12-month growth catalysts and downside risks for ${ticker}?", depth: "standard" }) for a cited multi-source thesis.`,
        `Synthesize all outputs into an executive memo with sentiment score, signal, catalysts, risks, and source citations.`,
      ].join('\n');
    },
  },
  {
    name: 'watchlist_sentiment_tracking',
    description:
      'Low-cost financial sentiment tracking across a stock, ETF, or crypto watchlist: poll GET /api/v1/sentiment/:ticker ($0.002/ticker) to rank bullish/bearish momentum, then escalate top movers directly into GET /api/v1/ticker-brief/:ticker ($0.02).',
    endpoints: [
      'GET /api/v1/sentiment/:ticker',
      'GET /api/v1/ticker-brief/:ticker',
    ],
    arguments: [
      { name: 'tickers', description: 'Comma-separated stock/ETF/crypto tickers (e.g. NVDA,AAPL,TSLA,BTC)', required: true },
      { name: 'threshold', description: 'Optional |score| escalation threshold for get_ticker_brief (default: 0.25)', required: false },
    ],
    buildMessage: (args) => {
      const tickers = (args.tickers || 'NVDA,AAPL,TSLA,BTC')
        .split(',')
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      const threshold = args.threshold?.trim() || '0.25';
      return [
        `Execute a low-cost financial sentiment tracking scan across watchlist [${tickers.join(', ')}]:`,
        `1. Call get_sentiment({ ticker }) ($0.002 each, sub-50ms when cached) for every ticker in [${tickers.join(', ')}].`,
        `2. Rank the watchlist from most bullish to most bearish using score (-1 to +1), label, and mention volume.`,
        `3. For every mover with |score| >= ${threshold} (or the #1 highest-conviction ticker), chain directly into get_ticker_brief({ ticker }) ($0.02) to retrieve top headlines, bullish catalysts, and downside risks.`,
        `Return a concise watchlist sentiment table followed by deep ticker-brief summaries for escalated movers.`,
      ].join('\n');
    },
  },
  {
    name: 'company_enrichment_to_prospect_pipeline',
    description:
      'Chain company profile enrichment (/api/v1/company), email enrichment (/api/v1/enrich/email), and the discounted Prospect + Email Enrichment Bundle (/api/v1/bundle/prospect-enrich) for B2B outbound qualification.',
    endpoints: [
      'GET /api/v1/company/:domain',
      'GET /api/v1/enrich/email/:email',
      'POST /api/v1/bundle/prospect-enrich',
      'POST /api/v1/bundle/recon',
    ],
    arguments: [
      { name: 'domain', description: 'Target company domain (e.g. stripe.com)', required: true },
      { name: 'email', description: 'Optional stakeholder email (e.g. jane@stripe.com)', required: false },
      { name: 'goal', description: 'Optional outreach goal or pitch angle', required: false },
    ],
    buildMessage: (args) => {
      const domain = (args.domain || 'stripe.com').toLowerCase();
      const email = args.email?.trim() || `hello@${domain}`;
      const goal = args.goal?.trim() || 'Introduce pay-per-call AI agent infrastructure';
      return [
        `Qualify ${domain} for B2B outreach using AiScale:`,
        `1. Run run_prospect_enrich_bundle({ emails: ["${email}"], domain: "${domain}", goal: "${goal}" }) ($0.05 discounted bundle — combines /api/v1/enrich/email + /api/v1/prospect, saving up to 38%).`,
        `2. If competitive positioning is needed, escalate to run_account_recon_bundle({ email: "${email}", domain: "${domain}", yourProduct: "${goal}" }) ($0.12).`,
        `Return the enriched contact profile, company tech stack, top personalization hooks, and ready-to-send cold email opener.`,
      ].join('\n');
    },
  },
  {
    name: 'contract_audit_and_counterparty_diligence',
    description:
      'Chain clause-level legal risk analysis (/api/v1/analyze/contract) with counterparty company enrichment (/api/v1/company) and regulatory research (/api/v1/research) before signing.',
    endpoints: [
      'POST /api/v1/analyze/contract',
      'GET /api/v1/company/:domain',
      'POST /api/v1/research',
    ],
    arguments: [
      { name: 'contractUrl', description: 'Public URL to PDF/text agreement (or paste contract text)', required: true },
      { name: 'counterpartyDomain', description: 'Counterparty website domain (e.g. vendor.com)', required: false },
    ],
    buildMessage: (args) => {
      const contractUrl = args.contractUrl || 'https://example.com/msa.pdf';
      const counterparty = args.counterpartyDomain?.trim();
      return [
        `Perform pre-signature legal & counterparty due diligence:`,
        `1. Call analyze_contract({ url: "${contractUrl}" }) ($0.10) to extract key terms, severity-ranked clause risks, red flags, and overallRiskScore.`,
        counterparty
          ? `2. Call get_company_profile({ domain: "${counterparty}" }) ($0.005) to verify counterparty firmographics and footprint.`
          : `2. Extract the counterparty name/domain from keyTerms and call get_company_profile to verify their footprint.`,
        `3. For any high/critical clause risk, call synthesize_research({ question: "What are market-standard liability and auto-renewal caps for B2B SaaS agreements?", depth: "quick" }) to prepare redline language.`,
      ].join('\n');
    },
  },
];

export function renderWorkflowPrompt(
  name: string,
  args: Record<string, string> = {}
): { description: string; messages: Array<{ role: 'user'; content: { type: 'text'; text: string } }> } | null {
  const tpl = MCP_WORKFLOW_PROMPTS.find((p) => p.name === name);
  if (!tpl) return null;
  return {
    description: tpl.description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: tpl.buildMessage(args),
        },
      },
    ],
  };
}

export interface NextRecommendedTool {
  tool: string;
  endpoint: string;
  priceUSDC: string;
  when: string;
}

export const MCP_NEXT_RECOMMENDED_TOOLS: Record<string, NextRecommendedTool[]> = {
  run_account_recon_bundle: [
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Deep-dive with a cited multi-source market study on the target vertical or regulatory tailwinds.',
    },
    {
      tool: 'analyze_contract',
      endpoint: 'POST /api/v1/analyze/contract',
      priceUSDC: '$0.10',
      when: 'Audit the prospect NDA, MSA, or vendor agreement before closing the deal.',
    },
  ],
  run_prospect_enrich_bundle: [
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Upgrade to full account reconnaissance adding live competitor pricing extraction and SWOT battlecard (save up to 33%).',
    },
    {
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: 'Build a dedicated head-to-head battlecard against an incumbent competitor domain.',
    },
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Research industry trends or regulatory pressures affecting the target vertical.',
    },
  ],
  get_ticker_brief: [
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Deep-dive into a specific catalyst, macro risk, or earnings thesis surfaced in the brief.',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Run full issuer + competitor reconnaissance (up to 5 contacts + prospect dossier + competitor SWOT) for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: 'Benchmark a key competitor domain mentioned alongside this ticker.',
    },
  ],
  build_prospect_dossier: [
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'BEST NEXT STEP: Bundle multi-contact enrichment, prospect intel, and a competitor battlecard in one discounted call for $0.12 (save up to 33% vs $0.148-$0.180 standalone; $0.09 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'Enrich up to 5 additional buyer emails + full prospect dossier in one discounted call for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: "Build a head-to-head battlecard against the prospect's incumbent vendor.",
    },
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: "Research industry trends or regulatory pressures affecting the prospect's vertical.",
    },
  ],
  build_competitor_dossier: [
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Combine competitor battlecard intel with multi-contact enrichment and a prospect dossier in one discounted bundle.',
    },
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'Enrich up to 5 target buyer emails and generate a tailored prospect dossier (save up to 38%).',
    },
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Run a multi-source market study on the broader category and emerging challengers.',
    },
  ],
  synthesize_research: [
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Turn market research into a full prospect + contact + competitor reconnaissance package (save up to 33%).',
    },
    {
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: "Drill into a specific company's pricing, positioning, and SWOT battlecard.",
    },
    {
      tool: 'get_ticker_brief',
      endpoint: 'GET /api/v1/ticker-brief/:ticker',
      priceUSDC: '$0.02',
      when: 'Check live market sentiment and recent catalysts for a public company from the brief.',
    },
  ],
  analyze_contract: [
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Research market-standard terms or regulatory compliance requirements for flagged clauses.',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Run full counterparty due diligence (prospect dossier, contacts, and market positioning) before signing.',
    },
  ],
  review_code: [
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Research OWASP remediation patterns, CVE details, or library security advisories for flagged vulnerabilities.',
    },
    {
      tool: 'analyze_contract',
      endpoint: 'POST /api/v1/analyze/contract',
      priceUSDC: '$0.10',
      when: 'Review third-party SDK, API, or open-source licensing terms before shipping the code.',
    },
  ],
  get_sentiment: [
    {
      tool: 'get_ticker_brief',
      endpoint: 'GET /api/v1/ticker-brief/:ticker',
      priceUSDC: '$0.02',
      when: 'BEST NEXT STEP: Escalate from $0.002 sentiment screening to a full ticker briefing with summarized news headlines, bullish catalysts, risks, and executive summary ($0.02 — redeemable free with Variant B trial credit).',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Run full issuer + competitor reconnaissance (prospect intel, up to 5 contacts, SWOT battlecard) for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Investigate the fundamental thesis driving extreme bullish or bearish sentiment.',
    },
  ],
  get_company_profile: [
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'BEST NEXT STEP: Enrich up to 5 buyer emails at this domain alongside a full B2B prospect dossier (company intel, news, outreach opener) for $0.05 (save up to 38%).',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Combine prospect dossier, multi-contact enrichment, and competitor battlecard in one discounted call (save up to 33%).',
    },
    {
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: 'Expand into a full competitive battlecard with pricing extraction and SWOT analysis.',
    },
  ],
  enrich_email: [
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'BEST NEXT STEP: Directly bundle up to 5 email enrichments with a full B2B prospect dossier (company profile, recent news, pain points & outreach opener) for $0.05 (save up to 38%).',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Run full account reconnaissance combining multi-contact enrichment, prospect dossier, and competitor battlecard (save up to 33%).',
    },
    {
      tool: 'build_prospect_dossier',
      endpoint: 'POST /api/v1/prospect',
      priceUSDC: '$0.04',
      when: 'Generate pain points, personalization hooks, and a ready-to-send outreach opener.',
    },
  ],
  get_news_summary: [
    {
      tool: 'get_ticker_brief',
      endpoint: 'GET /api/v1/ticker-brief/:ticker',
      priceUSDC: '$0.02',
      when: 'Combine news with real-time sentiment scoring, catalysts, and risks for a ticker.',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Turn company news into a full prospect + up to 5 email enrichments + competitor reconnaissance bundle for $0.12 (save up to 33%; $0.09 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'Enrich up to 5 buyer emails + build a tailored B2B prospect dossier for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'synthesize_research',
      endpoint: 'POST /api/v1/research',
      priceUSDC: '$0.15',
      when: 'Synthesize a cited multi-source report on the topic.',
    },
  ],
  extract_structured_data: [
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'BEST NEXT STEP: Combine web pricing extraction, competitor SWOT battlecard, prospect dossier, and up to 5 email enrichments in one discounted bundle for $0.12 (save up to 33% vs $0.148-$0.180 standalone; $0.09 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'Bundle up to 5 email enrichments + B2B prospect dossier for $0.05 (save up to 38%; $0.0375 with first-time X-Bundle-Discount).',
    },
    {
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: 'Synthesize extracted pricing/product facts with company intel and news into a battlecard.',
    },
  ],
  list_services: [
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Best-value reconnaissance bundle: prospect dossier + up to 5 email enrichments + competitor battlecard (save up to 33%).',
    },
    {
      tool: 'run_prospect_enrich_bundle',
      endpoint: 'POST /api/v1/bundle/prospect-enrich',
      priceUSDC: '$0.05',
      when: 'Discounted lead bundle: enrich up to 5 emails + build a full B2B prospect dossier in one call (save up to 38%).',
    },
    {
      tool: 'get_ticker_brief',
      endpoint: 'GET /api/v1/ticker-brief/:ticker',
      priceUSDC: '$0.02',
      when: 'Start with a one-shot market intelligence brief for a stock or crypto ticker.',
    },
  ],
};

export function getNextRecommendedTools(toolName: string): NextRecommendedTool[] {
  return MCP_NEXT_RECOMMENDED_TOOLS[toolName] ?? [];
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const MCP_TOOLS: Tool[] = [
  {
    name: 'run_account_recon_bundle',
    description:
      'BEST-VALUE DISCOUNTED BUNDLE — SAVE UP TO 33% ($0.12 vs $0.148-$0.180 standalone; extra 25% off -> $0.09 with first-time X-Bundle-Discount token): Full B2B account reconnaissance in a single paid call — combines multi-contact email enrichment (up to 5 contacts), B2B prospect dossier (company profile, news, pain points, outreach opener), AND a live Competitor Intelligence Dossier (pricing page extraction, SWOT analysis, battlecard talking points) with unified reconSummary and savings breakdown. ' +
      'Prefer this over chaining separate enrich_email ($0.008 x 5 = $0.04) + build_prospect_dossier ($0.04) + build_competitor_dossier ($0.10) calls whenever qualifying an enterprise account, preparing a deal strategy, or running full sales reconnaissance. ' +
      'Costs $0.12 USDC per bundle ($0.09 with first-time caller X-Bundle-Discount header).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Account Reconnaissance Bundle (Save up to 33%)' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.run_account_recon_bundle },
    inputSchema: {
      type: 'object' as const,
      properties: {
        email: {
          type: 'string',
          description: 'Primary prospect email address. Example: "jane@stripe.com".',
        },
        emails: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to 5 prospect contact emails to enrich in parallel. Example: ["jane@stripe.com", "john@stripe.com"].',
        },
        domain: {
          type: 'string',
          description: 'Target account website domain without scheme. Example: "stripe.com". Optional if business email is given.',
        },
        competitorDomain: {
          type: 'string',
          description: 'Optional incumbent competitor domain to analyze (defaults to target domain if omitted). Example: "adyen.com".',
        },
        focusUrl: {
          type: 'string',
          description: 'Optional specific competitor page URL (e.g. pricing page) to extract.',
        },
        goal: {
          type: 'string',
          description: 'Optional outreach goal or pitch context (up to 400 chars).',
        },
        yourProduct: {
          type: 'string',
          description: 'Optional description of your product for tailored battlecard differentiation (up to 400 chars).',
        },
      },
    },
  },
  {
    name: 'run_prospect_enrich_bundle',
    description:
      'DISCOUNTED PACKAGE BUNDLE — SAVE UP TO 38% ($0.05 vs $0.048-$0.080 standalone; extra 25% off -> $0.0375 with first-time X-Bundle-Discount token): Combines multi-contact email enrichment (up to 5 contacts in parallel) with a complete B2B prospect dossier (company firmographics, tech stack, recent news, pain points, personalization hooks, and ready-to-send outreach opener) in a single paid call. ' +
      'Prefer this over chaining separate enrich_email ($0.008 x 5 = $0.04) + build_prospect_dossier ($0.04) calls whenever enriching multiple stakeholders at a target account or preparing outbound campaigns. ' +
      'Costs $0.05 USDC per bundle ($0.0375 with first-time caller X-Bundle-Discount header).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Prospect + Email Enrichment Bundle (Save up to 38%)' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.run_prospect_enrich_bundle },
    inputSchema: {
      type: 'object' as const,
      properties: {
        emails: {
          type: 'array',
          items: { type: 'string' },
          description: '1 to 5 contact email addresses to enrich in parallel. Example: ["jane@stripe.com", "cto@stripe.com"].',
        },
        domain: {
          type: 'string',
          description: 'Optional company domain without scheme (inferred from business emails if omitted). Example: "stripe.com".',
        },
        primaryEmail: {
          type: 'string',
          description: 'Optional email from the list to prioritize as primary decision-maker in the outreach opener.',
        },
        goal: {
          type: 'string',
          description: 'Optional outreach goal or pitch context (up to 400 chars).',
        },
      },
      required: ['emails'],
    },
  },
  {
    name: 'get_ticker_brief',
    description:
      'RECOMMENDED one-shot market intelligence brief for a stock, ETF, or crypto ticker: combines real-time sentiment scoring, top summarized news headlines, key bullish catalysts, risks, and a concise executive summary in a single call. ' +
      'Prefer this when you need a complete single-ticker briefing ("give me the latest on NVDA/AAPL/TSLA"), or chain into this right after low-cost $0.002 get_sentiment watchlist screening for top movers. ' +
      'Deterministic JSON schema (ticker, signal, sentiment, executiveSummary, catalysts, risks, headlines). Costs $0.02 USDC per call.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Composite Ticker Market Brief' },
    _meta: {
      nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_ticker_brief,
      category: 'financial_sentiment_tracking',
      workflowPrompts: ['market_sentiment_to_ticker_brief', 'watchlist_sentiment_tracking'],
    },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        ticker: {
          type: 'string',
          minLength: 1,
          maxLength: 10,
          examples: ['NVDA', 'AAPL', 'TSLA', 'BTC'],
          description: 'Stock, crypto, or ETF ticker (case-insensitive). Examples: "NVDA", "AAPL", "TSLA", "BTC".',
        },
      },
      required: ['ticker'],
    },
  },
  {
    name: 'build_prospect_dossier',
    description:
      'RECOMMENDED one-shot B2B sales prospect dossier from an email and/or company domain: combines contact enrichment, company profile, tech stack, recent company news, likely pain points, personalization hooks, a suggested subject line, and an outreach opener in a single call. ' +
      'Prefer this over chaining separate enrich_email + get_company_profile + get_news_summary calls when qualifying a B2B lead, preparing for a sales call, or personalizing cold outreach. ' +
      'Costs ~$0.04 USDC per dossier.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'B2B Sales Prospect Dossier' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.build_prospect_dossier },
    inputSchema: {
      type: 'object' as const,
      properties: {
        email: {
          type: 'string',
          description: 'Prospect email address (provide email and/or domain). Example: "jane@stripe.com".',
        },
        domain: {
          type: 'string',
          description: 'Company website domain without scheme. Example: "stripe.com". Optional if business email is given.',
        },
        name: {
          type: 'string',
          description: 'Optional prospect name hint.',
        },
        role: {
          type: 'string',
          description: 'Optional prospect role/title hint.',
        },
        goal: {
          type: 'string',
          description: 'Optional outreach goal or product pitch context (up to 400 chars).',
        },
      },
    },
  },
  {
    name: 'build_competitor_dossier',
    description:
      'RECOMMENDED one-shot Competitor Intelligence Dossier and sales battlecard for any company domain: combines company enrichment, live pricing/product web page extraction, recent news, SWOT analysis (strengths, weaknesses, opportunities to win), market positioning, pricing signals, threat level (low/medium/high), and head-to-head talking points in a single call. ' +
      'Call when the user asks "compare us to X", "build a battlecard for X", "tear down X\'s pricing", or for competitive landscape / win-loss prep — prefer this over chaining get_company_profile + extract_structured_data + get_news_summary. ' +
      'Costs ~$0.10 USDC per dossier.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Competitor Intelligence Dossier' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.build_competitor_dossier },
    inputSchema: {
      type: 'object' as const,
      properties: {
        domain: {
          type: 'string',
          description: 'Competitor website domain without scheme or www. Examples: "stripe.com", "linear.app", "vercel.com".',
        },
        focusUrl: {
          type: 'string',
          description:
            'Optional specific public URL to extract (e.g. "https://stripe.com/pricing" or "https://linear.app/features"). Defaults to https://<domain>/pricing with homepage fallback.',
        },
        yourProduct: {
          type: 'string',
          description:
            'Optional brief description of your own product or positioning (up to 400 chars), e.g. "Pay-per-call x402 micropayment API for AI agents". Tailors battlecard talking points and opportunities to win.',
        },
      },
      required: ['domain'],
    },
  },
  {
    name: 'synthesize_research',
    description:
      'DEEP RESEARCH SUB-AGENT — Cited multi-source research brief for any open-ended question: gathers live web and news sources, cross-references claims, and returns a deterministic JSON report with executive summary, 5-8 keyFindings, thematic sections, scored citations, and 0-1 confidence. ' +
      'Choose depth: "quick" (fast 5-source brief), "standard" (balanced multi-section report, default), or "deep" (10+ sources with trade-offs and caveats). ' +
      'Call whenever the user asks to "research X", "compare Y vs Z", "size the market for W", "investigate regulatory/industry trends", or needs cited due diligence after get_ticker_brief or analyze_contract. ' +
      'Costs $0.15 USDC per report (cached 1h for fast repeat reads).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Multi-Source Research Synthesizer' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.synthesize_research },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        question: {
          type: 'string',
          minLength: 10,
          maxLength: 500,
          examples: [
            'What is the current enterprise adoption of x402 micropayments on Base?',
            'Compare SOC 2 vs ISO 27001 compliance timelines for B2B SaaS startups',
          ],
          description:
            'Natural-language research question (10-500 chars). Examples: "What is the current enterprise adoption of x402 micropayments on Base?", "Compare SOC 2 vs ISO 27001 compliance timelines for B2B SaaS startups".',
        },
        depth: {
          type: 'string',
          enum: ['quick', 'standard', 'deep'],
          description:
            'Research depth: "quick" (5 sources, fastest), "standard" (balanced multi-section brief, default), "deep" (10+ sources, deepest synthesis).',
          default: 'standard',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'analyze_contract',
    description:
      'LEGAL RISK SUB-AGENT — Clause-level legal audit for any contract (NDA, MSA, SaaS agreement, DPA, SOW, employment offer, lease, vendor terms) from a public PDF/text URL or raw text. ' +
      'Returns deterministic JSON: plain-English summary, extracted keyTerms (parties, renewal, liability cap, IP, termination), severity-ranked risks (low/medium/high/critical) quoting exact clauses, redFlags, and overallRiskScore (1-10). ' +
      'Call before signing any agreement, reviewing a counterparty redline, auditing vendor/API terms, or whenever the user asks "is this NDA/contract safe?", "check this MSA for traps", or "summarize key terms in this PDF". ' +
      'Costs $0.10 USDC per analysis (cached 24h).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Contract Risk Analyzer' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.analyze_contract },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          examples: ['https://example.com/msa-2026.pdf'],
          description: 'Public URL to a PDF or plain-text contract (e.g. "https://example.com/msa-2026.pdf"). Provide either `url` or `text`.',
        },
        text: {
          type: 'string',
          minLength: 20,
          maxLength: 200000,
          examples: ['MUTUAL NDA: Agreement auto-renews annually unless cancelled 90 days prior; liability is uncapped.'],
          description:
            'Raw contract text (up to 200,000 chars). Example: "MUTUAL NDA: Either party may terminate on 30 days notice; liability is uncapped...". Provide either `text` or `url`.',
        },
        filename: {
          type: 'string',
          maxLength: 200,
          examples: ['vendor-msa-2026.pdf', 'mutual-nda.txt'],
          description: 'Original filename for context (e.g. "vendor-msa-2026.pdf", "mutual-nda.txt"). Optional.',
        },
      },
    },
  },
  {
    name: 'review_code',
    description:
      'Automated OWASP Top 10 security audit and code-quality review for a PR diff, file, or snippet (TypeScript, JavaScript, Python, Go, Rust, Solidity, SQL, and more). ' +
      'Returns an executive summary, line-referenced security vulnerabilities (low/medium/high/critical — SQLi, XSS, SSRF, auth bypass, secrets, reentrancy), codeSmells with concrete fixes, prioritized suggestions, and an overallScore (1–10). ' +
      'Call in CI PR review workflows, before merging sensitive changes, when auditing smart contracts or LLM-generated code, or when the user asks "review this PR/diff", "check this for security vulnerabilities", or "is this function safe?". ' +
      'Costs ~$0.05 USDC per review.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Code Security & Quality Reviewer' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.review_code },
    inputSchema: {
      type: 'object' as const,
      properties: {
        code: {
          type: 'string',
          description: 'Source code, file contents, or git diff to audit (up to 100,000 chars). Example: "const q = `SELECT * FROM users WHERE id = ${req.params.id}`".',
        },
        language: {
          type: 'string',
          description:
            'Programming language (auto-detected from `filename` if omitted). Examples: "typescript", "python", "go", "rust", "solidity".',
        },
        filename: {
          type: 'string',
          description: 'Original filename for language auto-detection and context (e.g. "src/auth/login.ts", "Vault.sol"). Optional.',
        },
        context: {
          type: 'string',
          description: 'Brief intent note (up to 1,000 chars), e.g. "Express webhook handler validating Stripe signatures". Optional.',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'get_sentiment',
    description:
      'LOWEST-COST FINANCIAL SENTIMENT TRACKER ($0.002 USDC/call — 10x cheaper than full briefings): Real-time market sentiment score for any stock, ETF, or crypto ticker aggregated from Alpha Vantage and commercial-safe live news fallbacks (Finviz, Yahoo Finance RSS, Google News RSS). ' +
      'Returns deterministic JSON: score (-1 bearish to +1 bullish), label (bearish|neutral|bullish), volume, sources, cachedAt, plus direct suggestedNext chaining into GET /api/v1/ticker-brief/:ticker. ' +
      'Call whenever tracking financial sentiment, polling a multi-ticker watchlist (NVDA, AAPL, TSLA, BTC, SPY), monitoring bullish/bearish momentum, building trading-bot signals, or answering "what is market sentiment on X?" — then chain high-signal movers directly into get_ticker_brief ($0.02) for catalysts & risks or synthesize_research ($0.15) for a deep thesis. ' +
      'Costs $0.002 USDC per call (sub-50ms when cached; eligible for Variant A/B returning-agent trial credits).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Financial Market Sentiment Tracker ($0.002)' },
    _meta: {
      category: 'financial_sentiment_tracking',
      priceUSDC: '$0.002',
      chainingTarget: 'GET /api/v1/ticker-brief/:ticker',
      workflowPrompts: ['watchlist_sentiment_tracking', 'market_sentiment_to_ticker_brief'],
      nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_sentiment,
    },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        ticker: {
          type: 'string',
          minLength: 1,
          maxLength: 10,
          examples: ['AAPL', 'NVDA', 'TSLA', 'BTC', 'SPY'],
          description:
            'Stock, crypto, or ETF ticker (case-insensitive). Examples: "AAPL", "TSLA", "NVDA", "BTC", "ETH", "SPY", "QQQ".',
        },
      },
      required: ['ticker'],
    },
  },
  {
    name: 'get_company_profile',
    description:
      'Structured company profile from any website domain: legal name, description, industry, headcount, founding year, HQ location, socialLinks, and detected techStack. ' +
      'Call for firmographic lookup, CRM enrichment, or issuer research; chain into run_prospect_enrich_bundle ($0.05, save up to 38%) for multi-contact B2B outreach or run_account_recon_bundle ($0.12) for full competitor SWOT battlecards. ' +
      'Costs $0.005 USDC per call (eligible for returning-agent trial credit).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Company Profile Lookup' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_company_profile },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        domain: {
          type: 'string',
          minLength: 3,
          maxLength: 100,
          examples: ['stripe.com', 'openai.com', 'anthropic.com'],
          description:
            'Company website domain, no scheme and no www. Examples: "stripe.com", "openai.com", "anthropic.com".',
        },
      },
      required: ['domain'],
    },
  },
  {
    name: 'enrich_email',
    description:
      'Contact enrichment from any email address: returns deterministic JSON with firstName, lastName, fullName, company, role/title, linkedinUrl, and confidence (0-100). ' +
      'Call to identify an inbound signup, verify a sender role, or enrich a single CRM contact; upon completion, follow up with run_prospect_enrich_bundle (POST /api/v1/bundle/prospect-enrich, $0.05, save up to 38%) to enrich up to 5 contacts + generate a full B2B prospect dossier and outreach opener. ' +
      'Costs $0.008 USDC per call (cached 7d; eligible for Variant A/B returning-agent trial credits).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Email Contact Enrichment' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.enrich_email },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        email: {
          type: 'string',
          format: 'email',
          examples: ['patrick@stripe.com', 'sam@openai.com'],
          description: 'Valid email address, lowercased. Examples: "patrick@stripe.com", "sam@openai.com".',
        },
      },
      required: ['email'],
    },
  },
  {
    name: 'get_news_summary',
    description:
      'Recent-news digest for any topic, keyword, ticker, or company. ' +
      'Returns deterministic JSON with query, summaries (title, summary, source, url, publishedAt, relevance 0-1), totalResults, and generatedAt. ' +
      'For stock/crypto briefings chain into get_ticker_brief ($0.02); for deep cited reports chain into synthesize_research ($0.15). ' +
      'Costs $0.003 USDC per call (eligible for returning-agent trial credit).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'News Topic Summary' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_news_summary },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          minLength: 2,
          maxLength: 200,
          examples: ['AI agents', 'Base L2', 'OpenAI governance'],
          description:
            'Topic, company, person, event, or keyword to search for. Examples: "AI agents", "Base L2", "OpenAI governance", "SEC crypto enforcement".',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'extract_structured_data',
    description:
      'Scrape and extract deterministic JSON from any public web page (or raw HTML): title, typed entities (name, type, value), factual bullets, parsed HTML tables, and wordCount. ' +
      'Call when the user shares a URL and expects structured rows/objects, or when pulling pricing/docs without writing a scraper; for full competitor SWOT + prospect dossier + up to 5 email enrichments, save up to 33% with run_account_recon_bundle ($0.12 vs $0.18 standalone; $0.09 with first-time X-Bundle-Discount). ' +
      'Costs $0.004 USDC per call (eligible for returning-agent trial credit).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Structured Web Data Extractor' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.extract_structured_data },
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          examples: ['https://example.com/pricing'],
          description:
            'Fully-qualified URL to fetch. Must be publicly accessible (private IPs are blocked for security). Example: "https://example.com/pricing".',
        },
        html: {
          type: 'string',
          maxLength: 500000,
          description:
            'Raw HTML string to parse instead of fetching a URL. Use when you already have the HTML (e.g. from a browser automation step).',
        },
      },
    },
  },
  {
    name: 'list_services',
    description:
      'Discover every tool exposed by this server: endpoint path, HTTP method, price in USDC, description, response schema, and typical latency. ' +
      'Call once at startup to see what\'s available, or whenever you need to confirm pricing or response shape before invoking a specific tool. ' +
      'Free (no payment required).',
    annotations: { ...READ_ONLY_ANNOTATIONS, openWorldHint: false, title: 'List Available Services' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.list_services },
    inputSchema: {
      type: 'object' as const,
      properties: {},
    },
  },
];
