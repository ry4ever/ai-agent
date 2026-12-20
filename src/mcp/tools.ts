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
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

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
      when: 'Bundle multi-contact enrichment, prospect intel, and a competitor battlecard in one discounted call (save up to 33%).',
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
      when: 'Upgrade to a full ticker briefing with summarized news, bullish catalysts, and risks.',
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
      when: 'Bundle up to 5 email enrichments with a full B2B prospect dossier (company profile, news, outreach opener) at up to 38% off.',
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
      when: 'Turn company news into a full prospect + contact + competitor reconnaissance bundle (save up to 33%).',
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
      tool: 'build_competitor_dossier',
      endpoint: 'POST /api/v1/competitor',
      priceUSDC: '$0.10',
      when: 'Synthesize extracted pricing/product facts with company intel and news into a battlecard.',
    },
    {
      tool: 'run_account_recon_bundle',
      endpoint: 'POST /api/v1/bundle/recon',
      priceUSDC: '$0.12',
      when: 'Combine web pricing extraction, competitor SWOT, prospect dossier, and email enrichment in one discounted bundle.',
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
      'BEST-VALUE DISCOUNTED BUNDLE (save up to 33%): Full B2B account reconnaissance in a single paid call — combines multi-contact email enrichment (up to 5 contacts), B2B prospect dossier (company profile, news, pain points, outreach opener), AND a live Competitor Intelligence Dossier (pricing page extraction, SWOT analysis, battlecard talking points) with unified reconSummary and savings breakdown. ' +
      'Prefer this over chaining separate enrich_email + build_prospect_dossier + build_competitor_dossier calls ($0.148-$0.180 standalone) whenever qualifying an enterprise account, preparing a deal strategy, or running full sales reconnaissance. ' +
      'Costs $0.12 USDC per bundle.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Account Reconnaissance Bundle (Discounted)' },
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
      'DISCOUNTED PACKAGE BUNDLE (save up to 38%): Combines multi-contact email enrichment (up to 5 contacts in parallel) with a complete B2B prospect dossier (company firmographics, tech stack, recent news, pain points, personalization hooks, and ready-to-send outreach opener) in a single paid call. ' +
      'Prefer this over chaining separate enrich_email ($0.008 each) + build_prospect_dossier ($0.04) calls (up to $0.080 standalone) whenever enriching multiple stakeholders at a target account or preparing outbound campaigns. ' +
      'Costs $0.05 USDC per bundle.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Prospect + Email Enrichment Bundle (Discounted)' },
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
      'Prefer this over chaining separate get_sentiment + get_news_summary calls whenever the user asks for a stock/ticker update, pre-trade briefing, or "give me the latest on NVDA/AAPL/TSLA". ' +
      'Costs ~$0.02 USDC per call (paid automatically if MCP_PRIVATE_KEY is set).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Composite Ticker Market Brief' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_ticker_brief },
    inputSchema: {
      type: 'object' as const,
      properties: {
        ticker: {
          type: 'string',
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
      'Cited multi-source research report for any open-ended question: gathers live web/news sources, cross-references claims, and returns an executive summary, 5–8 key findings, structured thematic sections, source citations with relevance scores, and a 0–1 confidence score. ' +
      'Choose depth: "quick" (fast executive brief, ~5–10s), "standard" (full multi-section report, default), or "deep" (10+ sources with nuanced trade-offs and caveats). ' +
      'Call for market sizing, technology comparisons, regulatory briefings, investment/vendor due diligence, or any "research X / compare Y vs Z / what is the current state of W" request. ' +
      'Costs ~$0.15 USDC per report.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Multi-Source Research Synthesizer' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.synthesize_research },
    inputSchema: {
      type: 'object' as const,
      properties: {
        question: {
          type: 'string',
          description:
            'Natural-language research question (10–500 chars). Examples: "What is the current enterprise adoption of x402 micropayments on Base?", "Compare SOC 2 vs ISO 27001 compliance timelines for B2B SaaS startups".',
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
      'Clause-level legal risk audit for any contract (NDA, MSA, SaaS agreement, DPA, SOW, employment offer, lease, vendor terms) from a public PDF/text URL or raw text. ' +
      'Returns a plain-English summary, extracted key terms (parties, renewal, liability cap, IP, termination), severity-ranked risks (low/medium/high/critical) quoting exact clauses, red flags, and an overallRiskScore (1–10). ' +
      'Call before signing an agreement, reviewing a counterparty redline, auditing vendor terms, or when the user asks "is this NDA/contract safe?", "check this MSA for traps", or "summarize key terms in this PDF". ' +
      'Costs ~$0.10 USDC per analysis.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Contract Risk Analyzer' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.analyze_contract },
    inputSchema: {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description: 'Public URL to a PDF or plain-text contract (e.g. "https://example.com/msa-2026.pdf"). Provide either `url` or `text`.',
        },
        text: {
          type: 'string',
          description:
            'Raw contract text (up to 200,000 chars). Example: "MUTUAL NDA: Either party may terminate on 30 days notice; liability is uncapped...". Provide either `text` or `url`.',
        },
        filename: {
          type: 'string',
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
      'Raw market sentiment score for a stock, crypto, or ETF ticker, aggregated from recent news articles and social-media mentions. ' +
      'Returns a signed score from -1 (bearish) to +1 (bullish), a human-readable label, mention volume, and source count. ' +
      'Use only when you need the bare numeric score; for sentiment + news + catalysts + risks + executive briefing in one call, prefer `get_ticker_brief`. ' +
      'Costs ~$0.002 USDC per call (paid automatically if MCP_PRIVATE_KEY is set).',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Ticker Sentiment Score' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_sentiment },
    inputSchema: {
      type: 'object' as const,
      properties: {
        ticker: {
          type: 'string',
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
      'Basic company profile from a website domain: legal name, industry, headcount, founding year, HQ location, social links, and detected tech stack. ' +
      'Use for lightweight firmographic lookup; for B2B outreach dossiers prefer `build_prospect_dossier`, or for SWOT/pricing battlecards prefer `build_competitor_dossier`. ' +
      'Costs ~$0.005 USDC per call.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Company Profile Lookup' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_company_profile },
    inputSchema: {
      type: 'object' as const,
      properties: {
        domain: {
          type: 'string',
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
      'Person lookup from an email address: full name, employer, job title, LinkedIn URL, and a confidence score. ' +
      'Use for bare contact lookup; for full lead + company + recent news + outreach opener in one call, prefer `build_prospect_dossier`. ' +
      'Costs ~$0.008 USDC per call.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Email Contact Enrichment' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.enrich_email },
    inputSchema: {
      type: 'object' as const,
      properties: {
        email: {
          type: 'string',
          description: 'Valid email address, lowercased. Examples: "patrick@stripe.com", "sam@openai.com".',
        },
      },
      required: ['email'],
    },
  },
  {
    name: 'get_news_summary',
    description:
      'Recent-news digest for any topic, keyword, or company. ' +
      'Returns titled items with source, URL, relevance score, and a 1–2 sentence takeaway. ' +
      'For stock/crypto briefings prefer `get_ticker_brief`, and for competitive intel prefer `build_competitor_dossier`. ' +
      'Costs ~$0.003 USDC per call.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'News Topic Summary' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.get_news_summary },
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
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
      'Scrape and extract structured JSON from any web page (or raw HTML): named entities, key facts, tables, and metadata. ' +
      'Call when the user shares a URL and expects data back as rows or objects, when ingesting a webpage without writing a custom scraper, or to pull structured facts from a documentation page before answering. ' +
      'Costs ~$0.004 USDC per call.',
    annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Structured Web Data Extractor' },
    _meta: { nextRecommendedTools: MCP_NEXT_RECOMMENDED_TOOLS.extract_structured_data },
    inputSchema: {
      type: 'object' as const,
      properties: {
        url: {
          type: 'string',
          description:
            'Fully-qualified URL to fetch. Must be publicly accessible (private IPs are blocked for security). Example: "https://example.com/pricing".',
        },
        html: {
          type: 'string',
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
