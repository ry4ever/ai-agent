import { z } from 'zod';
import {
  getAdminReport,
  getRecentProposalTitlesAndStatuses,
  saveProposalRun,
  type AdminProposalRun,
  type AdminReport,
  type GrowthForecast,
  type ProposalCategory,
  type ProposalEffort,
  type ProposalPriority,
  type SaveProposalRunInput,
} from './queries';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../utils/gemini';
import { estimateGeminiCostUSD } from '../utils/gemini-cost';
import { logger } from '../middleware/logger';

const ProposalItemSchema = z.object({
  title: z.string().min(4).max(200),
  category: z.enum(['pricing', 'growth', 'retention', 'cost', 'product']),
  priority: z.enum(['high', 'medium', 'low']),
  effort: z.enum(['low', 'medium', 'high']),
  expected_impact: z.string().min(4).max(300),
  rationale: z.string().min(10).max(800),
  action_steps: z.array(z.string().min(3).max(300)).min(2).max(6),
  target_endpoints: z.array(z.string().min(1).max(120)).max(10).default([]),
});

export const AdvisorOutputSchema = z.object({
  health_score: z.number().min(0).max(100),
  executive_summary: z.string().min(20).max(1200),
  key_findings: z.array(z.string().min(5).max(300)).min(2).max(8),
  growth_forecast: z.object({
    current_30d_run_rate_usd: z.number().min(0),
    projected_30d_upside_pct: z.number().min(0).max(500),
    top_growth_lever: z.string().min(4).max(240),
    primary_risk: z.string().min(4).max(240),
  }),
  proposals: z.array(ProposalItemSchema).min(3).max(8),
});

export type AdvisorOutput = z.infer<typeof AdvisorOutputSchema>;

export interface GenerateProposalOptions {
  days?: number;
  focus?: string;
  /** Optional overrides for deterministic testing */
  deps?: {
    getReport?: (days: number) => Promise<AdminReport>;
    getRecentProposals?: () => Promise<Array<{ title: string; category: string; status: string }>>;
    saveRun?: (input: SaveProposalRunInput) => Promise<AdminProposalRun>;
    generateJson?: typeof generateGeminiJson;
    apiKey?: string | null;
  };
}

const SYSTEM_INSTRUCTION = `You are the Chief Growth & Optimization AI Advisor for AiScale Agent Services, a pay-per-call AI API & MCP platform monetized through dual billing rails:
1. x402 micropayments (USDC on Base L2, discovered via x402 Bazaar, MCP servers, CLI, and /.well-known/x402).
2. ZeroClick billing (pay.agents.aiscale.pro storefront & signed usage metering).

Your job is to inspect live platform telemetry (revenue, LLM/API costs, gross margins, AOV, billing rail split, endpoint utilization, repeat agent behavior, cost providers, and infrastructure readiness) and deliver an executive briefing plus 4 to 6 concrete, high-ROI optimization and growth proposals.

Rules:
- Ground every finding and proposal rationale in the exact numbers from the telemetry JSON provided.
- Tailor action steps specifically to this platform's real architecture (its live endpoints, pricing config, Gemini 2.5 Flash / Flash-Lite model tiers, Redis + L1 caching, x402 Bazaar, ZeroClick billing, and MCP server tools).
- Do NOT propose features listed in \`already_shipped_capabilities\` or repeat proposals marked \`implemented\` or \`dismissed\` in \`recent_proposals_history\` unless telemetry shows a clear new operational gap.
- Be realistic with projected upside percentages and impact estimates.
- Return STRICT valid JSON matching the exact requested schema — no prose outside JSON.`;

const ALREADY_SHIPPED_CAPABILITIES = [
  'Discounted workflow bundles live: POST /api/v1/bundle/prospect-enrich ($0.05, prospect + up to 5 email enrichments, save up to 38%) and POST /api/v1/bundle/recon ($0.12, prospect + up to 5 email enrichments + competitor battlecard, save up to 33%)',
  'Composite dossiers live: GET /api/v1/ticker-brief/:ticker ($0.02), POST /api/v1/prospect ($0.05), POST /api/v1/competitor ($0.10)',
  'Bundled workflow tools (run_account_recon_bundle, run_prospect_enrich_bundle) and composite tools (get_ticker_brief, build_prospect_dossier, build_competitor_dossier) featured at top of MCP_TOOLS and /llms.txt',
  'X-Next-Recommended-Tools HTTP response header stamped on all 2xx /api/v1/* responses (and documented in OpenAPI) to guide agents into higher-tier bundles and composites',
  'Upsell suggestedNext hints live on GET /api/v1/sentiment/:ticker, GET /api/v1/company/:domain, and GET /api/v1/enrich/email/:email',
  'MCP _meta.nextRecommendedTools workflow chains, read-only annotations, MCP prompts/list cross-endpoint workflow templates, strict JSON schemas (additionalProperties: false + examples), and deterministic JSON schema guards across all latent data APIs and sub-agents live',
  'Admin Hub weekly wallet churn classification (active / at_risk / churned / single_call) and entry-endpoint single-call drop-off cohort analysis live',
  'Automated single-call retention triggers, redemption monitoring, and A/B discount experiment live (single_call_exit_v1: Variant A $0.008/7d vs Variant B $0.02/3d; X-Retention-Credit-Token, X-Retention-Offer, X-Retention-Experiment, X-X402-Discount; live Admin Hub & /health telemetry)',
  'Single-call /api/v1/company steering live: X-Next-Recommended-Tools #1 and company response recommendedBundle aggressively point directly to POST /api/v1/bundle/prospect-enrich ($0.05, up to 38% off) with domain-personalized messaging',
  'Single-call /api/v1/enrich/email retention optimization live: Variant A ($0.008/7d) and Variant B ($0.02/3d) retention credits triggered on single-call exit detection, X-Retention-Offer headers injected on all paid email enrichment responses, and personalized recommendedBundle + X-Next-Recommended-Tools prompts steering directly to POST /api/v1/bundle/prospect-enrich ($0.05, up to 38% off)',
  'Bundle traffic & automated first-time bundle-shift discount tokens live: X-Next-Recommended-Tools headers across all single-call endpoints (company, enrich/email, extract, news, sentiment, prospect, competitor) point directly to POST /api/v1/bundle/prospect-enrich (save up to 38%) and POST /api/v1/bundle/recon (save up to 33%); MCP descriptions and /llms.txt highlight standalone vs bundle savings tables; first-time callers receive HMAC-signed 25%-off X-Bundle-Discount-Token redeemable via X-Bundle-Discount for dynamic x402 pricing ($0.0375 prospect-enrich / $0.09 recon) with live redemption telemetry',
  'Financial sentiment tracking MCP promotion & chaining live: get_sentiment ($0.002) carries financial_sentiment_tracking _meta, watchlist_sentiment_tracking + market_sentiment_to_ticker_brief MCP workflow prompts, ticker-personalized suggestedNext/nextRecommendedTools/X-Next-Recommended-Tools/X-Retention-Offer chaining directly to GET /api/v1/ticker-brief/:ticker ($0.02), and verified Alpha Vantage commercial-safe fallbacks (Finviz -> Yahoo Finance RSS -> Google News RSS -> deterministic lexicon scorer) surfaced in /health',
  'ZeroClick storefront acquisition kit live: pay.agents.aiscale.pro quick-start guides, per-service ZeroClick slugs, and signed usage metering examples (zc-signature -> zc-usage on /api/v1/research, /api/v1/prospect, /api/v1/company) published on /.well-known/agent-services, /.well-known/x402, /.well-known/agent.json, /.well-known/agent-card.json, /openapi.json, /llms.txt, and MCP README with @zeroclickai/sellers SDK integration examples',
  'Sub-50ms L1+Redis caching optimizations live: 2,000-entry L1 LRU, 40ms Redis L2 read timeout, auto-pipelining, non-blocking L2 writes, singleflight coalescing, and X-Cache / Server-Timing telemetry',
  'External data provider integrations already implemented in code (Alpha Vantage in /api/v1/sentiment & /api/v1/ticker-brief, NewsAPI in /api/v1/news/summary & /api/v1/research, Hunter.io in /api/v1/enrich/email, Clearbit in /api/v1/company) with commercial-safe fallbacks (Finviz, Yahoo Finance RSS, Google News RSS, web scrape + Gemini) and live provider latency/error telemetry (X-Data-Provider, /health, npm run benchmark:providers); Note: Clearbit free API is sunset and NewsAPI free tier is non-commercial — do NOT propose building external fallback code integrations',
  'x402 Bazaar output schemas aligned with all data API, sub-agent, and bundle handlers, cross-endpoint Bazaar prompt templates (chaining sentiment, company enrichment, ticker briefs, research, and contract audits), and /llms.txt workflow recipes live',
];

function buildAdvisorPrompt(
  report: AdminReport,
  recentProposals: Array<{ title: string; category: string; status: string }>,
  focus?: string
): string {
  const runRate30d =
    report.window_days > 0
      ? Math.round((report.kpis.total_usdc / report.window_days) * 30 * 1_000_000) / 1_000_000
      : 0;

  const compactTelemetry = {
    window_days: report.window_days,
    current_30d_run_rate_usd: runRate30d,
    kpis: report.kpis,
    deltas_vs_previous_period: report.deltas,
    by_rail: report.by_rail,
    endpoints: report.endpoints.map((e) => ({
      endpoint: e.endpoint,
      category: e.category,
      configured_price_usd: e.configured_price_usd,
      requests: e.total_requests,
      revenue_usd: e.total_usdc,
      est_cost_usd: e.est_cost_usd,
      net_profit_usd: e.net_profit_usd,
      margin_pct: e.margin_pct,
      unique_agents: e.unique_agents,
    })),
    top_agents_count: report.top_agents.length,
    top_agents_sample: report.top_agents.slice(0, 5).map((a) => ({
      total_usdc: a.total_usdc,
      requests: a.total_requests,
      distinct_endpoints: a.distinct_endpoints,
      favorite_endpoint: a.favorite_endpoint,
      primary_rail: a.primary_rail,
    })),
    single_call_dropoff: report.single_call_dropoff
      ? {
          single_call_agents: report.single_call_dropoff.single_call_agents,
          repeat_agents: report.single_call_dropoff.repeat_agents,
          repeat_rate_pct: report.single_call_dropoff.repeat_rate_pct,
          top_dropoff_endpoints: report.single_call_dropoff.by_entry_endpoint.slice(0, 5),
        }
      : null,
    retention_telemetry: report.retention_telemetry
      ? {
          experiment_id: report.retention_telemetry.experimentId,
          credits_minted: report.retention_telemetry.creditsMinted,
          credits_redeemed: report.retention_telemetry.creditsRedeemed,
          redemption_rate_pct: report.retention_telemetry.redemptionRatePct,
          leading_variant: report.retention_telemetry.leadingVariant,
          ab_variants: report.retention_telemetry.abVariants,
          bundle_discounts: report.retention_telemetry.bundleDiscounts,
        }
      : null,
    cost_providers: report.cost_providers,
    platform_readiness: {
      network: report.platform.network,
      gemini_configured: report.platform.gemini_configured,
      gemini_models: report.platform.gemini_models,
      zeroclick_configured: report.platform.zeroclick_configured,
      redis_configured: report.platform.redis_configured,
      external_apis: report.platform.external_apis,
    },
    already_shipped_capabilities: ALREADY_SHIPPED_CAPABILITIES,
    recent_proposals_history: recentProposals,
  };

  return `Analyze the following AiScale Agent Services telemetry and generate an optimization & growth proposal report.
${focus ? `\nPRIORITY FOCUS FROM ADMIN: ${focus}\n` : ''}
TELEMETRY JSON:
${JSON.stringify(compactTelemetry, null, 2)}

Return a JSON object with this exact shape:
{
  "health_score": <integer 0-100>,
  "executive_summary": "<2-3 sentence synthesis grounded in the telemetry>",
  "key_findings": ["<3 to 6 concise data-backed bullets>"],
  "growth_forecast": {
    "current_30d_run_rate_usd": ${runRate30d},
    "projected_30d_upside_pct": <realistic number 5-150>,
    "top_growth_lever": "<single highest-impact growth lever>",
    "primary_risk": "<single biggest bottleneck or margin risk>"
  },
  "proposals": [
    {
      "title": "<concise action title>",
      "category": "pricing | growth | retention | cost | product",
      "priority": "high | medium | low",
      "effort": "low | medium | high",
      "expected_impact": "<quantified impact estimate>",
      "rationale": "<why this matters, citing exact numbers from telemetry>",
      "action_steps": ["<step 1>", "<step 2>", "<step 3>"],
      "target_endpoints": ["/api/v1/..."]
    }
  ]
}`;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Deterministic data-driven advisor fallback used when GEMINI_API_KEY is absent
 * or an LLM call fails. Inspects the live AdminReport so proposals are still
 * genuinely tailored to real telemetry, and respects recently implemented or
 * dismissed proposal titles so shipped work is not re-proposed.
 */
export function buildHeuristicProposal(
  report: AdminReport,
  focus?: string,
  recentProposals: Array<{ title: string; category: string; status: string }> = []
): AdvisorOutput {
  const { kpis, by_rail, endpoints, platform } = report;
  const runRate30d =
    report.window_days > 0
      ? Math.round((kpis.total_usdc / report.window_days) * 30 * 1_000_000) / 1_000_000
      : 0;

  const activeEndpoints = endpoints.filter((e) => e.total_requests > 0);
  const zeroTrafficEndpoints = endpoints.filter((e) => e.total_requests === 0);
  const thinMarginEndpoints = activeEndpoints.filter(
    (e) => e.margin_pct !== null && e.margin_pct < 60
  );
  const compositeEndpoints = endpoints.filter(
    (e) =>
      e.endpoint === '/api/v1/ticker-brief' ||
      e.endpoint === '/api/v1/prospect' ||
      e.endpoint === '/api/v1/competitor' ||
      e.endpoint === '/api/v1/bundle/prospect-enrich' ||
      e.endpoint === '/api/v1/bundle/recon'
  );
  const compositeRequests = compositeEndpoints.reduce((s, e) => s + e.total_requests, 0);

  const findings: string[] = [];
  if (kpis.total_requests === 0) {
    findings.push(
      `No paid transactions recorded in the last ${report.window_days} days across ${endpoints.length} live endpoints — top priority is distribution and buyer activation.`
    );
  } else {
    findings.push(
      `Generated $${kpis.total_usdc.toFixed(4)} USDC revenue across ${kpis.total_requests} paid calls (${kpis.unique_agents} unique agents), netting $${kpis.net_profit_usd.toFixed(4)} (${kpis.gross_margin_pct ?? 0}% gross margin).`
    );
  }

  if (kpis.avg_order_value_usd !== null) {
    findings.push(
      `Average order value (AOV) is $${kpis.avg_order_value_usd.toFixed(4)} per call; composite endpoints (/api/v1/ticker-brief, /api/v1/prospect, /api/v1/competitor) accounted for ${compositeRequests} calls.`
    );
  }

  if (zeroTrafficEndpoints.length > 0) {
    findings.push(
      `${zeroTrafficEndpoints.length} of ${endpoints.length} catalog endpoints had zero paid calls in this window (${zeroTrafficEndpoints
        .slice(0, 4)
        .map((e) => e.endpoint)
        .join(', ')}).`
    );
  }

  if (by_rail.x402.total_requests > 0 || by_rail.zeroclick.total_requests > 0) {
    findings.push(
      `Rail mix: x402 drove ${by_rail.x402.total_requests} calls ($${by_rail.x402.total_usdc.toFixed(4)}) vs ZeroClick ${by_rail.zeroclick.total_requests} calls ($${by_rail.zeroclick.total_usdc.toFixed(4)}).`
    );
  }

  if (!platform.redis_configured) {
    findings.push(
      'Redis caching is not configured — repeat requests incur full Gemini/upstream API cost instead of serving cached responses at ~100% margin.'
    );
  }
  if (!platform.zeroclick_configured) {
    findings.push(
      'ZeroClick billing credentials are unconfigured, leaving one of two distribution and monetization rails inactive.'
    );
  }

  const proposals: Array<{
    title: string;
    category: ProposalCategory;
    priority: ProposalPriority;
    effort: ProposalEffort;
    expected_impact: string;
    rationale: string;
    action_steps: string[];
    target_endpoints: string[];
  }> = [];

  // 1. Thin-margin or high-cost optimization
  if (thinMarginEndpoints.length > 0) {
    const worst = thinMarginEndpoints.sort(
      (a, b) => (a.margin_pct ?? 100) - (b.margin_pct ?? 100)
    )[0];
    proposals.push({
      title: `Restore >75% gross margin on ${worst.endpoint}`,
      category: 'cost',
      priority: 'high',
      effort: 'low',
      expected_impact: `+15–30 pts margin recovery on ${worst.endpoint}`,
      rationale: `${worst.endpoint} ran at ${worst.margin_pct}% gross margin ($${worst.total_usdc.toFixed(4)} revenue vs $${worst.est_cost_usd.toFixed(4)} est. cost across ${worst.total_requests} calls). Capping thinking tokens or routing simpler inputs to Gemini Flash-Lite reduces COGS immediately.`,
      action_steps: [
        `Inspect costBreakdown metadata for ${worst.endpoint} to identify high-token prompts.`,
        'Cap Gemini thinkingBudget and maxOutputTokens or route basic requests to GEMINI_MODEL_LITE.',
        `Re-evaluate configured price ($${worst.configured_price_usd}) against competing x402 Bazaar listings.`,
      ],
      target_endpoints: [worst.endpoint],
    });
  } else if (!platform.redis_configured) {
    proposals.push({
      title: 'Enable Redis response caching for high-margin repeat queries',
      category: 'cost',
      priority: 'high',
      effort: 'low',
      expected_impact: '30–60% reduction in Gemini & external API COGS on repeat lookups',
      rationale: `REDIS_URL is currently unconfigured. Popular lookups (tickers, company domains, news topics) re-execute upstream fetches and LLM synthesis on every call instead of serving cached payloads at near-100% gross margin.`,
      action_steps: [
        'Provision a managed Redis instance (e.g. Railway Redis add-on) and set REDIS_URL.',
        'Verify /health reports redis: ok and monitor cost_providers decline in Admin Hub.',
        'Tune per-endpoint cache TTLs (5–15 min for sentiment/news, 24h for company profiles).',
      ],
      target_endpoints: ['/api/v1/sentiment', '/api/v1/company', '/api/v1/news/summary', '/api/v1/ticker-brief'],
    });
  }

  // 2. High-AOV composite adoption & pricing mix
  proposals.push({
    title: 'Grow high-AOV composite & sub-agent revenue mix',
    category: 'pricing',
    priority: 'high',
    effort: 'medium',
    expected_impact: '+40–80% lift in Average Order Value (AOV)',
    rationale:
      kpis.avg_order_value_usd !== null && kpis.avg_order_value_usd < 0.02
        ? `Current AOV is $${kpis.avg_order_value_usd.toFixed(4)}, heavily weighted toward sub-cent data endpoints. Composite services (/api/v1/ticker-brief at $0.02, /api/v1/prospect at $0.05, /api/v1/competitor at $0.10) yield 5x–50x more revenue per settlement.`
        : `Composite dossiers (/api/v1/ticker-brief at $0.02, /api/v1/prospect at $0.05, /api/v1/competitor at $0.10) and deep sub-agents ($0.05–$0.15) deliver the highest absolute profit per call and saw ${compositeRequests} calls this window.`,
    action_steps: [
      'Measure conversion from /api/v1/sentiment and /api/v1/company suggestedNext hints into composite dossiers by auditing multi-endpoint wallet sessions.',
      'Test batch or multi-entity variants (e.g., multi-ticker watchlist brief or batch prospect enrichment) to lift per-settlement value above $0.10.',
      'Promote /api/v1/competitor ($0.10) and /api/v1/prospect ($0.05) with verified mainnet seed calls and targeted external MCP/Bazaar directory listings.',
    ],
    target_endpoints: ['/api/v1/ticker-brief', '/api/v1/prospect', '/api/v1/competitor', '/api/v1/research'],
  });

  // 3. Dual-rail distribution (x402 + ZeroClick)
  const weakRail =
    !platform.zeroclick_configured || by_rail.zeroclick.total_requests < by_rail.x402.total_requests
      ? 'zeroclick'
      : 'x402';
  proposals.push({
    title:
      weakRail === 'zeroclick'
        ? 'Activate and grow ZeroClick storefront acquisition rail'
        : 'Accelerate x402 Bazaar & MCP registry discovery',
    category: 'growth',
    priority: 'high',
    effort: 'medium',
    expected_impact: '+25–60% new unique paying agents within 30 days',
    rationale:
      weakRail === 'zeroclick'
        ? `ZeroClick accounted for ${by_rail.zeroclick.total_requests} calls ($${by_rail.zeroclick.total_usdc.toFixed(4)}) compared to ${by_rail.x402.total_requests} x402 calls. ${
            platform.zeroclick_configured
              ? 'ZeroClick is configured but under-promoted.'
              : 'ZeroClick billing keys are currently not configured in this environment.'
          }`
        : `x402 accounted for ${by_rail.x402.total_requests} calls ($${by_rail.x402.total_usdc.toFixed(4)}) vs ${by_rail.zeroclick.total_requests} ZeroClick calls. Expanding MCP & Bazaar discovery can unlock autonomous wallet traffic.`,
    action_steps: [
      weakRail === 'zeroclick'
        ? 'Verify ZEROCLICK_SIGNING_SECRET, ZEROCLICK_USAGE_READ_KEY, and ZEROCLICK_USAGE_WRITE_KEY are set in production.'
        : `Run \`npm run is-listed\` and confirm all ${endpoints.length} endpoints are indexed on x402 Bazaar and Smithery MCP.`,
      'Audit /.well-known/x402, /openapi.json, /llms.txt, and ZeroClick manifest in production to verify live pricing and zero schema drift.',
      'Seed one verified mainnet transaction per zero-traffic endpoint so indexers rank all services as active.',
    ],
    target_endpoints: zeroTrafficEndpoints.slice(0, 4).map((e) => e.endpoint),
  });

  // 4. Repeat agent retention
  proposals.push({
    title: 'Convert single-call evaluators into recurring agent workflows',
    category: 'retention',
    priority: kpis.repeat_agent_rate_pct !== null && kpis.repeat_agent_rate_pct < 40 ? 'high' : 'medium',
    effort: 'medium',
    expected_impact: '+15–25% repeat buyer rate and higher LTV per wallet',
    rationale:
      kpis.unique_agents > 0
        ? `Only ${kpis.repeat_agents} of ${kpis.unique_agents} unique agents (${kpis.repeat_agent_rate_pct ?? 0}%) made more than one paid call in the last ${report.window_days} days.`
        : `Once initial paying agents arrive, turning single-call evaluators into automated recurring callers is the fastest path to predictable USDC revenue.`,
    action_steps: [
      'Inspect at_risk and churned wallets in the Admin Hub retention table to identify which endpoints precede drop-off.',
      'Audit p95 latency and upstream fallback rates on endpoints with low repeat usage to eliminate friction in multi-step chains.',
      'Publish turnkey recurring automation templates (e.g., scheduled watchlist briefs or CI PR review GitHub Actions) that drive repeat settlements.',
    ],
    target_endpoints: ['/api/v1/sentiment', '/api/v1/ticker-brief', '/api/v1/review/code'],
  });

  // 5. Activate zero-traffic or expand product catalog
  if (zeroTrafficEndpoints.length > 0) {
    proposals.push({
      title: `Activate ${zeroTrafficEndpoints.length} dormant catalog endpoints`,
      category: 'product',
      priority: 'medium',
      effort: 'low',
      expected_impact: 'Unlock unused catalog capacity across sub-agents and data APIs',
      rationale: `${zeroTrafficEndpoints
        .slice(0, 5)
        .map((e) => `${e.endpoint} ($${e.configured_price_usd})`)
        .join(', ')} received zero paid calls during this ${report.window_days}-day window. Live verification, mainnet seeding, and targeted pricing tests can turn dormant endpoints into revenue streams.`,
      action_steps: [
        'Run end-to-end smoke tests via `aiscale-pay` against each dormant endpoint to verify live response quality and settlement latency.',
        'Seed at least one verified mainnet call per zero-traffic endpoint so Bazaar and MCP registries rank them as active.',
        'Experiment with targeted pricing adjustments or external developer tutorials for dormant high-value sub-agents.',
      ],
      target_endpoints: zeroTrafficEndpoints.slice(0, 5).map((e) => e.endpoint),
    });
  }

  // 6. Fallback evergreen candidate (ensures >= 3 proposals if prior ones were implemented/dismissed)
  proposals.push({
    title: 'Run structured pricing & packaging experiments across top endpoints',
    category: 'pricing',
    priority: 'medium',
    effort: 'medium',
    expected_impact: '+15–30% net profit per 1,000 requests',
    rationale: `With ${endpoints.length} live endpoints and ${kpis.gross_margin_pct ?? 0}% overall gross margin, systematic price-elasticity tests on highest-volume routes can expand net profit without adding infrastructure overhead.`,
    action_steps: [
      'Benchmark current USDC per-call prices against competing x402 Bazaar listings for sentiment, company, and deep research.',
      'Test small price increases on inelastic sub-cent data endpoints while preserving composite bundle savings.',
      'Track 14-day revenue, request volume, and gross margin deltas in the Admin Hub after each pricing adjustment.',
    ],
    target_endpoints: activeEndpoints.slice(0, 4).map((e) => e.endpoint),
  });

  // Filter out proposals whose titles were already marked implemented or dismissed,
  // while guaranteeing at least 3 proposals to satisfy AdvisorOutputSchema.
  const excludedTitles = new Set(
    recentProposals
      .filter((p) => p.status === 'implemented' || p.status === 'dismissed')
      .map((p) => p.title.trim().toLowerCase())
  );
  const freshProposals = proposals.filter((p) => !excludedTitles.has(p.title.trim().toLowerCase()));
  const selectedProposals =
    freshProposals.length >= 3
      ? freshProposals.slice(0, 6)
      : [
          ...freshProposals,
          ...proposals.filter((p) => excludedTitles.has(p.title.trim().toLowerCase())),
        ].slice(0, 3);

  // Compute health score (0-100)
  let score = 45;
  if (kpis.total_requests > 0) score += 15;
  if (kpis.gross_margin_pct !== null && kpis.gross_margin_pct >= 70) score += 15;
  else if (kpis.gross_margin_pct !== null && kpis.gross_margin_pct >= 40) score += 8;
  if (kpis.repeat_agent_rate_pct !== null && kpis.repeat_agent_rate_pct >= 35) score += 10;
  if (platform.redis_configured) score += 5;
  if (platform.gemini_configured) score += 5;
  if (platform.zeroclick_configured) score += 5;
  score = Math.min(100, Math.max(10, score));

  const focusNote = focus ? ` Focusing specifically on "${focus}",` : '';
  const executiveSummary =
    kpis.total_requests === 0
      ? `Over the past ${report.window_days} days, AiScale had 0 settled transactions across ${endpoints.length} configured endpoints.${focusNote} Immediate priority is activating both x402 Bazaar and ZeroClick discovery channels, enabling Redis caching for margin protection, and directing agent traffic to high-AOV composite dossiers.`
      : `Over the past ${report.window_days} days, AiScale generated $${kpis.total_usdc.toFixed(4)} USDC across ${kpis.total_requests} paid calls from ${kpis.unique_agents} unique agents at a ${kpis.gross_margin_pct ?? 0}% gross margin ($${kpis.net_profit_usd.toFixed(4)} net profit).${focusNote} The biggest near-term upside comes from shifting traffic toward higher-AOV composite services, expanding dual-rail acquisition, and activating ${zeroTrafficEndpoints.length} dormant endpoints.`;

  const growthForecast: GrowthForecast = {
    current_30d_run_rate_usd: runRate30d,
    projected_30d_upside_pct: kpis.total_requests === 0 ? 100 : 45,
    top_growth_lever:
      kpis.total_requests === 0
        ? 'Activate x402 Bazaar + ZeroClick discovery and MCP distribution'
        : 'Drive higher AOV via /api/v1/ticker-brief, /api/v1/prospect, and /api/v1/competitor bundles',
    primary_risk:
      thinMarginEndpoints.length > 0
        ? `Margin compression on ${thinMarginEndpoints[0].endpoint} (${thinMarginEndpoints[0].margin_pct}%)`
        : zeroTrafficEndpoints.length >= 5
          ? `Low catalog utilization (${zeroTrafficEndpoints.length}/${endpoints.length} endpoints have zero traffic)`
          : 'Single-call agent churn and reliance on one billing rail',
  };

  return {
    health_score: score,
    executive_summary: executiveSummary,
    key_findings: findings.slice(0, 6),
    growth_forecast: growthForecast,
    proposals: selectedProposals,
  };
}

export async function generateGrowthProposal(
  options: GenerateProposalOptions = {}
): Promise<AdminProposalRun> {
  const days = Math.min(Math.max(Math.trunc(options.days ?? 30), 1), 365);
  const focus = options.focus?.trim() || null;

  const getReport = options.deps?.getReport ?? getAdminReport;
  const getRecent = options.deps?.getRecentProposals ?? getRecentProposalTitlesAndStatuses;
  const saveRun = options.deps?.saveRun ?? saveProposalRun;
  const callGemini = options.deps?.generateJson ?? generateGeminiJson;
  const apiKey =
    options.deps && 'apiKey' in options.deps ? options.deps.apiKey : getGeminiApiKey();

  const [report, recentProposals] = await Promise.all([getReport(days), getRecent()]);

  let output: AdvisorOutput;
  let generator: 'gemini' | 'heuristic' = 'heuristic';
  let model: string | null = null;
  let estCostUsd: number | null = null;

  if (apiKey) {
    const chosenModel = getGeminiModels().standard;
    try {
      const prompt = buildAdvisorPrompt(report, recentProposals, focus ?? undefined);
      const res = await callGemini({
        apiKey,
        model: chosenModel,
        systemInstruction: SYSTEM_INSTRUCTION,
        prompt,
        maxOutputTokens: 4096,
        thinkingBudget: 1024,
        timeoutMs: 35_000,
      });

      const parsedRaw = JSON.parse(stripJsonFences(res.text));
      output = AdvisorOutputSchema.parse(parsedRaw);
      generator = 'gemini';
      model = chosenModel;
      estCostUsd = estimateGeminiCostUSD(chosenModel, res.usage);
    } catch (err) {
      logger.warn('AI growth advisor Gemini call failed — falling back to heuristic engine', {
        error: err instanceof Error ? err.message : String(err),
      });
      output = buildHeuristicProposal(report, focus ?? undefined, recentProposals);
      generator = 'heuristic';
      model = null;
      estCostUsd = null;
    }
  } else {
    output = buildHeuristicProposal(report, focus ?? undefined, recentProposals);
  }

  const metricsSnapshot = {
    window_days: report.window_days,
    total_usdc: report.kpis.total_usdc,
    total_est_cost_usd: report.kpis.total_est_cost_usd,
    net_profit_usd: report.kpis.net_profit_usd,
    gross_margin_pct: report.kpis.gross_margin_pct,
    total_requests: report.kpis.total_requests,
    unique_agents: report.kpis.unique_agents,
    avg_order_value_usd: report.kpis.avg_order_value_usd,
  };

  return saveRun({
    window_days: days,
    focus,
    generator,
    model,
    est_cost_usd: estCostUsd,
    health_score: Math.round(output.health_score),
    executive_summary: output.executive_summary,
    key_findings: output.key_findings,
    growth_forecast: output.growth_forecast,
    metrics_snapshot: metricsSnapshot,
    proposals: output.proposals,
  });
}
