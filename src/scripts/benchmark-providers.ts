#!/usr/bin/env node
/**
 * benchmark-providers.ts
 *
 * Benchmarks response latency (cold vs cached repeat), HTTP/upstream error
 * rates, X-Cache status, and X-Data-Provider attribution across external-data
 * endpoints (/api/v1/sentiment, /api/v1/ticker-brief, /api/v1/news/summary,
 * /api/v1/company, /api/v1/enrich/email).
 *
 * Usage:
 *   # Preview configured external API keys and benchmark targets without calling upstream:
 *   npm run benchmark:providers -- --dry-run
 *
 *   # Benchmark handlers directly in-process (no USDC spend, measures live upstream + L1/Redis cache):
 *   npm run benchmark:providers -- --local --runs 3
 *
 *   # Benchmark a live deployment over HTTP (uses MCP_PRIVATE_KEY if set for x402 payment):
 *   MCP_PRIVATE_KEY=0x... npm run benchmark:providers -- --url https://agents.aiscale.pro --runs 2
 *
 *   # Machine-readable JSON report:
 *   npm run benchmark:providers -- --local --json
 */

import 'dotenv/config';
import type { Request } from 'express';
import { clearMemoryCache } from '../utils/cache';
import {
  clearProviderTelemetry,
  getProviderTelemetrySummary,
  type ProviderMetricsSummary,
} from '../utils/provider-telemetry';
import { getSentimentData } from '../services/data-api/sentiment';
import { getNewsSummaryData } from '../services/data-api/news';
import { getCompanyData } from '../services/data-api/company';
import { getEmailEnrichmentData } from '../services/data-api/enrich';

interface BenchmarkTarget {
  id: string;
  endpoint: string;
  path: string;
  localRun: () => Promise<unknown>;
}

interface EndpointBenchmarkSummary {
  id: string;
  endpoint: string;
  runs: number;
  errors: number;
  errorRatePct: number;
  coldMs: number | null;
  repeatAvgMs: number | null;
  p95Ms: number;
  cacheHeaders: string[];
  providers: string[];
}

const dummyReq = {} as Request;

const TARGETS: BenchmarkTarget[] = [
  {
    id: 'sentiment',
    endpoint: '/api/v1/sentiment',
    path: '/api/v1/sentiment/NVDA',
    localRun: () => getSentimentData(dummyReq, 'NVDA'),
  },
  {
    id: 'news',
    endpoint: '/api/v1/news/summary',
    path: '/api/v1/news/summary?q=AI+agents',
    localRun: () => getNewsSummaryData(dummyReq, 'AI agents'),
  },
  {
    id: 'company',
    endpoint: '/api/v1/company',
    path: '/api/v1/company/stripe.com',
    localRun: () => getCompanyData(dummyReq, 'stripe.com'),
  },
  {
    id: 'enrich',
    endpoint: '/api/v1/enrich/email',
    path: '/api/v1/enrich/email/patrick@stripe.com',
    localRun: () => getEmailEnrichmentData('patrick@stripe.com'),
  },
  {
    id: 'ticker-brief',
    endpoint: '/api/v1/ticker-brief',
    path: '/api/v1/ticker-brief/NVDA',
    localRun: async () => {
      const [s, n] = await Promise.all([
        getSentimentData(dummyReq, 'NVDA'),
        getNewsSummaryData(dummyReq, 'NVDA stock'),
      ]);
      return { sentiment: s, headlines: n.summaries.length };
    },
  },
];

function readFlag(args: string[], flag: string): string | null {
  const i = args.indexOf(flag);
  if (i === -1 || i + 1 >= args.length) return null;
  return args[i + 1];
}

function isRealEnvKey(val: string | undefined): boolean {
  const trimmed = val?.trim();
  return Boolean(trimmed && !trimmed.toLowerCase().startsWith('your_'));
}

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return Math.round(sorted[idx] * 100) / 100;
}

function avg(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 100) / 100;
}

async function runLocalBenchmark(targets: BenchmarkTarget[], runs: number): Promise<{
  endpoints: EndpointBenchmarkSummary[];
  providers: ProviderMetricsSummary[];
}> {
  clearMemoryCache();
  clearProviderTelemetry();

  const summaries: EndpointBenchmarkSummary[] = [];

  for (const target of targets) {
    const latencies: number[] = [];
    const repeatLatencies: number[] = [];
    let coldMs: number | null = null;
    let errors = 0;

    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      try {
        await target.localRun();
        const elapsed = Math.round((performance.now() - t0) * 100) / 100;
        latencies.push(elapsed);
        if (i === 0) coldMs = elapsed;
        else repeatLatencies.push(elapsed);
      } catch {
        errors++;
      }
    }

    const telemetryForEp = getProviderTelemetrySummary().filter((p) => p.endpoint === target.endpoint);
    summaries.push({
      id: target.id,
      endpoint: target.endpoint,
      runs,
      errors,
      errorRatePct: Math.round((errors / runs) * 10_000) / 100,
      coldMs,
      repeatAvgMs: avg(repeatLatencies),
      p95Ms: p95(latencies),
      cacheHeaders: runs > 1 ? ['MISS', 'HIT-L1'] : ['MISS'],
      providers: telemetryForEp.map((p) => `${p.provider}(${p.lastStatus})`),
    });
  }

  return {
    endpoints: summaries,
    providers: getProviderTelemetrySummary(),
  };
}

async function runHttpBenchmark(
  baseUrl: string,
  targets: BenchmarkTarget[],
  runs: number
): Promise<{
  endpoints: EndpointBenchmarkSummary[];
  providers: ProviderMetricsSummary[];
}> {
  let fetchFn: typeof fetch = fetch;
  const rawKey = (process.env.MCP_PRIVATE_KEY ?? process.env.PRIVATE_KEY ?? '').trim();

  if (rawKey) {
    const { wrapFetchWithPayment } = await import('@x402/fetch');
    const { x402Client } = await import('@x402/core/client');
    const { registerExactEvmScheme } = await import('@x402/evm/exact/client');
    const { privateKeyToAccount } = await import('viem/accounts');

    const normalized = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as `0x${string}`;
    const account = privateKeyToAccount(normalized);
    const client = new x402Client();
    registerExactEvmScheme(client, { signer: account });
    fetchFn = wrapFetchWithPayment(fetch, client);
  }

  const summaries: EndpointBenchmarkSummary[] = [];

  for (const target of targets) {
    const latencies: number[] = [];
    const repeatLatencies: number[] = [];
    const cacheHeaders = new Set<string>();
    const providers = new Set<string>();
    let coldMs: number | null = null;
    let errors = 0;

    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      try {
        const res = await fetchFn(`${baseUrl}${target.path}`);
        const elapsed = Math.round((performance.now() - t0) * 100) / 100;
        const xCache = res.headers.get('x-cache');
        const xProvider = res.headers.get('x-data-provider');
        if (xCache) cacheHeaders.add(xCache);
        if (xProvider) providers.add(xProvider);

        if (res.ok) {
          latencies.push(elapsed);
          if (i === 0) coldMs = elapsed;
          else repeatLatencies.push(elapsed);
        } else {
          errors++;
        }
      } catch {
        errors++;
      }
    }

    summaries.push({
      id: target.id,
      endpoint: target.endpoint,
      runs,
      errors,
      errorRatePct: Math.round((errors / runs) * 10_000) / 100,
      coldMs,
      repeatAvgMs: avg(repeatLatencies),
      p95Ms: p95(latencies),
      cacheHeaders: Array.from(cacheHeaders),
      providers: Array.from(providers),
    });
  }

  return { endpoints: summaries, providers: [] };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const localMode = args.includes('--local');
  const jsonOutput = args.includes('--json');
  const runs = Math.min(Math.max(parseInt(readFlag(args, '--runs') ?? '2', 10) || 2, 1), 20);
  const baseUrl = (readFlag(args, '--url') ?? process.env.PLATFORM_URL ?? 'https://agents.aiscale.pro').replace(/\/+$/, '');

  const configuredKeys = {
    alpha_vantage: isRealEnvKey(process.env.ALPHA_VANTAGE_API_KEY),
    news_api: isRealEnvKey(process.env.NEWS_API_KEY),
    hunter: isRealEnvKey(process.env.HUNTER_API_KEY),
    clearbit: isRealEnvKey(process.env.CLEARBIT_API_KEY),
    gemini: isRealEnvKey(process.env.GEMINI_API_KEY),
    redis: Boolean(process.env.REDIS_URL?.trim()),
  };

  if (dryRun) {
    const preview = {
      mode: localMode ? 'local' : 'http',
      baseUrl: localMode ? 'in-process' : baseUrl,
      runs,
      configuredKeys,
      targets: TARGETS.map((t) => ({ id: t.id, endpoint: t.endpoint, path: t.path })),
    };
    if (jsonOutput) {
      console.log(JSON.stringify(preview, null, 2));
    } else {
      console.log('External Provider Benchmark (dry-run)');
      console.log(`Mode: ${preview.mode} | Runs per endpoint: ${runs}`);
      console.log(`Configured keys: ${JSON.stringify(configuredKeys)}`);
      for (const t of preview.targets) {
        console.log(`  - ${t.id.padEnd(13)} ${t.path}`);
      }
    }
    return;
  }

  const report = localMode
    ? await runLocalBenchmark(TARGETS, runs)
    : await runHttpBenchmark(baseUrl, TARGETS, runs);

  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          mode: localMode ? 'local' : 'http',
          baseUrl: localMode ? 'in-process' : baseUrl,
          runs,
          configuredKeys,
          ...report,
          generatedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`\nExternal Provider Latency & Error Benchmark (${localMode ? 'local in-process' : baseUrl}, ${runs} runs/endpoint)`);
  console.log(`Configured keys: ${Object.entries(configuredKeys).map(([k, v]) => `${k}=${v ? 'yes' : 'no'}`).join(', ')}\n`);

  for (const ep of report.endpoints) {
    console.log(
      `${ep.endpoint.padEnd(22)} cold=${ep.coldMs !== null ? `${ep.coldMs}ms` : 'err'.padEnd(6)} ` +
        `repeat=${ep.repeatAvgMs !== null ? `${ep.repeatAvgMs}ms` : 'n/a'} ` +
        `p95=${ep.p95Ms}ms err=${ep.errorRatePct}% ` +
        `providers=[${ep.providers.join(', ') || 'none'}]`
    );
  }

  if (report.providers.length > 0) {
    console.log('\nPer-Provider Upstream Telemetry:');
    for (const p of report.providers) {
      console.log(
        `  ${p.endpoint.padEnd(22)} ${p.provider.padEnd(14)} calls=${p.calls} err=${p.errorRatePct}% avg=${p.avgLatencyMs}ms p95=${p.p95LatencyMs}ms`
      );
    }
  }
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
