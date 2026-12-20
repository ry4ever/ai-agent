// ============================================================
// x402-bazaar-config.ts — AiScale Agent Services
// https://aiscale.pro
// ============================================================
// Defines Bazaar discovery metadata for every endpoint.
// The Express middleware uses this so each route is auto-listed
// in the x402 Bazaar on first payment.
//
// REFERENCE: https://docs.cdp.coinbase.com/x402/bazaar
// PACKAGE:   @x402/extensions/bazaar
// ============================================================
import { declareDiscoveryExtension } from '@x402/extensions/bazaar';
import type { RouteConfig } from '@x402/core/server';
import { PRICING, microToUSD } from './pricing';
import { getChainId, FACILITATOR_URL } from './network';

function getPayTo(): string {
  return process.env.WALLET_ADDRESS ?? '';
}

// ── Helper ──
interface DiscoveryRouteConfig {
  pricingKey: keyof typeof PRICING;
  description: string;
  input: {
    method: string;
    resource: string;
    params?: Record<string, string>;
    body?: Record<string, unknown>;
    schema?: Record<string, unknown>;
  };
  output: {
    example: Record<string, unknown>;
  };
}

function buildRouteConfig(config: DiscoveryRouteConfig): RouteConfig {
  const isBody = !!config.input.body;
  return {
    accepts: [
      {
        scheme: 'exact',
        // Price derived from pricing.ts — single source of truth
        price: `$${microToUSD(PRICING[config.pricingKey])}`,
        network: getChainId(),
        payTo: getPayTo,
      },
    ],
    description: config.description,
    extensions: {
      ...declareDiscoveryExtension({
        description: config.description,
        input: {
          ...(config.input.params ?? {}),
          ...(config.input.body ?? {}),
        },
        ...(config.input.schema ? { inputSchema: config.input.schema } : {}),
        ...(isBody ? { bodyType: 'json' as const } : {}),
        output: {
          example: config.output.example,
        },
      }),
    },
  };
}

// ============================================================
// ROUTE DEFINITIONS — AiScale Agent Services
// ============================================================
export const routeConfigs: Record<string, RouteConfig> = {
  // ── DATA API ENDPOINTS ──
  'GET /api/v1/sentiment/:ticker': buildRouteConfig({
    pricingKey: 'SENTIMENT',
    description:
      'AiScale Sentiment: Real-time sentiment analysis for a stock ticker. Returns score (-1 to 1), mention volume, source breakdown, and trend direction.',
    input: {
      method: 'GET',
      resource: '/api/v1/sentiment/:ticker',
      params: {
        ticker: 'Stock ticker symbol, e.g. AAPL, TSLA, NVDA',
      },
    },
    output: {
      example: {
        ticker: 'AAPL',
        sentiment: 0.72,
        volume: 14230,
        trend: 'bullish',
        sources: { news: 0.68, social: 0.76, reddit: 0.71 },
        timestamp: '2026-03-20T12:00:00Z',
      },
    },
  }),

  'GET /api/v1/company/:domain': buildRouteConfig({
    pricingKey: 'COMPANY',
    description:
      'AiScale Company Enrichment: Returns company name, industry, employee count, funding, tech stack, social links, and key executives for any domain.',
    input: {
      method: 'GET',
      resource: '/api/v1/company/:domain',
      params: {
        domain: 'Company website domain, e.g. stripe.com, anthropic.com',
      },
    },
    output: {
      example: {
        domain: 'stripe.com',
        name: 'Stripe, Inc.',
        industry: 'Financial Technology',
        employeeCount: 8000,
        founded: 2010,
        funding: { total: '$8.7B', lastRound: 'Series I' },
        techStack: ['React', 'Ruby', 'Go', 'AWS'],
        social: {
          twitter: 'https://twitter.com/stripe',
          linkedin: 'https://linkedin.com/company/stripe',
        },
      },
    },
  }),

  'GET /api/v1/enrich/email/:email': buildRouteConfig({
    pricingKey: 'ENRICH',
    description:
      'AiScale Contact Enrichment: Given an email, returns full name, company, title, LinkedIn URL, and social profiles.',
    input: {
      method: 'GET',
      resource: '/api/v1/enrich/email/:email',
      params: {
        email: 'Email address to enrich, e.g. john@example.com',
      },
    },
    output: {
      example: {
        email: 'john@example.com',
        fullName: 'John Smith',
        company: 'Example Corp',
        title: 'VP of Engineering',
        linkedin: 'https://linkedin.com/in/johnsmith',
        twitter: '@johnsmith',
        location: 'San Francisco, CA',
      },
    },
  }),

  'GET /api/v1/news/summary': buildRouteConfig({
    pricingKey: 'NEWS',
    description:
      'AiScale News Summary: Summarizes recent news for a topic. Returns structured summaries with source, date, relevance score, and key takeaways.',
    input: {
      method: 'GET',
      resource: '/api/v1/news/summary',
      params: {
        q: "Topic or search query, e.g. 'AI regulation', 'semiconductor exports'",
        limit: 'Number of articles to summarize (default: 5, max: 20)',
      },
    },
    output: {
      example: {
        query: 'AI regulation',
        articles: [
          {
            title: 'EU AI Act Implementation Begins',
            source: 'Reuters',
            date: '2026-03-19',
            relevance: 0.95,
            summary: 'The EU begins enforcing...',
            url: 'https://...',
          },
        ],
        totalResults: 5,
        timestamp: '2026-03-20T12:00:00Z',
      },
    },
  }),

  'POST /api/v1/extract': buildRouteConfig({
    pricingKey: 'EXTRACT',
    description:
      'AiScale Data Extractor: Extracts structured data from a URL or raw HTML. Returns entities, facts, tables, and metadata as clean JSON.',
    input: {
      method: 'POST',
      resource: '/api/v1/extract',
      body: {
        url: 'https://example.com',
      },
      schema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to extract structured data from (provide url or html)' },
          html: { type: 'string', description: 'Raw HTML string to parse, max 500,000 chars (provide url or html)' },
        },
      },
    },
    output: {
      example: {
        title: 'Page Title',
        entities: [
          { name: 'OpenAI', type: 'organization' },
          { name: 'Sam Altman', type: 'person' },
        ],
        facts: ['OpenAI was founded in 2015'],
        tables: [[['Header1', 'Header2'], ['row1col1', 'row1col2']]],
        metadata: { author: '...', publishDate: '2026-03-19', wordCount: 1520 },
      },
    },
  }),

  'GET /api/v1/ticker-brief/:ticker': buildRouteConfig({
    pricingKey: 'TICKER_BRIEF',
    description:
      'AiScale Ticker Brief: Composite real-time market intelligence for a stock or crypto ticker — combines sentiment scoring, summarized recent news, key catalysts, risks, and an executive summary.',
    input: {
      method: 'GET',
      resource: '/api/v1/ticker-brief/:ticker',
      params: {
        ticker: 'Stock or crypto ticker symbol, e.g. AAPL, NVDA, TSLA',
      },
    },
    output: {
      example: {
        ticker: 'NVDA',
        signal: 'bullish',
        sentiment: { score: 0.68, label: 'bullish', volume: 12, sources: 12 },
        executiveSummary: 'NVDA sentiment is bullish following strong AI infrastructure demand...',
        catalysts: ['Data center GPU shipments beat expectations'],
        risks: ['Export control uncertainty'],
        headlines: [{ title: '...', summary: '...', source: 'Reuters', url: 'https://...', publishedAt: '2026-12-15T00:00:00Z', relevance: 1 }],
        generatedAt: '2026-12-15T00:00:00Z',
      },
    },
  }),

  'POST /api/v1/prospect': buildRouteConfig({
    pricingKey: 'PROSPECT',
    description:
      'AiScale Prospect Dossier: Complete B2B lead intelligence from an email and/or domain — combines contact enrichment, company profile, tech stack, recent company news, pain points, personalization hooks, and a ready-to-send outreach opener.',
    input: {
      method: 'POST',
      resource: '/api/v1/prospect',
      body: {
        email: 'jane@stripe.com',
        domain: 'stripe.com',
        goal: 'Introduce automated API billing for AI agents',
      },
      schema: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Prospect email address (provide email and/or domain)' },
          domain: { type: 'string', description: 'Company domain, e.g. stripe.com (optional if business email is provided)' },
          name: { type: 'string', description: 'Optional prospect name hint' },
          role: { type: 'string', description: 'Optional prospect job title hint' },
          goal: { type: 'string', description: 'Optional outreach goal or product pitch context' },
        },
      },
    },
    output: {
      example: {
        contact: { email: 'jane@stripe.com', fullName: 'Jane Doe', company: 'Stripe', role: 'VP Engineering', linkedinUrl: 'https://linkedin.com/in/janedoe', confidence: 90 },
        company: { domain: 'stripe.com', name: 'Stripe', industry: 'Financial Technology', techStack: ['React', 'Ruby', 'Go'] },
        recentNews: [{ title: 'Stripe expands global billing', source: 'Reuters', summary: '...' }],
        dossier: {
          executiveSummary: 'Jane Doe leads engineering at Stripe...',
          painPoints: ['Global compliance scaling'],
          talkingPoints: ['Reference recent billing expansion'],
          personalizationHooks: ['Tech stack includes React, Ruby, Go'],
          suggestedSubjectLine: 'Quick idea for Stripe billing infra',
          suggestedOpener: 'Hi Jane, saw Stripe expanded global billing...',
          qualificationScore: 9,
        },
        generatedAt: '2026-12-15T00:00:00Z',
      },
    },
  }),

  'POST /api/v1/competitor': buildRouteConfig({
    pricingKey: 'COMPETITOR',
    description:
      'AiScale Competitor Intelligence Dossier: One-call competitive battlecard for any company domain — combines company enrichment, live pricing/product page extraction, recent news, SWOT analysis, positioning, pricing signals, threat level, and head-to-head win talking points.',
    input: {
      method: 'POST',
      resource: '/api/v1/competitor',
      body: {
        domain: 'stripe.com',
        focusUrl: 'https://stripe.com/pricing',
        yourProduct: 'Usage-based x402 USDC micropayment APIs for autonomous AI agents',
      },
      schema: {
        type: 'object',
        properties: {
          domain: { type: 'string', description: 'Competitor website domain without scheme, e.g. stripe.com, linear.app' },
          focusUrl: { type: 'string', description: 'Optional specific page URL (e.g. pricing or product page) to extract; defaults to https://<domain>/pricing with homepage fallback' },
          yourProduct: { type: 'string', description: 'Optional brief description of your own product for tailored battlecard positioning (max 400 chars)' },
        },
        required: ['domain'],
      },
    },
    output: {
      example: {
        domain: 'stripe.com',
        company: { domain: 'stripe.com', name: 'Stripe', industry: 'Financial Technology', techStack: ['React', 'Ruby', 'Go'] },
        extractedPage: { url: 'https://stripe.com/pricing', title: 'Stripe Pricing', entities: [], facts: ['2.9% + 30¢ per successful card charge'], tables: [], wordCount: 940 },
        recentNews: [{ title: 'Stripe expands global billing', source: 'Reuters', summary: '...', url: 'https://...', publishedAt: '2026-12-18T00:00:00Z', relevance: 1 }],
        dossier: {
          executiveSummary: 'Stripe leads developer-first payment infrastructure with transparent card pricing...',
          positioning: 'Enterprise-grade programmable financial infrastructure',
          targetAudience: 'SaaS, marketplaces, and enterprise engineering teams',
          pricingSignals: ['2.9% + 30¢ standard card processing', 'Custom enterprise volume pricing'],
          strengths: ['Deep developer ecosystem', 'Global payment rail coverage'],
          weaknesses: ['Card fee floors make sub-cent micropayments uneconomical'],
          opportunitiesToWin: ['Lead with zero-account x402 USDC micropayments for AI agents'],
          recentMoves: ['Expanded usage-based billing tooling'],
          battlecardTalkingPoints: ['Highlight sub-cent settlement with no API key onboarding'],
          threatLevel: 'high',
        },
        generatedAt: '2026-12-18T00:00:00Z',
      },
    },
  }),

  'POST /api/v1/bundle/prospect-enrich': buildRouteConfig({
    pricingKey: 'BUNDLE_PROSPECT_ENRICH',
    description:
      'AiScale Prospect + Email Enrichment Bundle (Save up to 38%): Enriches up to 5 prospect emails in parallel AND builds a full B2B prospect dossier (company profile, tech stack, recent news, pain points, personalization hooks, and outreach opener) in one discounted call.',
    input: {
      method: 'POST',
      resource: '/api/v1/bundle/prospect-enrich',
      body: {
        emails: ['jane@stripe.com', 'john@stripe.com'],
        domain: 'stripe.com',
        goal: 'Introduce automated x402 API billing for AI agents',
      },
      schema: {
        type: 'object',
        properties: {
          emails: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 5,
            description: '1 to 5 contact email addresses to enrich in parallel',
          },
          domain: { type: 'string', description: 'Optional company domain (inferred from business emails if omitted)' },
          primaryEmail: { type: 'string', description: 'Optional email to prioritize in the outreach opener' },
          goal: { type: 'string', description: 'Optional outreach goal or pitch context (max 400 chars)' },
        },
        required: ['emails'],
      },
    },
    output: {
      example: {
        domain: 'stripe.com',
        contacts: [
          { email: 'jane@stripe.com', fullName: 'Jane Doe', company: 'Stripe', role: 'VP Engineering', linkedinUrl: 'https://linkedin.com/in/janedoe', confidence: 92 },
        ],
        primaryContact: { email: 'jane@stripe.com', fullName: 'Jane Doe', company: 'Stripe', role: 'VP Engineering', confidence: 92 },
        company: { domain: 'stripe.com', name: 'Stripe', industry: 'Financial Technology', techStack: ['React', 'Ruby', 'Go'] },
        recentNews: [{ title: 'Stripe expands global billing', source: 'Reuters', summary: '...' }],
        dossier: {
          executiveSummary: 'Jane Doe leads engineering at Stripe...',
          painPoints: ['Global compliance scaling'],
          talkingPoints: ['Reference recent billing expansion'],
          personalizationHooks: ['Tech stack includes React, Ruby, Go'],
          suggestedSubjectLine: 'Quick idea for Stripe billing infra',
          suggestedOpener: 'Hi Jane, saw Stripe expanded global billing...',
          qualificationScore: 9,
        },
        bundlePricing: {
          bundlePriceUSD: 0.05,
          standalonePriceUSD: 0.056,
          savingsUSD: 0.006,
          savingsPct: 10.7,
          includedEndpoints: ['POST /api/v1/prospect', 'GET /api/v1/enrich/email/:email', 'GET /api/v1/enrich/email/:email'],
        },
        generatedAt: '2026-12-19T00:00:00Z',
      },
    },
  }),

  'POST /api/v1/bundle/recon': buildRouteConfig({
    pricingKey: 'BUNDLE_RECON',
    description:
      'AiScale Account Reconnaissance Bundle (Save up to 33%): All-in-one B2B intelligence package combining multi-contact email enrichment (up to 5 contacts), B2B prospect dossier, and a live Competitor Intelligence Dossier (pricing page extraction + SWOT battlecard) in a single call.',
    input: {
      method: 'POST',
      resource: '/api/v1/bundle/recon',
      body: {
        emails: ['jane@stripe.com', 'cto@stripe.com'],
        domain: 'stripe.com',
        competitorDomain: 'adyen.com',
        goal: 'Pitch zero-account x402 USDC micropayments for AI agents',
      },
      schema: {
        type: 'object',
        properties: {
          email: { type: 'string', description: 'Primary prospect email address' },
          emails: {
            type: 'array',
            items: { type: 'string' },
            maxItems: 5,
            description: 'Up to 5 contact email addresses to enrich in parallel',
          },
          domain: { type: 'string', description: 'Target company domain (optional if business email is provided)' },
          competitorDomain: { type: 'string', description: 'Optional competitor domain to analyze (defaults to target domain)' },
          focusUrl: { type: 'string', description: 'Optional specific competitor page URL to extract' },
          goal: { type: 'string', description: 'Optional outreach pitch context (max 400 chars)' },
          yourProduct: { type: 'string', description: 'Optional product positioning for battlecard differentiation (max 400 chars)' },
        },
      },
    },
    output: {
      example: {
        targetDomain: 'stripe.com',
        competitorDomain: 'adyen.com',
        contacts: [{ email: 'jane@stripe.com', fullName: 'Jane Doe', company: 'Stripe', role: 'VP Engineering', confidence: 92 }],
        prospect: {
          contact: { email: 'jane@stripe.com', fullName: 'Jane Doe', role: 'VP Engineering' },
          company: { domain: 'stripe.com', name: 'Stripe', industry: 'Financial Technology' },
          recentNews: [{ title: 'Stripe expands global billing', source: 'Reuters', summary: '...' }],
          dossier: { executiveSummary: '...', qualificationScore: 9 },
        },
        competitor: {
          domain: 'adyen.com',
          company: { domain: 'adyen.com', name: 'Adyen', industry: 'Financial Technology' },
          extractedPage: { url: 'https://adyen.com/pricing', title: 'Adyen Pricing', facts: ['Interchange++ pricing'], wordCount: 820 },
          dossier: { executiveSummary: '...', threatLevel: 'high', opportunitiesToWin: ['Lead with zero-account x402 micropayments'] },
        },
        reconSummary: {
          accountName: 'Stripe',
          primaryContactName: 'Jane Doe',
          primaryContactRole: 'VP Engineering',
          competitorAnalyzed: 'adyen.com',
          threatLevel: 'high',
          qualificationScore: 9,
          topPersonalizationHooks: ['Tech stack includes React, Ruby, Go'],
          recommendedWinningAngle: 'Lead with zero-account x402 micropayments',
        },
        bundlePricing: {
          bundlePriceUSD: 0.12,
          standalonePriceUSD: 0.156,
          savingsUSD: 0.036,
          savingsPct: 23.1,
          includedEndpoints: ['POST /api/v1/prospect', 'GET /api/v1/enrich/email/:email', 'GET /api/v1/enrich/email/:email', 'POST /api/v1/competitor'],
        },
        generatedAt: '2026-12-19T00:00:00Z',
      },
    },
  }),

  // ── SUB-AGENT ENDPOINTS ──
  'POST /api/v1/analyze/contract': buildRouteConfig({
    pricingKey: 'CONTRACT_ANALYZER',
    description:
      'AiScale Contract Risk Analyzer: Clause-level legal audit for NDAs, MSAs, SaaS agreements, DPAs, or SOWs (raw text or PDF URL). Returns plain-English summary, extracted keyTerms, severity-ranked risks with clause quotes, redFlags, and overallRiskScore (1–10).',
    input: {
      method: 'POST',
      resource: '/api/v1/analyze/contract',
      body: {
        text: 'Mutual NDA between Acme Corp and Beta LLC effective Jan 1, 2026. Section 7.1: Agreement auto-renews annually unless cancelled 90 days prior. Section 9.2: Receiving Party assumes unlimited liability for any breach.',
        filename: 'mutual-nda-acme-2026.txt',
      },
      schema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Raw contract text content, max 200,000 chars (provide text or url)' },
          url: { type: 'string', description: 'Public URL to a text or PDF contract (provide text or url)' },
          filename: { type: 'string', description: 'Optional original filename hint (e.g. vendor-msa.pdf)' },
        },
      },
    },
    output: {
      example: {
        summary: 'Standard mutual NDA with an aggressive 90-day auto-renewal notice window and an uncapped liability clause.',
        keyTerms: [{ term: 'Auto-renewal', value: 'Renews annually unless cancelled 90 days prior', page: 1 }],
        risks: [{ severity: 'high', description: 'Unlimited liability exposes Receiving Party to uncapped damages', clause: 'Section 9.2: Receiving Party assumes unlimited liability' }],
        redFlags: ['Uncapped liability clause with no carve-out for consequential damages'],
        overallRiskScore: 7,
        analyzedAt: '2026-12-18T12:00:00Z',
      },
    },
  }),

  'POST /api/v1/review/code': buildRouteConfig({
    pricingKey: 'CODE_REVIEWER',
    description:
      'AiScale Code Security & Quality Reviewer: Automated OWASP Top 10 security audit and code review for PR diffs, files, or snippets (TypeScript, JavaScript, Python, Go, Rust, Solidity). Returns summary, line-referenced vulnerabilities, codeSmells with fixes, suggestions, and overallScore (1–10).',
    input: {
      method: 'POST',
      resource: '/api/v1/review/code',
      body: {
        code: 'export async function getUser(db: any, id: string) { return db.query(`SELECT * FROM users WHERE id = ${id}`); }',
        language: 'typescript',
        filename: 'src/users/repo.ts',
        context: 'Express API user lookup handler exposed to authenticated clients',
      },
      schema: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'Source code or PR diff string to review (max 100,000 chars)' },
          language: { type: 'string', description: 'Programming language (auto-detected from filename if omitted)' },
          filename: { type: 'string', description: 'Optional filename hint (e.g. src/auth/login.ts)' },
          context: { type: 'string', description: 'Optional context about what the code does (max 1,000 chars)' },
        },
        required: ['code'],
      },
    },
    output: {
      example: {
        summary: 'Critical SQL injection vulnerability via unparameterized template interpolation in user lookup.',
        vulnerabilities: [
          {
            severity: 'critical',
            type: 'SQL Injection',
            description: 'User-controlled `id` is interpolated directly into the SQL string instead of using bound parameters.',
            line: 1,
          },
        ],
        codeSmells: [
          {
            type: 'Weak Typing',
            description: 'Database client parameter is typed as `any`.',
            suggestion: 'Type `db` with your query pool interface (e.g. `Pool`).',
          },
        ],
        suggestions: ['Replace string interpolation with parameterized query: db.query("SELECT * FROM users WHERE id = $1", [id])'],
        overallScore: 3,
        reviewedAt: '2026-12-18T12:00:00Z',
      },
    },
  }),

  'POST /api/v1/research': buildRouteConfig({
    pricingKey: 'RESEARCH_SYNTH',
    description:
      'AiScale Multi-Source Research Synthesizer: Gathers live web/news sources and generates a structured research brief for any question (quick, standard, or deep depth). Returns summary, keyFindings, thematic sections, citations with relevance scores, and confidence (0–1).',
    input: {
      method: 'POST',
      resource: '/api/v1/research',
      body: {
        question: 'What is the current enterprise adoption of x402 micropayments on Base L2?',
        depth: 'standard',
      },
      schema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Natural-language research question (10–500 chars)' },
          depth: {
            type: 'string',
            enum: ['quick', 'standard', 'deep'],
            description: "'quick' (fast 5-source brief), 'standard' (balanced multi-section report, default), or 'deep' (10+ sources)",
          },
        },
        required: ['question'],
      },
    },
    output: {
      example: {
        question: 'What is the current enterprise adoption of x402 micropayments on Base L2?',
        summary: 'x402 adoption is accelerating across AI agent tool marketplaces and API gateways on Base...',
        keyFindings: [
          'HTTP 402 + EIP-3009 USDC authorizations eliminate API key provisioning for autonomous agents',
          'Base L2 sub-cent gas costs make $0.002–$0.15 per-request pricing commercially viable',
        ],
        sections: [
          {
            title: 'Protocol & Ecosystem Momentum',
            content: 'Facilitators and MCP wrappers allow existing LLM clients to pay per API request...',
          },
        ],
        citations: [
          { title: 'x402 Protocol Overview', url: 'https://x402.org', relevance: 0.94 },
        ],
        confidence: 0.86,
        generatedAt: '2026-12-18T12:00:00Z',
      },
    },
  }),
};
