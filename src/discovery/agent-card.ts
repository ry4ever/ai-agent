import { Request, Response } from 'express';
import { PRICING, microToUSD } from '../config/pricing';
import { isMainnet, getChainId, getUsdcContract, FACILITATOR_URL, BAZAAR_DISCOVERY_URL } from '../config/network';
import { ZEROCLICK_QUICKSTART_GUIDE } from '../config/zeroclick';

export function agentCardHandler(_req: Request, res: Response): void {
  const walletAddress = process.env.WALLET_ADDRESS ?? '0xYOUR_WALLET_ADDRESS';

  const card = {
    name: 'AiScale Agent Services',
    description:
      'The marketplace where AI agents buy data, intelligence, and skills. Pay-per-request via dual rails: ZeroClick storefront (https://pay.agents.aiscale.pro — Pay-as-you-go & Prepaid credits, no crypto wallet required) or x402 micropayments in USDC on Base L2. Endpoints include real-time sentiment analysis, company and contact enrichment, news summarization, web data extraction, B2B prospect/competitor dossiers, discounted workflow bundles, contract analysis, code review, and deep research synthesis.',
    url: `${process.env.AGENT_URL ?? 'https://agents.aiscale.pro'}/a2a`,
    version: '1.0.0',
    documentationUrl: `${process.env.AGENT_URL ?? 'https://agents.aiscale.pro'}/docs`,
    provider: {
      organization: process.env.PROVIDER_NAME ?? 'AiScale',
      url: process.env.PROVIDER_URL ?? 'https://aiscale.pro',
    },
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: 'account_recon_bundle',
        name: 'Account Reconnaissance Bundle (Discounted)',
        description:
          'Best-value multi-endpoint reconnaissance bundle (save up to 33%): combines multi-contact email enrichment (up to 5 contacts), B2B prospect dossier, and a live Competitor Intelligence Dossier (pricing extraction + SWOT battlecard) in one call.',
        tags: ['bundle', 'recon', 'sales', 'prospecting', 'competitor', 'enrichment', 'b2b'],
        examples: [
          'Run full account recon for jane@stripe.com and compare against adyen.com',
          'Enrich team emails at linear.app and build prospect + competitor battlecard',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'prospect_enrich_bundle',
        name: 'Prospect + Email Enrichment Bundle (Discounted)',
        description:
          'Discounted package bundle (save up to 38%): enriches up to 5 prospect emails in parallel and builds a full B2B prospect dossier (company profile, recent news, pain points, outreach opener) in one call.',
        tags: ['bundle', 'sales', 'leads', 'prospecting', 'email', 'enrichment', 'b2b'],
        examples: [
          'Enrich jane@stripe.com and john@stripe.com and build a prospect dossier',
          'Run prospect + email enrichment bundle for target stakeholders at vercel.com',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'ticker_brief',
        name: 'Composite Ticker Market Brief',
        description:
          'Recommended one-call market intelligence for any stock or crypto ticker: combines real-time sentiment, top summarized news, key bullish/bearish catalysts, risks, and an executive briefing.',
        tags: ['stocks', 'crypto', 'finance', 'briefing', 'sentiment', 'news', 'trading'],
        examples: [
          'Get a full market brief for NVDA',
          'Summarize sentiment, news, catalysts, and risks for AAPL',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'prospect_dossier',
        name: 'B2B Sales Prospect Dossier',
        description:
          'Recommended one-call B2B lead intelligence from an email and/or domain: combines contact enrichment, company profile, tech stack, recent company news, pain points, personalization hooks, and a ready-to-send outreach opener.',
        tags: ['sales', 'leads', 'prospecting', 'b2b', 'enrichment', 'outreach', 'crm'],
        examples: [
          'Build a prospect dossier for jane@stripe.com',
          'Research stripe.com for an enterprise outreach pitch',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'competitor_dossier',
        name: 'Competitor Intelligence Dossier',
        description:
          'Recommended one-call competitive intelligence battlecard for any company domain: combines company enrichment, pricing/product page extraction, recent news, SWOT analysis, positioning, pricing signals, and win talking points.',
        tags: ['competitor', 'battlecard', 'swot', 'pricing', 'market-intel', 'sales', 'b2b'],
        examples: [
          'Build a competitor intelligence dossier for stripe.com',
          'Analyze linear.app pricing and positioning against our product',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'sentiment_analysis',
        name: 'Real-Time Sentiment Analysis',
        description:
          'Returns a sentiment score (-1 to 1), mention volume, and top sources for any stock ticker. Aggregates data from news feeds and social media in real time.',
        tags: ['sentiment', 'stocks', 'finance', 'trading', 'market-data', 'analysis'],
        examples: [
          'Get sentiment for AAPL',
          'What is the current market sentiment for TSLA?',
          'Analyze sentiment for NVDA stock',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'company_enrichment',
        name: 'Company Data Enrichment',
        description:
          'Given a company domain, returns structured company profile including name, industry, employee count, funding data, tech stack, social links, and key contacts.',
        tags: ['company', 'enrichment', 'data', 'sales', 'leads', 'research', 'b2b'],
        examples: [
          'Get company data for stripe.com',
          'Enrich company profile for anthropic.com',
          'Look up info about openai.com',
        ],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
      {
        id: 'email_enrichment',
        name: 'Email Contact Enrichment',
        description:
          "Given an email address, returns the person's full name, company, job title, LinkedIn URL, and social profiles.",
        tags: ['email', 'contact', 'enrichment', 'sales', 'outreach', 'crm', 'people'],
        examples: [
          'Enrich contact info for john@example.com',
          'Who is the person behind this email address?',
          'Get LinkedIn profile for this email',
        ],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
      {
        id: 'news_summarizer',
        name: 'News Topic Summarizer',
        description:
          'Given a topic or query, returns structured summaries of the most recent and relevant news articles including source, date, relevance score, and key takeaways.',
        tags: ['news', 'summary', 'research', 'current-events', 'briefing', 'monitoring'],
        examples: [
          'Summarize latest news about AI regulation',
          'What are the recent developments in autonomous vehicles?',
          'Get news summary for semiconductor export controls',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'web_data_extractor',
        name: 'Structured Web Data Extractor',
        description:
          'Given a URL or raw HTML, extracts and returns structured data including entities, facts, tables, metadata, and key information as clean JSON.',
        tags: ['extraction', 'scraping', 'structured-data', 'web', 'html', 'parsing'],
        examples: [
          'Extract structured data from this URL',
          'Parse this HTML and return entities and facts',
          'Pull the key data from this webpage',
        ],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
      {
        id: 'contract_analyzer',
        name: 'Contract & Document Analyzer',
        description:
          'Accepts a contract or legal document as text or PDF, and returns structured risk analysis, key terms extraction, red flags, obligations, deadlines, and a plain-English summary.',
        tags: ['contract', 'legal', 'analysis', 'risk', 'compliance', 'document', 'review'],
        examples: [
          'Analyze this NDA for red flags',
          'Extract key terms from this service agreement',
          'Summarize this contract and highlight risks',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'code_reviewer',
        name: 'Code Security & Quality Reviewer',
        description:
          'Accepts a code snippet, diff, or file content and returns security vulnerabilities, code smells, optimization suggestions, and best practice violations. Supports Python, JavaScript, TypeScript, Go, Rust, and Solidity.',
        tags: ['code', 'review', 'security', 'audit', 'bugs', 'optimization', 'development'],
        examples: [
          'Review this Python function for security issues',
          'Find bugs in this JavaScript code',
          'Audit this Solidity smart contract',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
      {
        id: 'research_synthesizer',
        name: 'Research Question Synthesizer',
        description:
          'Given a research question, searches multiple sources, cross-references findings, and returns a structured research brief with key findings, supporting evidence, citations, confidence scores, and suggested follow-up questions.',
        tags: ['research', 'synthesis', 'analysis', 'report', 'citations', 'deep-research'],
        examples: [
          'Research the current state of quantum computing commercialization',
          'Synthesize findings on AI agent payment infrastructure',
          'What are the latest developments in solid-state batteries?',
        ],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
      },
    ],
    securitySchemes: {
      x402: {
        type: 'x402',
        description:
          'All endpoints are gated by x402 micropayments. Send a request without payment to receive a 402 response with pricing details. Include an X-PAYMENT header with a valid USDC payment proof on Base L2 to access the service. No API keys or accounts required.',
      },
      zeroclick: {
        type: 'apiKey',
        in: 'header',
        name: 'zc-signature',
        description:
          'ZeroClick agentic commerce storefront (https://pay.agents.aiscale.pro). Agents pay via Pay-as-you-go or Prepaid credits without a crypto wallet; ZeroClick signs forwarded requests with zc-signature and AiScale reports synchronous usage via zc-usage on 2xx responses only.',
      },
    },
    security: ['x402', 'zeroclick'],
    _zeroclick_quickstart: ZEROCLICK_QUICKSTART_GUIDE,
    _x402_payment_info: {
      _comment: 'Non-standard metadata to help agents understand payment details upfront',
      network: isMainnet() ? 'base-mainnet' : 'base-sepolia',
      chainId: getChainId(),
      acceptedTokens: [
        {
          symbol: 'USDC',
          contract: getUsdcContract(),
          decimals: 6,
        },
      ],
      payTo: walletAddress,
      facilitator: FACILITATOR_URL,
      pricing: {
        sentiment_analysis:    { price: `$${microToUSD(PRICING.SENTIMENT)}`,          amountRaw: PRICING.SENTIMENT,          endpoint: 'GET /api/v1/sentiment/:ticker' },
        company_enrichment:    { price: `$${microToUSD(PRICING.COMPANY)}`,            amountRaw: PRICING.COMPANY,            endpoint: 'GET /api/v1/company/:domain' },
        email_enrichment:      { price: `$${microToUSD(PRICING.ENRICH)}`,             amountRaw: PRICING.ENRICH,             endpoint: 'GET /api/v1/enrich/email/:email' },
        news_summarizer:       { price: `$${microToUSD(PRICING.NEWS)}`,               amountRaw: PRICING.NEWS,               endpoint: 'GET /api/v1/news/summary?q=:topic' },
        web_data_extractor:    { price: `$${microToUSD(PRICING.EXTRACT)}`,            amountRaw: PRICING.EXTRACT,            endpoint: 'POST /api/v1/extract' },
        ticker_brief:          { price: `$${microToUSD(PRICING.TICKER_BRIEF)}`,       amountRaw: PRICING.TICKER_BRIEF,       endpoint: 'GET /api/v1/ticker-brief/:ticker' },
        prospect_dossier:      { price: `$${microToUSD(PRICING.PROSPECT)}`,           amountRaw: PRICING.PROSPECT,           endpoint: 'POST /api/v1/prospect' },
        competitor_dossier:    { price: `$${microToUSD(PRICING.COMPETITOR)}`,         amountRaw: PRICING.COMPETITOR,         endpoint: 'POST /api/v1/competitor' },
        prospect_enrich_bundle:{ price: `$${microToUSD(PRICING.BUNDLE_PROSPECT_ENRICH)}`, amountRaw: PRICING.BUNDLE_PROSPECT_ENRICH, endpoint: 'POST /api/v1/bundle/prospect-enrich' },
        account_recon_bundle:  { price: `$${microToUSD(PRICING.BUNDLE_RECON)}`,       amountRaw: PRICING.BUNDLE_RECON,       endpoint: 'POST /api/v1/bundle/recon' },
        contract_analyzer:     { price: `$${microToUSD(PRICING.CONTRACT_ANALYZER)}`,  amountRaw: PRICING.CONTRACT_ANALYZER,  endpoint: 'POST /api/v1/analyze/contract' },
        code_reviewer:         { price: `$${microToUSD(PRICING.CODE_REVIEWER)}`,      amountRaw: PRICING.CODE_REVIEWER,      endpoint: 'POST /api/v1/review/code' },
        research_synthesizer:  { price: `$${microToUSD(PRICING.RESEARCH_SYNTH)}`,     amountRaw: PRICING.RESEARCH_SYNTH,     endpoint: 'POST /api/v1/research' },
      },
      bazaarDiscovery: BAZAAR_DISCOVERY_URL,
      serviceDiscovery: `${process.env.AGENT_URL ?? 'https://agents.aiscale.pro'}/.well-known/agent-services`,
    },
  };

  res.setHeader('Content-Type', 'application/json');
  res.json(card);
}
