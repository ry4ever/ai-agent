import { AsyncLocalStorage } from 'async_hooks';

export type UpstreamProviderName =
  | 'alpha_vantage'
  | 'finviz'
  | 'yahoo_rss'
  | 'newsapi'
  | 'google_rss'
  | 'hunter'
  | 'email_derive'
  | 'clearbit'
  | 'web_scrape';

export interface ProviderCallRecord {
  provider: UpstreamProviderName;
  endpoint: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface ProviderMetricsSummary {
  provider: UpstreamProviderName;
  endpoint: string;
  calls: number;
  successes: number;
  errors: number;
  errorRatePct: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  lastStatus: 'ok' | 'error';
  lastError: string | null;
  lastCalledAt: string;
}

interface ProviderBucket {
  provider: UpstreamProviderName;
  endpoint: string;
  calls: number;
  successes: number;
  errors: number;
  totalLatencyMs: number;
  recentLatencies: number[];
  lastStatus: 'ok' | 'error';
  lastError: string | null;
  lastCalledAt: string;
}

const MAX_RECENT_SAMPLES = 200;
const buckets = new Map<string, ProviderBucket>();
const requestProvidersStore = new AsyncLocalStorage<Set<string>>();

/**
 * Runs a request within a provider-telemetry scope so response middleware can
 * stamp `X-Data-Provider` showing which upstream data source(s) served the call.
 */
export function runWithProviderContext<T>(fn: () => T): T {
  return requestProvidersStore.run(new Set<string>(), fn);
}

/**
 * Returns the upstream provider(s) recorded during the current request.
 */
export function getRequestProviders(): string[] {
  const set = requestProvidersStore.getStore();
  return set ? Array.from(set) : [];
}

/**
 * Records an upstream external-API or fallback provider attempt (latency + outcome).
 */
export function recordProviderCall(record: ProviderCallRecord): void {
  const latencyMs = Math.max(0, Math.round(record.latencyMs * 100) / 100);
  const key = `${record.endpoint}::${record.provider}`;
  const nowIso = new Date().toISOString();

  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = {
      provider: record.provider,
      endpoint: record.endpoint,
      calls: 0,
      successes: 0,
      errors: 0,
      totalLatencyMs: 0,
      recentLatencies: [],
      lastStatus: record.ok ? 'ok' : 'error',
      lastError: null,
      lastCalledAt: nowIso,
    };
    buckets.set(key, bucket);
  }

  bucket.calls += 1;
  if (record.ok) {
    bucket.successes += 1;
    bucket.lastStatus = 'ok';
    bucket.lastError = null;
  } else {
    bucket.errors += 1;
    bucket.lastStatus = 'error';
    bucket.lastError = (record.error ?? 'unknown error').slice(0, 200);
  }
  bucket.totalLatencyMs += latencyMs;
  bucket.recentLatencies.push(latencyMs);
  if (bucket.recentLatencies.length > MAX_RECENT_SAMPLES) {
    bucket.recentLatencies.shift();
  }
  bucket.lastCalledAt = nowIso;

  const reqSet = requestProvidersStore.getStore();
  if (reqSet && record.ok) {
    reqSet.add(record.provider);
  }
}

function computeP95(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return Math.round(sorted[idx] * 100) / 100;
}

/**
 * Returns live per-provider latency (avg + p95) and error-rate summaries
 * for `/health`, Admin Hub readiness, and post-integration benchmarking.
 */
export function getProviderTelemetrySummary(): ProviderMetricsSummary[] {
  return Array.from(buckets.values())
    .map((b) => ({
      provider: b.provider,
      endpoint: b.endpoint,
      calls: b.calls,
      successes: b.successes,
      errors: b.errors,
      errorRatePct: b.calls > 0 ? Math.round((b.errors / b.calls) * 10_000) / 100 : 0,
      avgLatencyMs: b.calls > 0 ? Math.round((b.totalLatencyMs / b.calls) * 100) / 100 : 0,
      p95LatencyMs: computeP95(b.recentLatencies),
      lastStatus: b.lastStatus,
      lastError: b.lastError,
      lastCalledAt: b.lastCalledAt,
    }))
    .sort((a, b) => b.calls - a.calls || a.endpoint.localeCompare(b.endpoint));
}

/**
 * Clears in-memory provider telemetry buckets (for deterministic unit tests).
 */
export function clearProviderTelemetry(): void {
  buckets.clear();
}
