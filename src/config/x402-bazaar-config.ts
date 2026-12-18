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
    body?: Record<string, string>;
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
      'AiScale Competitor Intelligence Dossier: Complete competitive battlecard for any company domain — combines company enrichment, pricing/product page extraction, recent news, SWOT analysis, positioning, and win talking points.',
    input: {
      method: 'POST',
      resource: '/api/v1/competitor',
      body: {
        domain: 'stripe.com',
        focusUrl: 'https://stripe.com/pricing',
        yourProduct: 'Usage-based x402 API billing for autonomous AI agents',
      },
      schema: {
        type: 'object',
        properties: {
          domain: { type: 'string', description: 'Competitor website domain without scheme, e.g. stripe.com' },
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
        recentNews: [{ title: 'Stripe expands global billing', source: 'Reuters', summary: '...' }],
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

  // ── SUB-AGENT ENDPOINTS ──
  'POST /api/v1/analyze/contract': buildRouteConfig({
    pricingKey: 'CONTRACT_ANALYZER',
    description:
      'AiScale Contract Analyzer: Analyzes legal contracts/documents. Returns risk analysis, key terms, obligations, deadlines, red flags, and plain-English summary.',
    input: {
      method: 'POST',
      resource: '/api/v1/analyze/contract',
      body: {
        text: 'Mutual NDA between Acme Corp and Beta LLC effective Jan 1, 2026...',
      },
      schema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Raw contract text content, max 200,000 chars (provide text or url)' },
          url: { type: 'string', description: 'URL to a text or PDF contract (provide text or url)' },
          filename: { type: 'string', description: 'Optional contract filename hint' },
        },
      },
    },
    output: {
      example: {
        summary: 'This is a 2-year SaaS agreement with...',
        keyTerms: [{ term: 'Auto-renewal', section: '7.1', detail: 'Renews annually unless...' }],
        risks: [{ severity: 'high', issue: 'Unlimited liability clause in Section 9.2' }],
        obligations: [{ party: 'client', action: 'Payment within 30 days', deadline: 'monthly' }],
        redFlags: ['Non-compete clause extends 3 years post-termination'],
        confidenceScore: 0.89,
      },
    },
  }),

  'POST /api/v1/review/code': buildRouteConfig({
    pricingKey: 'CODE_REVIEWER',
    description:
      'AiScale Code Reviewer: Reviews code for security vulnerabilities, bugs, code smells, and optimizations. Supports Python, JS, TS, Go, Rust, Solidity.',
    input: {
      method: 'POST',
      resource: '/api/v1/review/code',
      body: {
        code: 'export function add(a: number, b: number) { return a + b; }',
        language: 'typescript',
      },
      schema: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'Source code or diff string to review (max 100,000 chars)' },
          language: { type: 'string', description: 'Programming language (auto-detected if omitted)' },
          filename: { type: 'string', description: 'Optional filename hint' },
          context: { type: 'string', description: 'Optional context about what the code does (max 1,000 chars)' },
        },
        required: ['code'],
      },
    },
    output: {
      example: {
        language: 'python',
        issues: [
          {
            severity: 'critical',
            type: 'security',
            line: 42,
            message: 'SQL injection vulnerability',
            suggestion: 'Use parameterized queries',
          },
        ],
        metrics: { complexity: 'moderate', maintainability: 72, testability: 'low' },
        overallRisk: 'medium',
      },
    },
  }),

  'POST /api/v1/research': buildRouteConfig({
    pricingKey: 'RESEARCH_SYNTH',
    description:
      'AiScale Research Synthesizer: Deep research on any topic. Searches multiple sources and returns structured brief with findings, evidence, citations, and confidence scores.',
    input: {
      method: 'POST',
      resource: '/api/v1/research',
      body: {
        question: 'Current state of quantum computing commercialization?',
        depth: 'standard',
      },
      schema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Research question or topic (10-500 chars)' },
          depth: {
            type: 'string',
            enum: ['quick', 'standard', 'deep'],
            description: "'quick' (3-5 sources), 'standard' (default), or 'deep' (10+ sources)",
          },
        },
        required: ['question'],
      },
    },
    output: {
      example: {
        question: 'Current state of quantum computing commercialization?',
        summary: 'Quantum computing is transitioning from...',
        findings: [
          {
            claim: 'IBM plans 100,000-qubit systems by 2033',
            evidence: 'IBM Quantum roadmap...',
            confidence: 0.92,
            sources: ['https://...'],
          },
        ],
        conflictingInfo: [],
        followUpQuestions: ['What are the leading error correction approaches?'],
        sourcesConsulted: 7,
        timestamp: '2026-03-20T12:00:00Z',
      },
    },
  }),
};
