import { v4 as uuidv4 } from 'uuid';
import { getPool } from '../db/queries';
import { SERVICE_DEFINITIONS } from '../config/services';
import { getNetworkLabel } from '../config/network';
import { getGeminiApiKey, getGeminiModels } from '../utils/gemini';
import { isZeroClickConfigured } from '../middleware/zeroclick-billing';
import { runHealthChecks, getUptimeSeconds, type HealthCheck } from '../discovery/health';
import {
  getProviderTelemetrySummary,
  type ProviderMetricsSummary,
} from '../utils/provider-telemetry';
import {
  getRetentionTelemetry,
  type RetentionTelemetrySummary,
} from '../middleware/retention-triggers';

export type BillingRail = 'x402' | 'zeroclick';
export type ProposalCategory = 'pricing' | 'growth' | 'retention' | 'cost' | 'product';
export type ProposalPriority = 'high' | 'medium' | 'low';
export type ProposalEffort = 'low' | 'medium' | 'high';
export type ProposalStatus = 'proposed' | 'approved' | 'in_progress' | 'implemented' | 'dismissed';

export const PROPOSAL_CATEGORIES: readonly ProposalCategory[] = [
  'pricing',
  'growth',
  'retention',
  'cost',
  'product',
] as const;

export const PROPOSAL_STATUSES: readonly ProposalStatus[] = [
  'proposed',
  'approved',
  'in_progress',
  'implemented',
  'dismissed',
] as const;

export interface PeriodKpis {
  total_usdc: number;
  total_est_cost_usd: number;
  net_profit_usd: number;
  gross_margin_pct: number | null;
  total_requests: number;
  unique_agents: number;
  repeat_agents: number;
  repeat_agent_rate_pct: number | null;
  avg_order_value_usd: number | null;
}

export interface PeriodDeltas {
  revenue_pct: number | null;
  profit_pct: number | null;
  requests_pct: number | null;
  unique_agents_pct: number | null;
  aov_pct: number | null;
}

export interface DailySeriesPoint {
  date: string;
  total_usdc: number;
  est_cost_usd: number;
  net_profit_usd: number;
  total_requests: number;
  unique_agents: number;
  x402_usdc: number;
  zeroclick_usdc: number;
}

export interface RailPerformance {
  total_usdc: number;
  est_cost_usd: number;
  net_profit_usd: number;
  margin_pct: number | null;
  total_requests: number;
  unique_agents: number;
  revenue_share_pct: number | null;
}

export interface EndpointPerformance {
  endpoint: string;
  catalog_endpoint: string;
  method: string;
  category: string;
  configured_price_usd: number;
  total_usdc: number;
  est_cost_usd: number;
  net_profit_usd: number;
  margin_pct: number | null;
  total_requests: number;
  unique_agents: number;
  avg_price_usd: number | null;
  revenue_share_pct: number | null;
}

export type AgentRetentionStatus = 'active' | 'at_risk' | 'churned' | 'single_call';

export interface TopAgentSummary {
  agent_address: string;
  total_usdc: number;
  est_cost_usd: number;
  net_profit_usd: number;
  total_requests: number;
  distinct_endpoints: number;
  favorite_endpoint: string;
  primary_rail: BillingRail;
  first_seen: string;
  last_seen: string;
  days_since_last_seen?: number | null;
  is_repeat?: boolean;
  retention_status?: AgentRetentionStatus;
}

/**
 * Classifies a paying agent's weekly retention health so the Admin Hub can
 * surface churn risk among high-spend wallets:
 * - active: seen within the last 7 days
 * - at_risk: repeat buyer quiet for 8–21 days
 * - churned: repeat buyer quiet for >21 days
 * - single_call: one-call wallet quiet for >7 days (never returned)
 */
export function classifyAgentRetention(params: {
  total_requests: number;
  last_seen: string;
  now?: Date;
}): {
  days_since_last_seen: number | null;
  is_repeat: boolean;
  retention_status: AgentRetentionStatus;
} {
  const nowMs = (params.now ?? new Date()).getTime();
  const lastMs = params.last_seen ? Date.parse(params.last_seen) : NaN;
  const daysSince = Number.isFinite(lastMs)
    ? Math.max(0, Math.round(((nowMs - lastMs) / 86_400_000) * 10) / 10)
    : null;
  const isRepeat = params.total_requests > 1;

  let retentionStatus: AgentRetentionStatus;
  if (daysSince === null || daysSince > 21) {
    retentionStatus = isRepeat ? 'churned' : 'single_call';
  } else if (daysSince > 7) {
    retentionStatus = isRepeat ? 'at_risk' : 'single_call';
  } else {
    retentionStatus = 'active';
  }

  return {
    days_since_last_seen: daysSince,
    is_repeat: isRepeat,
    retention_status: retentionStatus,
  };
}

export interface CostProviderSummary {
  provider: string;
  source: string;
  total_cost_usd: number;
  call_count: number;
}

export interface PlatformReadiness {
  network: string;
  wallet_configured: boolean;
  wallet_address: string;
  gemini_configured: boolean;
  gemini_models: { lite: string; standard: string; deep: string };
  zeroclick_configured: boolean;
  redis_configured: boolean;
  external_apis: {
    alpha_vantage: boolean;
    news_api: boolean;
    hunter: boolean;
    clearbit: boolean;
  };
  uptime_seconds: number;
  version: string;
  environment: string;
  health_checks: Record<string, HealthCheck>;
  provider_telemetry?: ProviderMetricsSummary[];
}

export interface SingleCallEndpointDropoff {
  endpoint: string;
  total_first_time_agents: number;
  single_call_agents: number;
  converted_agents: number;
  dropoff_rate_pct: number;
  repeat_conversion_pct: number;
  avg_first_spend_usd: number;
  trial_credit_enabled: boolean;
  recommended_trigger: string;
}

export interface RecentSingleCallAgent {
  agent_address: string;
  entry_endpoint: string;
  primary_rail: BillingRail;
  total_usdc: number;
  last_seen: string;
  days_since_last_seen: number | null;
}

export interface SingleCallDropoffReport {
  total_agents: number;
  single_call_agents: number;
  repeat_agents: number;
  single_call_rate_pct: number | null;
  repeat_rate_pct: number | null;
  by_entry_endpoint: SingleCallEndpointDropoff[];
  by_rail: {
    x402: { single_call: number; repeat: number };
    zeroclick: { single_call: number; repeat: number };
  };
  recent_single_call_agents: RecentSingleCallAgent[];
}

export interface AgentCohortRow {
  agent_address: string;
  total_requests: number;
  first_endpoint: string;
  primary_rail: BillingRail;
  total_usdc: number;
  first_seen: string;
  last_seen: string;
}

const TRIAL_CREDIT_ENTRY_ENDPOINTS = new Set([
  '/api/v1/sentiment',
  '/api/v1/extract',
  '/api/v1/company',
  '/api/v1/news/summary',
  '/api/v1/enrich/email',
]);

function recommendedTriggerForEndpoint(endpoint: string): string {
  switch (endpoint) {
    case '/api/v1/sentiment':
      return 'Auto 1st-call trial credit + X-Next-Recommended-Tools -> /api/v1/ticker-brief ($0.02)';
    case '/api/v1/company':
      return 'Auto 1st-call trial credit + X-X402-Discount -> /api/v1/bundle/recon ($0.12, 33% off)';
    case '/api/v1/extract':
      return 'Auto 1st-call trial credit + sub-50ms URL cache + /api/v1/competitor ($0.10)';
    case '/api/v1/enrich/email':
      return 'Auto Variant A ($0.008/7d) & B ($0.02/3d) credit + X-Retention-Offer -> /api/v1/bundle/prospect-enrich ($0.05, 38% off)';
    case '/api/v1/news/summary':
      return 'Auto 1st-call trial credit + /api/v1/ticker-brief ($0.02)';
    default:
      return 'Repeat-tier X-X402-Discount bundle offer + X-Next-Recommended-Tools';
  }
}

/**
 * Pure cohort analyzer that identifies where single-call agents drop off
 * (by entry endpoint and billing rail) so Admin Hub and the AI advisor can
 * target automated retention triggers at the highest-leverage funnels.
 */
export function buildSingleCallDropoffReport(
  rows: AgentCohortRow[],
  now = new Date()
): SingleCallDropoffReport {
  const endpointBuckets = new Map<
    string,
    { total: number; singleCall: number; converted: number; spendSum: number }
  >();
  const byRail = {
    x402: { single_call: 0, repeat: 0 },
    zeroclick: { single_call: 0, repeat: 0 },
  };
  const singleCallAgentsList: RecentSingleCallAgent[] = [];

  let singleCallTotal = 0;
  let repeatTotal = 0;

  for (const row of rows) {
    const endpoint = row.first_endpoint || 'unknown';
    const isSingle = row.total_requests <= 1;
    const railKey: BillingRail = row.primary_rail === 'zeroclick' ? 'zeroclick' : 'x402';

    const bucket = endpointBuckets.get(endpoint) ?? {
      total: 0,
      singleCall: 0,
      converted: 0,
      spendSum: 0,
    };
    bucket.total += 1;
    bucket.spendSum += row.total_usdc;
    if (isSingle) {
      bucket.singleCall += 1;
      singleCallTotal += 1;
      byRail[railKey].single_call += 1;
      const ret = classifyAgentRetention({
        total_requests: row.total_requests,
        last_seen: row.last_seen,
        now,
      });
      singleCallAgentsList.push({
        agent_address: row.agent_address,
        entry_endpoint: endpoint,
        primary_rail: railKey,
        total_usdc: roundUsd(row.total_usdc),
        last_seen: row.last_seen,
        days_since_last_seen: ret.days_since_last_seen,
      });
    } else {
      bucket.converted += 1;
      repeatTotal += 1;
      byRail[railKey].repeat += 1;
    }
    endpointBuckets.set(endpoint, bucket);
  }

  const totalAgents = rows.length;
  const byEntryEndpoint: SingleCallEndpointDropoff[] = Array.from(endpointBuckets.entries())
    .map(([endpoint, b]) => ({
      endpoint,
      total_first_time_agents: b.total,
      single_call_agents: b.singleCall,
      converted_agents: b.converted,
      dropoff_rate_pct: b.total > 0 ? Math.round((b.singleCall / b.total) * 10_000) / 100 : 0,
      repeat_conversion_pct: b.total > 0 ? Math.round((b.converted / b.total) * 10_000) / 100 : 0,
      avg_first_spend_usd: b.total > 0 ? roundUsd(b.spendSum / b.total) : 0,
      trial_credit_enabled: TRIAL_CREDIT_ENTRY_ENDPOINTS.has(endpoint),
      recommended_trigger: recommendedTriggerForEndpoint(endpoint),
    }))
    .sort(
      (a, b) =>
        b.single_call_agents - a.single_call_agents ||
        b.dropoff_rate_pct - a.dropoff_rate_pct ||
        b.total_first_time_agents - a.total_first_time_agents
    );

  singleCallAgentsList.sort((a, b) => Date.parse(b.last_seen || '0') - Date.parse(a.last_seen || '0'));

  return {
    total_agents: totalAgents,
    single_call_agents: singleCallTotal,
    repeat_agents: repeatTotal,
    single_call_rate_pct:
      totalAgents > 0 ? Math.round((singleCallTotal / totalAgents) * 10_000) / 100 : null,
    repeat_rate_pct:
      totalAgents > 0 ? Math.round((repeatTotal / totalAgents) * 10_000) / 100 : null,
    by_entry_endpoint: byEntryEndpoint,
    by_rail: byRail,
    recent_single_call_agents: singleCallAgentsList.slice(0, 10),
  };
}

export interface AdminReport {
  window_days: number;
  generated_at: string;
  kpis: PeriodKpis;
  previous_kpis: PeriodKpis;
  deltas: PeriodDeltas;
  daily_series: DailySeriesPoint[];
  by_rail: {
    x402: RailPerformance;
    zeroclick: RailPerformance;
  };
  endpoints: EndpointPerformance[];
  top_agents: TopAgentSummary[];
  single_call_dropoff?: SingleCallDropoffReport;
  retention_telemetry?: RetentionTelemetrySummary;
  cost_providers: CostProviderSummary[];
  platform: PlatformReadiness;
}

export interface AdminTransactionRow {
  id: string;
  tx_hash: string;
  agent_address: string;
  service_endpoint: string;
  amount_usdc: number;
  est_cost_usd: number;
  net_profit_usd: number;
  rail: BillingRail;
  network: string | null;
  timestamp: string;
  status: string;
  cost_breakdown: Array<{ provider: string; source: string; usd: number; detail?: Record<string, unknown> }>;
}

export interface AdminTransactionPage {
  transactions: AdminTransactionRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminProposal {
  id: string;
  run_id: string;
  title: string;
  category: ProposalCategory;
  priority: ProposalPriority;
  effort: ProposalEffort;
  expected_impact: string;
  rationale: string;
  action_steps: string[];
  target_endpoints: string[];
  status: ProposalStatus;
  admin_notes: string | null;
  updated_at: string;
  created_at: string;
}

export interface GrowthForecast {
  current_30d_run_rate_usd: number;
  projected_30d_upside_pct: number;
  top_growth_lever: string;
  primary_risk: string;
}

export interface AdminProposalRun {
  id: string;
  window_days: number;
  focus: string | null;
  generator: 'gemini' | 'heuristic';
  model: string | null;
  est_cost_usd: number | null;
  health_score: number;
  executive_summary: string;
  key_findings: string[];
  growth_forecast: GrowthForecast;
  metrics_snapshot: Record<string, unknown>;
  created_at: string;
  proposals: AdminProposal[];
}

export interface AdminProposalRunSummary {
  id: string;
  window_days: number;
  focus: string | null;
  generator: 'gemini' | 'heuristic';
  model: string | null;
  est_cost_usd: number | null;
  health_score: number;
  executive_summary: string;
  proposal_count: number;
  implemented_count: number;
  created_at: string;
}

export function normalizeEndpointLabel(rawEndpoint: string): string {
  return rawEndpoint.replace(/(\/:[^/]+)+$/, '');
}

function roundUsd(val: number): number {
  return Math.round(val * 1_000_000) / 1_000_000;
}

function computeMarginPct(revenue: number, cost: number): number | null {
  if (revenue <= 0) return null;
  return Math.round(((revenue - cost) / revenue) * 10_000) / 100;
}

function computeDeltaPct(current: number, previous: number): number | null {
  if (previous <= 0) {
    return current > 0 ? 100 : null;
  }
  return Math.round(((current - previous) / previous) * 10_000) / 100;
}

function isRealKey(value: string | undefined, placeholderPrefix: string): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  return !trimmed.toLowerCase().startsWith(placeholderPrefix);
}

const EST_COST_SQL = `CASE WHEN jsonb_typeof(metadata->'estCostUSD') = 'number' THEN (metadata->>'estCostUSD')::double precision ELSE 0 END`;
const RAIL_SQL = `CASE WHEN metadata->>'settled_via' = 'zeroclick' THEN 'zeroclick' ELSE 'x402' END`;

function buildPeriodKpis(row: Record<string, unknown> | undefined): PeriodKpis {
  const totalUsdc = parseFloat(String(row?.total_usdc ?? 0)) || 0;
  const totalEstCost = parseFloat(String(row?.est_cost_usd ?? 0)) || 0;
  const netProfit = totalUsdc - totalEstCost;
  const totalRequests = parseInt(String(row?.total_requests ?? 0), 10) || 0;
  const uniqueAgents = parseInt(String(row?.unique_agents ?? 0), 10) || 0;
  const repeatAgents = parseInt(String(row?.repeat_agents ?? 0), 10) || 0;

  return {
    total_usdc: roundUsd(totalUsdc),
    total_est_cost_usd: roundUsd(totalEstCost),
    net_profit_usd: roundUsd(netProfit),
    gross_margin_pct: computeMarginPct(totalUsdc, totalEstCost),
    total_requests: totalRequests,
    unique_agents: uniqueAgents,
    repeat_agents: repeatAgents,
    repeat_agent_rate_pct:
      uniqueAgents > 0 ? Math.round((repeatAgents / uniqueAgents) * 10_000) / 100 : null,
    avg_order_value_usd: totalRequests > 0 ? roundUsd(totalUsdc / totalRequests) : null,
  };
}

export async function getAdminReport(days = 30): Promise<AdminReport> {
  const db = getPool();
  const safeDays = Math.min(Math.max(Math.trunc(days || 30), 1), 365);

  const now = new Date();
  const currentStart = new Date(now.getTime() - safeDays * 86_400_000);
  const previousStart = new Date(currentStart.getTime() - safeDays * 86_400_000);

  const periodKpiSql = `
    WITH base AS (
      SELECT agent_address, amount_usdc, ${EST_COST_SQL} AS est_cost_usd
      FROM transactions
      WHERE timestamp >= $1 AND timestamp < $2
    ),
    agent_counts AS (
      SELECT agent_address, COUNT(*)::int AS cnt
      FROM base
      GROUP BY agent_address
    )
    SELECT
      COALESCE((SELECT SUM(amount_usdc) FROM base), 0) AS total_usdc,
      COALESCE((SELECT SUM(est_cost_usd) FROM base), 0) AS est_cost_usd,
      COALESCE((SELECT COUNT(*)::int FROM base), 0) AS total_requests,
      COALESCE((SELECT COUNT(*)::int FROM agent_counts), 0) AS unique_agents,
      COALESCE((SELECT COUNT(*)::int FROM agent_counts WHERE cnt > 1), 0) AS repeat_agents
  `;

  const [
    currentKpiRes,
    previousKpiRes,
    dailyRes,
    railRes,
    endpointRes,
    topAgentsRes,
    cohortRes,
    costProviderRes,
    healthChecks,
  ] = await Promise.all([
    db.query(periodKpiSql, [currentStart.toISOString(), now.toISOString()]),
    db.query(periodKpiSql, [previousStart.toISOString(), currentStart.toISOString()]),
    db.query(
      `SELECT
         TO_CHAR(DATE_TRUNC('day', timestamp AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
         COALESCE(SUM(amount_usdc), 0) AS total_usdc,
         COALESCE(SUM(${EST_COST_SQL}), 0) AS est_cost_usd,
         COUNT(*)::int AS total_requests,
         COUNT(DISTINCT agent_address)::int AS unique_agents,
         COALESCE(SUM(CASE WHEN ${RAIL_SQL} = 'x402' THEN amount_usdc ELSE 0 END), 0) AS x402_usdc,
         COALESCE(SUM(CASE WHEN ${RAIL_SQL} = 'zeroclick' THEN amount_usdc ELSE 0 END), 0) AS zeroclick_usdc
       FROM transactions
       WHERE timestamp >= $1
       GROUP BY 1
       ORDER BY 1 ASC`,
      [currentStart.toISOString()]
    ),
    db.query(
      `SELECT
         ${RAIL_SQL} AS rail,
         COALESCE(SUM(amount_usdc), 0) AS total_usdc,
         COALESCE(SUM(${EST_COST_SQL}), 0) AS est_cost_usd,
         COUNT(*)::int AS total_requests,
         COUNT(DISTINCT agent_address)::int AS unique_agents
       FROM transactions
       WHERE timestamp >= $1
       GROUP BY rail`,
      [currentStart.toISOString()]
    ),
    db.query(
      `SELECT
         service_endpoint AS endpoint,
         COALESCE(SUM(amount_usdc), 0) AS total_usdc,
         COALESCE(SUM(${EST_COST_SQL}), 0) AS est_cost_usd,
         COUNT(*)::int AS total_requests,
         COUNT(DISTINCT agent_address)::int AS unique_agents
       FROM transactions
       WHERE timestamp >= $1
       GROUP BY service_endpoint`,
      [currentStart.toISOString()]
    ),
    db.query(
      `WITH agent_agg AS (
         SELECT
           agent_address,
           COALESCE(SUM(amount_usdc), 0) AS total_usdc,
           COALESCE(SUM(${EST_COST_SQL}), 0) AS est_cost_usd,
           COUNT(*)::int AS total_requests,
           COUNT(DISTINCT service_endpoint)::int AS distinct_endpoints,
           MIN(timestamp) AS first_seen,
           MAX(timestamp) AS last_seen,
           MODE() WITHIN GROUP (ORDER BY service_endpoint) AS favorite_endpoint,
           MODE() WITHIN GROUP (ORDER BY ${RAIL_SQL}) AS primary_rail
         FROM transactions
         WHERE timestamp >= $1
         GROUP BY agent_address
       )
       SELECT * FROM agent_agg
       ORDER BY total_usdc DESC, total_requests DESC
       LIMIT 15`,
      [currentStart.toISOString()]
    ),
    db.query(
      `WITH ranked AS (
         SELECT
           agent_address,
           service_endpoint,
           ${RAIL_SQL} AS rail,
           amount_usdc,
           timestamp,
           ROW_NUMBER() OVER (PARTITION BY agent_address ORDER BY timestamp ASC) AS rn
         FROM transactions
         WHERE timestamp >= $1
       ),
       agg AS (
         SELECT
           agent_address,
           COUNT(*)::int AS total_requests,
           COALESCE(SUM(amount_usdc), 0) AS total_usdc,
           MIN(timestamp) AS first_seen,
           MAX(timestamp) AS last_seen,
           MODE() WITHIN GROUP (ORDER BY rail) AS primary_rail
         FROM ranked
         GROUP BY agent_address
       )
       SELECT
         a.agent_address,
         a.total_requests,
         a.total_usdc,
         a.first_seen,
         a.last_seen,
         a.primary_rail,
         f.service_endpoint AS first_endpoint
       FROM agg a
       LEFT JOIN ranked f ON f.agent_address = a.agent_address AND f.rn = 1`,
      [currentStart.toISOString()]
    ),
    db.query(
      `SELECT
         COALESCE(entry->>'provider', 'unknown') AS provider,
         COALESCE(entry->>'source', 'unknown') AS source,
         COALESCE(SUM(CASE WHEN jsonb_typeof(entry->'usd') = 'number' THEN (entry->>'usd')::double precision ELSE 0 END), 0) AS total_cost_usd,
         COUNT(*)::int AS call_count
       FROM transactions,
            LATERAL jsonb_array_elements(
              CASE WHEN jsonb_typeof(metadata->'costBreakdown') = 'array'
                   THEN metadata->'costBreakdown'
                   ELSE '[]'::jsonb
              END
            ) AS entry
       WHERE timestamp >= $1
       GROUP BY 1, 2
       ORDER BY total_cost_usd DESC
       LIMIT 15`,
      [currentStart.toISOString()]
    ),
    runHealthChecks(),
  ]);

  const kpis = buildPeriodKpis(currentKpiRes.rows[0]);
  const previousKpis = buildPeriodKpis(previousKpiRes.rows[0]);

  const deltas: PeriodDeltas = {
    revenue_pct: computeDeltaPct(kpis.total_usdc, previousKpis.total_usdc),
    profit_pct: computeDeltaPct(kpis.net_profit_usd, previousKpis.net_profit_usd),
    requests_pct: computeDeltaPct(kpis.total_requests, previousKpis.total_requests),
    unique_agents_pct: computeDeltaPct(kpis.unique_agents, previousKpis.unique_agents),
    aov_pct:
      kpis.avg_order_value_usd !== null && previousKpis.avg_order_value_usd !== null
        ? computeDeltaPct(kpis.avg_order_value_usd, previousKpis.avg_order_value_usd)
        : null,
  };

  // Fill every UTC calendar day in the window so charts have continuous axes
  const dailyMap = new Map<string, DailySeriesPoint>();
  for (const row of dailyRes.rows) {
    const rev = parseFloat(row.total_usdc) || 0;
    const cost = parseFloat(row.est_cost_usd) || 0;
    dailyMap.set(row.date, {
      date: row.date,
      total_usdc: roundUsd(rev),
      est_cost_usd: roundUsd(cost),
      net_profit_usd: roundUsd(rev - cost),
      total_requests: parseInt(row.total_requests, 10) || 0,
      unique_agents: parseInt(row.unique_agents, 10) || 0,
      x402_usdc: roundUsd(parseFloat(row.x402_usdc) || 0),
      zeroclick_usdc: roundUsd(parseFloat(row.zeroclick_usdc) || 0),
    });
  }

  const dailySeries: DailySeriesPoint[] = [];
  const chartDays = Math.min(safeDays, 90);
  for (let i = chartDays - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000);
    const key = d.toISOString().split('T')[0];
    dailySeries.push(
      dailyMap.get(key) ?? {
        date: key,
        total_usdc: 0,
        est_cost_usd: 0,
        net_profit_usd: 0,
        total_requests: 0,
        unique_agents: 0,
        x402_usdc: 0,
        zeroclick_usdc: 0,
      }
    );
  }

  // Billing rails
  const emptyRail = (): RailPerformance => ({
    total_usdc: 0,
    est_cost_usd: 0,
    net_profit_usd: 0,
    margin_pct: null,
    total_requests: 0,
    unique_agents: 0,
    revenue_share_pct: null,
  });
  const byRail = { x402: emptyRail(), zeroclick: emptyRail() };
  for (const row of railRes.rows) {
    const key: BillingRail = row.rail === 'zeroclick' ? 'zeroclick' : 'x402';
    const rev = parseFloat(row.total_usdc) || 0;
    const cost = parseFloat(row.est_cost_usd) || 0;
    byRail[key] = {
      total_usdc: roundUsd(rev),
      est_cost_usd: roundUsd(cost),
      net_profit_usd: roundUsd(rev - cost),
      margin_pct: computeMarginPct(rev, cost),
      total_requests: parseInt(row.total_requests, 10) || 0,
      unique_agents: parseInt(row.unique_agents, 10) || 0,
      revenue_share_pct:
        kpis.total_usdc > 0 ? Math.round((rev / kpis.total_usdc) * 10_000) / 100 : null,
    };
  }

  // Merge DB endpoint metrics with full SERVICE_DEFINITIONS catalog so zero-traffic services show up
  const dbEndpointMap = new Map<
    string,
    { total_usdc: number; est_cost_usd: number; total_requests: number; unique_agents: number }
  >();
  for (const row of endpointRes.rows) {
    dbEndpointMap.set(row.endpoint, {
      total_usdc: parseFloat(row.total_usdc) || 0,
      est_cost_usd: parseFloat(row.est_cost_usd) || 0,
      total_requests: parseInt(row.total_requests, 10) || 0,
      unique_agents: parseInt(row.unique_agents, 10) || 0,
    });
  }

  const seenEndpoints = new Set<string>();
  const endpoints: EndpointPerformance[] = SERVICE_DEFINITIONS.map((svc) => {
    const label = normalizeEndpointLabel(svc.endpoint);
    seenEndpoints.add(label);
    const stats = dbEndpointMap.get(label);
    const rev = stats?.total_usdc ?? 0;
    const cost = stats?.est_cost_usd ?? 0;
    const reqs = stats?.total_requests ?? 0;
    const agents = stats?.unique_agents ?? 0;
    return {
      endpoint: label,
      catalog_endpoint: svc.endpoint,
      method: svc.method,
      category: svc.category,
      configured_price_usd: parseFloat(svc.priceUSDC) || 0,
      total_usdc: roundUsd(rev),
      est_cost_usd: roundUsd(cost),
      net_profit_usd: roundUsd(rev - cost),
      margin_pct: computeMarginPct(rev, cost),
      total_requests: reqs,
      unique_agents: agents,
      avg_price_usd: reqs > 0 ? roundUsd(rev / reqs) : null,
      revenue_share_pct:
        kpis.total_usdc > 0 ? Math.round((rev / kpis.total_usdc) * 10_000) / 100 : null,
    };
  });

  // Include any legacy/custom endpoints present in transactions but not in catalog
  for (const [ep, stats] of dbEndpointMap.entries()) {
    if (seenEndpoints.has(ep)) continue;
    const rev = stats.total_usdc;
    const cost = stats.est_cost_usd;
    const reqs = stats.total_requests;
    endpoints.push({
      endpoint: ep,
      catalog_endpoint: ep,
      method: 'ANY',
      category: 'other',
      configured_price_usd: 0,
      total_usdc: roundUsd(rev),
      est_cost_usd: roundUsd(cost),
      net_profit_usd: roundUsd(rev - cost),
      margin_pct: computeMarginPct(rev, cost),
      total_requests: reqs,
      unique_agents: stats.unique_agents,
      avg_price_usd: reqs > 0 ? roundUsd(rev / reqs) : null,
      revenue_share_pct:
        kpis.total_usdc > 0 ? Math.round((rev / kpis.total_usdc) * 10_000) / 100 : null,
    });
  }

  endpoints.sort((a, b) => b.total_usdc - a.total_usdc || b.total_requests - a.total_requests);

  const topAgents: TopAgentSummary[] = topAgentsRes.rows.map((r) => {
    const rev = parseFloat(r.total_usdc) || 0;
    const cost = parseFloat(r.est_cost_usd) || 0;
    const totalRequests = parseInt(r.total_requests, 10) || 0;
    const lastSeen = r.last_seen ? new Date(r.last_seen).toISOString() : '';
    const retention = classifyAgentRetention({
      total_requests: totalRequests,
      last_seen: lastSeen,
      now,
    });
    return {
      agent_address: r.agent_address,
      total_usdc: roundUsd(rev),
      est_cost_usd: roundUsd(cost),
      net_profit_usd: roundUsd(rev - cost),
      total_requests: totalRequests,
      distinct_endpoints: parseInt(r.distinct_endpoints, 10) || 0,
      favorite_endpoint: r.favorite_endpoint ?? '',
      primary_rail: r.primary_rail === 'zeroclick' ? 'zeroclick' : 'x402',
      first_seen: r.first_seen ? new Date(r.first_seen).toISOString() : '',
      last_seen: lastSeen,
      ...retention,
    };
  });

  const singleCallDropoff = buildSingleCallDropoffReport(
    cohortRes.rows.map((r) => ({
      agent_address: r.agent_address,
      total_requests: parseInt(r.total_requests, 10) || 0,
      first_endpoint: r.first_endpoint ?? 'unknown',
      primary_rail: r.primary_rail === 'zeroclick' ? 'zeroclick' : 'x402',
      total_usdc: parseFloat(r.total_usdc) || 0,
      first_seen: r.first_seen ? new Date(r.first_seen).toISOString() : '',
      last_seen: r.last_seen ? new Date(r.last_seen).toISOString() : '',
    })),
    now
  );

  const costProviders: CostProviderSummary[] = costProviderRes.rows.map((r) => ({
    provider: r.provider,
    source: r.source,
    total_cost_usd: roundUsd(parseFloat(r.total_cost_usd) || 0),
    call_count: parseInt(r.call_count, 10) || 0,
  }));

  const platform: PlatformReadiness = {
    network: getNetworkLabel(),
    wallet_configured: Boolean(process.env.WALLET_ADDRESS?.trim()),
    wallet_address: process.env.WALLET_ADDRESS?.trim() || 'NOT SET',
    gemini_configured: Boolean(getGeminiApiKey()),
    gemini_models: getGeminiModels(),
    zeroclick_configured: isZeroClickConfigured(),
    redis_configured: Boolean(process.env.REDIS_URL?.trim()),
    external_apis: {
      alpha_vantage: isRealKey(process.env.ALPHA_VANTAGE_API_KEY, 'your_'),
      news_api: isRealKey(process.env.NEWS_API_KEY, 'your_'),
      hunter: isRealKey(process.env.HUNTER_API_KEY, 'your_'),
      clearbit: isRealKey(process.env.CLEARBIT_API_KEY, 'your_'),
    },
    uptime_seconds: getUptimeSeconds(),
    version: process.env.npm_package_version ?? '1.1.0',
    environment: process.env.NODE_ENV ?? 'development',
    health_checks: healthChecks,
    provider_telemetry: getProviderTelemetrySummary(),
  };

  return {
    window_days: safeDays,
    generated_at: now.toISOString(),
    kpis,
    previous_kpis: previousKpis,
    deltas,
    daily_series: dailySeries,
    by_rail: byRail,
    endpoints,
    top_agents: topAgents,
    single_call_dropoff: singleCallDropoff,
    retention_telemetry: getRetentionTelemetry(),
    cost_providers: costProviders,
    platform,
  };
}

export async function getAdminTransactions(params: {
  limit?: number;
  offset?: number;
  service?: string;
  rail?: BillingRail;
}): Promise<AdminTransactionPage> {
  const db = getPool();
  const limit = Math.min(Math.max(Math.trunc(params.limit ?? 50), 1), 200);
  const offset = Math.min(Math.max(Math.trunc(params.offset ?? 0), 0), 1_000_000);
  const service = params.service?.trim() || undefined;
  const rail = params.rail;

  const whereClauses: string[] = [];
  const filterArgs: unknown[] = [];

  if (service) {
    filterArgs.push(service);
    whereClauses.push(`service_endpoint = $${filterArgs.length}`);
  }
  if (rail === 'zeroclick') {
    whereClauses.push(`metadata->>'settled_via' = 'zeroclick'`);
  } else if (rail === 'x402') {
    whereClauses.push(`COALESCE(metadata->>'settled_via', '') <> 'zeroclick'`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const listArgs = [...filterArgs, limit, offset];
  const limitParam = `$${filterArgs.length + 1}`;
  const offsetParam = `$${filterArgs.length + 2}`;

  const [listRes, countRes] = await Promise.all([
    db.query(
      `SELECT
         id,
         tx_hash,
         agent_address,
         service_endpoint,
         amount_usdc::double precision AS amount_usdc,
         ${EST_COST_SQL} AS est_cost_usd,
         ${RAIL_SQL} AS rail,
         metadata->>'network' AS network,
         metadata->'costBreakdown' AS cost_breakdown,
         timestamp,
         status
       FROM transactions
       ${whereSql}
       ORDER BY timestamp DESC
       LIMIT ${limitParam} OFFSET ${offsetParam}`,
      listArgs
    ),
    db.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM transactions ${whereSql}`,
      filterArgs
    ),
  ]);

  const transactions: AdminTransactionRow[] = listRes.rows.map((r) => {
    const rev = parseFloat(r.amount_usdc) || 0;
    const cost = parseFloat(r.est_cost_usd) || 0;
    return {
      id: r.id,
      tx_hash: r.tx_hash,
      agent_address: r.agent_address,
      service_endpoint: r.service_endpoint,
      amount_usdc: roundUsd(rev),
      est_cost_usd: roundUsd(cost),
      net_profit_usd: roundUsd(rev - cost),
      rail: r.rail === 'zeroclick' ? 'zeroclick' : 'x402',
      network: r.network ?? null,
      timestamp: r.timestamp ? new Date(r.timestamp).toISOString() : '',
      status: r.status ?? 'confirmed',
      cost_breakdown: Array.isArray(r.cost_breakdown) ? r.cost_breakdown : [],
    };
  });

  return {
    transactions,
    total: countRes.rows[0]?.total ?? 0,
    limit,
    offset,
  };
}

function mapProposalRow(row: Record<string, unknown>): AdminProposal {
  return {
    id: String(row.id),
    run_id: String(row.run_id),
    title: String(row.title),
    category: (row.category as ProposalCategory) ?? 'growth',
    priority: (row.priority as ProposalPriority) ?? 'medium',
    effort: (row.effort as ProposalEffort) ?? 'medium',
    expected_impact: String(row.expected_impact ?? ''),
    rationale: String(row.rationale ?? ''),
    action_steps: Array.isArray(row.action_steps) ? (row.action_steps as string[]) : [],
    target_endpoints: Array.isArray(row.target_endpoints) ? (row.target_endpoints as string[]) : [],
    status: (row.status as ProposalStatus) ?? 'proposed',
    admin_notes: row.admin_notes ? String(row.admin_notes) : null,
    updated_at: row.updated_at ? new Date(String(row.updated_at)).toISOString() : '',
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : '',
  };
}

function mapRunRow(
  row: Record<string, unknown>,
  proposals: AdminProposal[]
): AdminProposalRun {
  const forecastRaw = (row.growth_forecast ?? {}) as Partial<GrowthForecast>;
  return {
    id: String(row.id),
    window_days: parseInt(String(row.window_days ?? 30), 10) || 30,
    focus: row.focus ? String(row.focus) : null,
    generator: row.generator === 'gemini' ? 'gemini' : 'heuristic',
    model: row.model ? String(row.model) : null,
    est_cost_usd:
      row.est_cost_usd !== null && row.est_cost_usd !== undefined
        ? roundUsd(Number(row.est_cost_usd))
        : null,
    health_score: parseInt(String(row.health_score ?? 0), 10) || 0,
    executive_summary: String(row.executive_summary ?? ''),
    key_findings: Array.isArray(row.key_findings) ? (row.key_findings as string[]) : [],
    growth_forecast: {
      current_30d_run_rate_usd: Number(forecastRaw.current_30d_run_rate_usd ?? 0),
      projected_30d_upside_pct: Number(forecastRaw.projected_30d_upside_pct ?? 0),
      top_growth_lever: String(forecastRaw.top_growth_lever ?? ''),
      primary_risk: String(forecastRaw.primary_risk ?? ''),
    },
    metrics_snapshot:
      row.metrics_snapshot && typeof row.metrics_snapshot === 'object'
        ? (row.metrics_snapshot as Record<string, unknown>)
        : {},
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : '',
    proposals,
  };
}

export interface SaveProposalRunInput {
  window_days: number;
  focus: string | null;
  generator: 'gemini' | 'heuristic';
  model: string | null;
  est_cost_usd: number | null;
  health_score: number;
  executive_summary: string;
  key_findings: string[];
  growth_forecast: GrowthForecast;
  metrics_snapshot: Record<string, unknown>;
  proposals: Array<{
    title: string;
    category: ProposalCategory;
    priority: ProposalPriority;
    effort: ProposalEffort;
    expected_impact: string;
    rationale: string;
    action_steps: string[];
    target_endpoints: string[];
  }>;
}

export async function saveProposalRun(input: SaveProposalRunInput): Promise<AdminProposalRun> {
  const db = getPool();
  const client = await db.connect();

  try {
    await client.query('BEGIN');
    const runId = uuidv4();
    const runRes = await client.query(
      `INSERT INTO admin_proposal_runs (
         id, window_days, focus, generator, model, est_cost_usd,
         health_score, executive_summary, key_findings, growth_forecast, metrics_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb)
       RETURNING *`,
      [
        runId,
        input.window_days,
        input.focus,
        input.generator,
        input.model,
        input.est_cost_usd,
        input.health_score,
        input.executive_summary,
        JSON.stringify(input.key_findings),
        JSON.stringify(input.growth_forecast),
        JSON.stringify(input.metrics_snapshot),
      ]
    );

    const savedProposals: AdminProposal[] = [];
    for (const p of input.proposals) {
      const propId = uuidv4();
      const propRes = await client.query(
        `INSERT INTO admin_proposals (
           id, run_id, title, category, priority, effort,
           expected_impact, rationale, action_steps, target_endpoints, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, 'proposed')
         RETURNING *`,
        [
          propId,
          runId,
          p.title.slice(0, 200),
          p.category,
          p.priority,
          p.effort,
          p.expected_impact,
          p.rationale,
          JSON.stringify(p.action_steps),
          JSON.stringify(p.target_endpoints),
        ]
      );
      savedProposals.push(mapProposalRow(propRes.rows[0]));
    }

    await client.query('COMMIT');
    return mapRunRow(runRes.rows[0], savedProposals);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listProposalRuns(limit = 20): Promise<AdminProposalRunSummary[]> {
  const db = getPool();
  const safeLimit = Math.min(Math.max(Math.trunc(limit || 20), 1), 100);
  const res = await db.query(
    `SELECT
       r.id, r.window_days, r.focus, r.generator, r.model, r.est_cost_usd,
       r.health_score, r.executive_summary, r.created_at,
       COUNT(p.id)::int AS proposal_count,
       COUNT(p.id) FILTER (WHERE p.status = 'implemented')::int AS implemented_count
     FROM admin_proposal_runs r
     LEFT JOIN admin_proposals p ON p.run_id = r.id
     GROUP BY r.id
     ORDER BY r.created_at DESC
     LIMIT $1`,
    [safeLimit]
  );

  return res.rows.map((r) => ({
    id: String(r.id),
    window_days: parseInt(String(r.window_days ?? 30), 10) || 30,
    focus: r.focus ? String(r.focus) : null,
    generator: r.generator === 'gemini' ? 'gemini' : 'heuristic',
    model: r.model ? String(r.model) : null,
    est_cost_usd:
      r.est_cost_usd !== null && r.est_cost_usd !== undefined
        ? roundUsd(Number(r.est_cost_usd))
        : null,
    health_score: parseInt(String(r.health_score ?? 0), 10) || 0,
    executive_summary: String(r.executive_summary ?? ''),
    proposal_count: parseInt(String(r.proposal_count ?? 0), 10) || 0,
    implemented_count: parseInt(String(r.implemented_count ?? 0), 10) || 0,
    created_at: r.created_at ? new Date(String(r.created_at)).toISOString() : '',
  }));
}

export async function getProposalRun(runId?: string): Promise<AdminProposalRun | null> {
  const db = getPool();
  const runRes = runId
    ? await db.query(`SELECT * FROM admin_proposal_runs WHERE id = $1`, [runId])
    : await db.query(`SELECT * FROM admin_proposal_runs ORDER BY created_at DESC LIMIT 1`);

  if (runRes.rows.length === 0) return null;

  const runRow = runRes.rows[0];
  const propRes = await db.query(
    `SELECT * FROM admin_proposals
     WHERE run_id = $1
     ORDER BY
       CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
       created_at ASC`,
    [runRow.id]
  );

  return mapRunRow(runRow, propRes.rows.map(mapProposalRow));
}

export async function getRecentProposalTitlesAndStatuses(
  limit = 25
): Promise<Array<{ title: string; category: string; status: string }>> {
  const db = getPool();
  const res = await db.query(
    `SELECT title, category, status
     FROM admin_proposals
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit]
  );
  return res.rows.map((r) => ({
    title: String(r.title),
    category: String(r.category),
    status: String(r.status),
  }));
}

export async function updateProposal(
  proposalId: string,
  updates: { status?: ProposalStatus; admin_notes?: string | null }
): Promise<AdminProposal | null> {
  const db = getPool();
  const sets: string[] = ['updated_at = NOW()'];
  const args: unknown[] = [];

  if (updates.status !== undefined) {
    args.push(updates.status);
    sets.push(`status = $${args.length}`);
  }
  if (updates.admin_notes !== undefined) {
    args.push(updates.admin_notes);
    sets.push(`admin_notes = $${args.length}`);
  }

  args.push(proposalId);
  const res = await db.query(
    `UPDATE admin_proposals
     SET ${sets.join(', ')}
     WHERE id = $${args.length}
     RETURNING *`,
    args
  );

  if (res.rows.length === 0) return null;
  return mapProposalRow(res.rows[0]);
}
