#!/usr/bin/env node
/**
 * validate-x402.ts
 *
 * Automated preflight validator for all AiScale x402 endpoints and discovery
 * routes. Verifies:
 *   1. http:// -> https:// redirect (for https:// targets)
 *   2. Machine-readable discovery routes (/.well-known/x402, .json, /openapi.json,
 *      /llms.txt, /llms-full.txt, /.well-known/mcp.json, /.well-known/agent.json, POST /mcp)
 *   3. Every paid route in routeConfigs returns HTTP 402 with a valid
 *      PAYMENT-REQUIRED header and extensions.bazaar metadata
 *   4. Coinbase CDP POST /platform/v2/x402/validate preflight check per route
 *
 * Usage:
 *   npm run validate:x402
 *   npm run validate:x402 -- --url https://agents.aiscale.pro
 *   npm run validate:x402 -- --url http://127.0.0.1:3000 --skip-http-redirect --skip-cdp
 *   npm run validate:x402 -- --strict-cdp --json
 */
import 'dotenv/config';
import { routeConfigs } from '../config/x402-bazaar-config';

export const CDP_VALIDATE_URL = 'https://api.cdp.coinbase.com/platform/v2/x402/validate';

export interface ValidationTarget {
  routeKey: string;
  method: 'GET' | 'POST';
  templatePath: string;
  concretePath: string;
}

export interface PaymentChallengeCheck {
  ok: boolean;
  hasBazaarExtension: boolean;
  network?: string;
  payTo?: string;
  amount?: string;
  x402Version?: number;
  errors: string[];
}

export interface RouteValidationResult {
  routeKey: string;
  url: string;
  method: 'GET' | 'POST';
  httpStatus: number;
  challenge: PaymentChallengeCheck;
  cdp?: {
    status: 'pass' | 'fail' | 'skipped';
    httpStatus?: number;
    valid?: boolean;
    hasBazaarExtension?: boolean;
    detail?: string;
  };
  ok: boolean;
}

export function concretePathForTemplate(templatePath: string): string {
  if (templatePath === '/api/v1/news/summary') {
    return '/api/v1/news/summary?q=AI+agents';
  }
  return templatePath
    .replace(':ticker', 'NVDA')
    .replace(':domain', 'stripe.com')
    .replace(':email', 'patrick@stripe.com');
}

export function buildValidationTargets(): ValidationTarget[] {
  return Object.keys(routeConfigs).map((routeKey) => {
    const spaceIdx = routeKey.indexOf(' ');
    const method = (spaceIdx >= 0 ? routeKey.slice(0, spaceIdx) : 'GET').toUpperCase() as
      | 'GET'
      | 'POST';
    const templatePath = spaceIdx >= 0 ? routeKey.slice(spaceIdx + 1) : routeKey;
    return {
      routeKey,
      method,
      templatePath,
      concretePath: concretePathForTemplate(templatePath),
    };
  });
}

export function decodePaymentRequiredHeader(headerValue: string | null): Record<string, unknown> | null {
  if (!headerValue || !headerValue.trim()) return null;
  const trimmed = headerValue.trim();
  // Try base64-encoded JSON first (x402 v2 standard), then raw JSON fallback
  for (const candidate of [
    () => Buffer.from(trimmed, 'base64').toString('utf8'),
    () => trimmed,
  ]) {
    try {
      const parsed: unknown = JSON.parse(candidate());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next decoding strategy
    }
  }
  return null;
}

export function validatePaymentChallenge(
  httpStatus: number,
  paymentRequiredHeader: string | null,
  fallbackBody?: unknown
): PaymentChallengeCheck {
  const errors: string[] = [];
  if (httpStatus !== 402) {
    return {
      ok: false,
      hasBazaarExtension: false,
      errors: [`Expected HTTP 402, received HTTP ${httpStatus}`],
    };
  }

  const decoded =
    decodePaymentRequiredHeader(paymentRequiredHeader) ??
    (fallbackBody && typeof fallbackBody === 'object' && !Array.isArray(fallbackBody)
      ? (fallbackBody as Record<string, unknown>)
      : null);

  if (!decoded) {
    return {
      ok: false,
      hasBazaarExtension: false,
      errors: ['Missing or unparseable PAYMENT-REQUIRED header / 402 payload'],
    };
  }

  const accepts = Array.isArray(decoded.accepts)
    ? (decoded.accepts as Array<Record<string, unknown>>)
    : [];
  if (accepts.length === 0) {
    errors.push('PaymentRequired payload has empty accepts[]');
  }

  const first = accepts[0] ?? {};
  const scheme = typeof first.scheme === 'string' ? first.scheme : undefined;
  const network = typeof first.network === 'string' ? first.network : undefined;
  const payTo = typeof first.payTo === 'string' ? first.payTo : undefined;
  const rawAmount =
    typeof first.amount === 'string'
      ? first.amount
      : typeof first.maxAmountRequired === 'string'
        ? first.maxAmountRequired
        : undefined;

  if (scheme !== 'exact') errors.push(`Unexpected scheme: ${String(scheme)}`);
  if (!network) errors.push('Missing accepts[0].network');
  if (!payTo || !/^0x[0-9a-fA-F]{40}$/.test(payTo)) {
    errors.push(`Invalid or missing accepts[0].payTo: ${String(payTo)}`);
  }
  if (!rawAmount || !/^\d+$/.test(rawAmount) || BigInt(rawAmount) <= 0n) {
    errors.push(`Invalid or missing accepts[0].amount: ${String(rawAmount)}`);
  }

  const extensions =
    decoded.extensions && typeof decoded.extensions === 'object'
      ? (decoded.extensions as Record<string, unknown>)
      : undefined;
  const bazaar =
    extensions?.bazaar && typeof extensions.bazaar === 'object'
      ? (extensions.bazaar as Record<string, unknown>)
      : undefined;
  const hasBazaarExtension = Boolean(bazaar && (bazaar.info || bazaar.schema));
  if (!hasBazaarExtension) {
    errors.push('Missing extensions.bazaar discovery metadata in 402 payload');
  }

  const x402Version = typeof decoded.x402Version === 'number' ? decoded.x402Version : undefined;

  return {
    ok: errors.length === 0,
    hasBazaarExtension,
    network,
    payTo,
    amount: rawAmount,
    x402Version,
    errors,
  };
}

function readFlag(args: string[], flag: string): string | null {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkHttpsRedirect(baseUrl: string): Promise<{ ok: boolean; detail: string }> {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'https:') {
    return { ok: true, detail: 'Skipped (non-HTTPS target URL)' };
  }
  const httpUrl = `http://${parsed.host}/.well-known/x402`;
  try {
    const res = await fetchWithTimeout(httpUrl, { redirect: 'manual' });
    const location = res.headers.get('location') ?? '';
    const isRedirect = [301, 302, 307, 308].includes(res.status);
    if (isRedirect && location.startsWith('https://')) {
      return { ok: true, detail: `HTTP ${res.status} -> ${location}` };
    }
    return {
      ok: false,
      detail: `Expected redirect to https:// from ${httpUrl}, got HTTP ${res.status} (location=${location || 'none'})`,
    };
  } catch (err) {
    return {
      ok: false,
      detail: `Failed probing ${httpUrl}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function checkDiscoveryEndpoints(
  baseUrl: string
): Promise<Array<{ path: string; ok: boolean; detail: string }>> {
  const checks: Array<{ path: string; ok: boolean; detail: string }> = [];

  const getChecks: Array<{
    path: string;
    validate: (res: globalThis.Response, text: string) => string | null;
  }> = [
    {
      path: '/health',
      validate: (res, text) =>
        res.ok && text.includes('"status"') ? null : `HTTP ${res.status}`,
    },
    {
      path: '/.well-known/x402',
      validate: (res, text) => {
        if (!res.ok) return `HTTP ${res.status}`;
        const j = JSON.parse(text) as { services?: unknown[]; chainId?: string };
        return Array.isArray(j.services) && j.services.length > 0 && j.chainId
          ? null
          : 'Missing services[] or chainId';
      },
    },
    {
      path: '/.well-known/x402.json',
      validate: (res, text) => {
        if (!res.ok) return `HTTP ${res.status}`;
        const j = JSON.parse(text) as { services?: unknown[] };
        return Array.isArray(j.services) && j.services.length > 0 ? null : 'Missing services[]';
      },
    },
    {
      path: '/openapi.json',
      validate: (res, text) => {
        if (!res.ok) return `HTTP ${res.status}`;
        const j = JSON.parse(text) as { openapi?: string; paths?: Record<string, unknown> };
        return j.openapi && j.paths && Object.keys(j.paths).length > 0
          ? null
          : 'Invalid OpenAPI document';
      },
    },
    {
      path: '/llms.txt',
      validate: (res, text) =>
        res.ok && text.includes('# AiScale Agent Services') ? null : `HTTP ${res.status}`,
    },
    {
      path: '/llms-full.txt',
      validate: (res, text) =>
        res.ok && text.includes('# AiScale Agent Services') ? null : `HTTP ${res.status}`,
    },
    {
      path: '/.well-known/mcp.json',
      validate: (res, text) => {
        if (!res.ok) return `HTTP ${res.status}`;
        const j = JSON.parse(text) as { tools?: unknown[]; transport?: { endpoint?: string } };
        return Array.isArray(j.tools) && j.tools.length > 0 && j.transport?.endpoint
          ? null
          : 'Invalid MCP card';
      },
    },
    {
      path: '/.well-known/agent.json',
      validate: (res, text) => {
        if (!res.ok) return `HTTP ${res.status}`;
        const j = JSON.parse(text) as { skills?: unknown[] };
        return Array.isArray(j.skills) && j.skills.length > 0 ? null : 'Missing skills[]';
      },
    },
  ];

  for (const check of getChecks) {
    try {
      const res = await fetchWithTimeout(`${baseUrl}${check.path}`);
      const text = await res.text();
      const err = check.validate(res, text);
      checks.push({
        path: `GET ${check.path}`,
        ok: err === null,
        detail: err ?? `HTTP ${res.status}`,
      });
    } catch (err) {
      checks.push({
        path: `GET ${check.path}`,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Verify MCP Streamable HTTP tools/list
  try {
    const res = await fetchWithTimeout(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const text = await res.text();
    const ok = res.ok && text.includes('get_sentiment') && text.includes('run_account_recon_bundle');
    checks.push({
      path: 'POST /mcp (tools/list)',
      ok,
      detail: ok ? `HTTP ${res.status}` : `HTTP ${res.status}: ${text.slice(0, 120)}`,
    });
  } catch (err) {
    checks.push({
      path: 'POST /mcp (tools/list)',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return checks;
}

async function runCdpValidate(
  url: string,
  method: 'GET' | 'POST',
  strictCdp: boolean
): Promise<RouteValidationResult['cdp']> {
  try {
    const res = await fetchWithTimeout(CDP_VALIDATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ url, method }),
    });

    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      if (!strictCdp && (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 429)) {
        return {
          status: 'skipped',
          httpStatus: res.status,
          detail: `CDP /validate returned HTTP ${res.status} (non-strict mode)`,
        };
      }
      return {
        status: 'fail',
        httpStatus: res.status,
        detail: `CDP /validate HTTP ${res.status}: ${text.slice(0, 160)}`,
      };
    }

    const valid = parsed?.valid === true;
    const hasBazaar =
      parsed?.has_bazaar_extension === true || parsed?.hasBazaarExtension === true;
    const ok = valid && hasBazaar;
    return {
      status: ok ? 'pass' : 'fail',
      httpStatus: res.status,
      valid,
      hasBazaarExtension: hasBazaar,
      detail: ok
        ? 'valid=true, has_bazaar_extension=true'
        : `valid=${String(parsed?.valid)}, has_bazaar_extension=${String(parsed?.has_bazaar_extension ?? parsed?.hasBazaarExtension)}`,
    };
  } catch (err) {
    return {
      status: strictCdp ? 'fail' : 'skipped',
      detail: `CDP /validate request error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const baseUrl = (
    readFlag(args, '--url') ??
    process.env.PLATFORM_URL ??
    'https://agents.aiscale.pro'
  ).replace(/\/+$/, '');
  const skipHttpRedirect = args.includes('--skip-http-redirect');
  const skipCdp = args.includes('--skip-cdp') || !baseUrl.startsWith('https://');
  const strictCdp = args.includes('--strict-cdp');
  const jsonOutput = args.includes('--json');

  const httpsCheck = skipHttpRedirect
    ? { ok: true, detail: 'Skipped (--skip-http-redirect)' }
    : await checkHttpsRedirect(baseUrl);

  const discoveryChecks = await checkDiscoveryEndpoints(baseUrl);
  const targets = buildValidationTargets();
  const routeResults: RouteValidationResult[] = [];

  for (const target of targets) {
    const url = `${baseUrl}${target.concretePath}`;
    let httpStatus = 0;
    let challenge: PaymentChallengeCheck;

    try {
      const res = await fetchWithTimeout(url, {
        method: target.method,
        headers:
          target.method === 'POST'
            ? { 'Content-Type': 'application/json', Accept: 'application/json' }
            : { Accept: 'application/json' },
        body: target.method === 'POST' ? '{}' : undefined,
      });
      httpStatus = res.status;
      const prHeader = res.headers.get('payment-required');
      let bodyJson: unknown;
      const bodyText = await res.text();
      if (bodyText) {
        try {
          bodyJson = JSON.parse(bodyText);
        } catch {
          bodyJson = undefined;
        }
      }
      challenge = validatePaymentChallenge(httpStatus, prHeader, bodyJson);
    } catch (err) {
      challenge = {
        ok: false,
        hasBazaarExtension: false,
        errors: [`Request failed: ${err instanceof Error ? err.message : String(err)}`],
      };
    }

    const cdp = skipCdp ? undefined : await runCdpValidate(url, target.method, strictCdp);
    const cdpFailed = cdp?.status === 'fail';
    routeResults.push({
      routeKey: target.routeKey,
      url,
      method: target.method,
      httpStatus,
      challenge,
      ...(cdp ? { cdp } : {}),
      ok: challenge.ok && !cdpFailed,
    });
  }

  const allOk =
    httpsCheck.ok &&
    discoveryChecks.every((c) => c.ok) &&
    routeResults.every((r) => r.ok);

  if (jsonOutput) {
    console.log(
      JSON.stringify(
        {
          ok: allOk,
          baseUrl,
          checkedAt: new Date().toISOString(),
          httpsRedirect: httpsCheck,
          discovery: discoveryChecks,
          routes: routeResults,
        },
        null,
        2
      )
    );
  } else {
    console.log(`x402 Preflight Validator — ${baseUrl}\n`);
    console.log(`${httpsCheck.ok ? '✅' : '❌'} HTTPS redirect: ${httpsCheck.detail}`);
    console.log('\nDiscovery endpoints:');
    for (const c of discoveryChecks) {
      console.log(`  ${c.ok ? '✅' : '❌'} ${c.path.padEnd(28)} ${c.detail}`);
    }
    console.log(`\nPaywalled x402 routes (${routeResults.length}):`);
    for (const r of routeResults) {
      const icon = r.ok ? '✅' : '❌';
      const cdpNote = r.cdp ? ` | CDP: ${r.cdp.status} (${r.cdp.detail ?? ''})` : '';
      const detail = r.challenge.ok
        ? `HTTP 402 | ${r.challenge.network} | atomic=${r.challenge.amount} | bazaar=ok${cdpNote}`
        : `HTTP ${r.httpStatus} | ${r.challenge.errors.join('; ')}${cdpNote}`;
      console.log(`  ${icon} ${r.routeKey.padEnd(40)} ${detail}`);
    }
    const passedRoutes = routeResults.filter((r) => r.ok).length;
    console.log(
      `\nSummary: ${passedRoutes}/${routeResults.length} x402 routes valid, ` +
        `${discoveryChecks.filter((c) => c.ok).length}/${discoveryChecks.length} discovery checks passed.`
    );
  }

  process.exit(allOk ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
