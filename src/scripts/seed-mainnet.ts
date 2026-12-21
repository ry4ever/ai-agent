#!/usr/bin/env node
/**
 * seed-mainnet.ts
 *
 * Settles 1 real x402 payment on Base Mainnet against each unlisted route on
 * https://agents.aiscale.pro so the Coinbase CDP facilitator auto-indexes
 * every endpoint in the x402 Bazaar discovery feed.
 *
 * Usage:
 *   # Preview endpoints and total USDC without spending:
 *   npm run seed:mainnet -- --dry-run
 *
 *   # Seed the 8 currently unlisted routes (~$0.387 USDC, paid back to your wallet):
 *   read -s SEED_PRIVATE_KEY && SEED_PRIVATE_KEY=$SEED_PRIVATE_KEY npm run seed:mainnet
 *
 *   # Seed all 10 routes:
 *   SEED_PRIVATE_KEY=0x... npm run seed:mainnet -- --all
 *
 *   # Seed specific routes only:
 *   SEED_PRIVATE_KEY=0x... npm run seed:mainnet -- --only company,ticker-brief,prospect
 */

import 'dotenv/config';

const BASE_URL = (process.env.PLATFORM_URL ?? 'https://agents.aiscale.pro').replace(/\/+$/, '');
const RAW_KEY = (process.env.SEED_PRIVATE_KEY ?? process.env.MCP_PRIVATE_KEY ?? '').trim();

interface SeedTarget {
  id: string;
  label: string;
  method: 'GET' | 'POST';
  path: string;
  priceUsd: number;
  unlisted: boolean;
  body?: Record<string, unknown>;
}

const TARGETS: SeedTarget[] = [
  {
    id: 'sentiment',
    label: 'Sentiment (AAPL)',
    method: 'GET',
    path: '/api/v1/sentiment/AAPL',
    priceUsd: 0.002,
    unlisted: false,
  },
  {
    id: 'news',
    label: 'News summary',
    method: 'GET',
    path: '/api/v1/news/summary?q=AI+agents',
    priceUsd: 0.003,
    unlisted: true,
  },
  {
    id: 'company',
    label: 'Company profile (stripe.com)',
    method: 'GET',
    path: '/api/v1/company/stripe.com',
    priceUsd: 0.005,
    unlisted: false,
  },
  {
    id: 'enrich',
    label: 'Email enrichment',
    method: 'GET',
    path: '/api/v1/enrich/email/patrick@stripe.com',
    priceUsd: 0.008,
    unlisted: false,
  },
  {
    id: 'extract',
    label: 'Structured extraction',
    method: 'POST',
    path: '/api/v1/extract',
    priceUsd: 0.004,
    unlisted: true,
    body: { url: 'https://example.com' },
  },
  {
    id: 'ticker-brief',
    label: 'Ticker brief (NVDA)',
    method: 'GET',
    path: '/api/v1/ticker-brief/NVDA',
    priceUsd: 0.02,
    unlisted: false,
  },
  {
    id: 'prospect',
    label: 'Prospect dossier (stripe.com)',
    method: 'POST',
    path: '/api/v1/prospect',
    priceUsd: 0.05,
    unlisted: true,
    body: { domain: 'stripe.com', goal: 'Introduce automated API billing for AI agents' },
  },
  {
    id: 'competitor',
    label: 'Competitor dossier (stripe.com)',
    method: 'POST',
    path: '/api/v1/competitor',
    priceUsd: 0.1,
    unlisted: true,
    body: {
      domain: 'stripe.com',
      yourProduct: 'Pay-per-call x402 USDC micropayment API for AI agents',
    },
  },
  {
    id: 'prospect-enrich',
    label: 'Prospect + email enrich bundle (stripe.com)',
    method: 'POST',
    path: '/api/v1/bundle/prospect-enrich',
    priceUsd: 0.05,
    unlisted: true,
    body: {
      emails: ['patrick@stripe.com', 'john@stripe.com'],
      domain: 'stripe.com',
      goal: 'Introduce automated API billing for AI agents',
    },
  },
  {
    id: 'recon',
    label: 'Account recon bundle (stripe.com vs adyen.com)',
    method: 'POST',
    path: '/api/v1/bundle/recon',
    priceUsd: 0.12,
    unlisted: true,
    body: {
      emails: ['patrick@stripe.com'],
      domain: 'stripe.com',
      competitorDomain: 'adyen.com',
      yourProduct: 'Pay-per-call x402 USDC micropayment API for AI agents',
    },
  },
  {
    id: 'code',
    label: 'Code review',
    method: 'POST',
    path: '/api/v1/review/code',
    priceUsd: 0.05,
    unlisted: true,
    body: {
      code: 'export function add(a: number, b: number): number { return a + b; }',
      language: 'typescript',
    },
  },
  {
    id: 'contract',
    label: 'Contract analysis',
    method: 'POST',
    path: '/api/v1/analyze/contract',
    priceUsd: 0.1,
    unlisted: true,
    body: {
      text: 'Mutual NDA between Acme Corp and Beta LLC effective Jan 1, 2026. Both parties agree to keep confidential information secret for 2 years with standard exclusions and mutual indemnification.',
    },
  },
  {
    id: 'research',
    label: 'Research synthesis (quick)',
    method: 'POST',
    path: '/api/v1/research',
    priceUsd: 0.15,
    unlisted: true,
    body: {
      question: 'What is the x402 HTTP micropayment protocol on Base?',
      depth: 'quick',
    },
  },
];

function readFlag(args: string[], flag: string): string | null {
  const i = args.indexOf(flag);
  if (i === -1 || i + 1 >= args.length) return null;
  return args[i + 1];
}

function selectTargets(args: string[]): SeedTarget[] {
  const only = readFlag(args, '--only');
  if (only) {
    const wanted = new Set(only.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    const matched = TARGETS.filter((t) => wanted.has(t.id));
    const missing = [...wanted].filter((id) => !TARGETS.some((t) => t.id === id));
    if (missing.length > 0) {
      throw new Error(
        `Unknown target id(s): ${missing.join(', ')}. Valid ids: ${TARGETS.map((t) => t.id).join(', ')}`
      );
    }
    return matched;
  }
  if (args.includes('--all')) return TARGETS;
  return TARGETS.filter((t) => t.unlisted);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const selected = selectTargets(args);
  const totalUsd = selected.reduce((sum, t) => sum + t.priceUsd, 0);

  console.log('x402 Base Mainnet Bazaar Seeder');
  console.log(`Target:   ${BASE_URL}`);
  console.log(`Routes:   ${selected.length} (${selected.map((t) => t.id).join(', ')})`);
  console.log(`Est cost: $${totalUsd.toFixed(3)} USDC (settles to your receiving wallet)\n`);

  if (dryRun) {
    for (const t of selected) {
      console.log(`  [dry-run] ${t.method.padEnd(4)} ${t.path.padEnd(36)} $${t.priceUsd.toFixed(3)}`);
    }
    console.log('\nRemove --dry-run and pass SEED_PRIVATE_KEY to execute.');
    return;
  }

  if (!RAW_KEY) {
    console.error('Error: Set SEED_PRIVATE_KEY (or MCP_PRIVATE_KEY) to a 0x... private key funded with USDC on Base Mainnet.');
    process.exit(1);
  }

  const normalizedKey = (RAW_KEY.startsWith('0x') ? RAW_KEY : `0x${RAW_KEY}`) as `0x${string}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
    console.error('Error: SEED_PRIVATE_KEY must be a 64-character hex EVM private key (with or without 0x prefix).');
    process.exit(1);
  }

  const { wrapFetchWithPayment } = await import('@x402/fetch');
  const { x402Client } = await import('@x402/core/client');
  const { registerExactEvmScheme } = await import('@x402/evm/exact/client');
  const { privateKeyToAccount } = await import('viem/accounts');

  const account = privateKeyToAccount(normalizedKey);
  console.log(`Payer wallet: ${account.address}`);

  // Check Base Mainnet USDC balance before spending so low-balance 402s are obvious
  try {
    const paddedAddr = account.address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
    const rpcRes = await fetch('https://mainnet.base.org', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_call',
        params: [
          {
            to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
            data: `0x70a08231${paddedAddr}`,
          },
          'latest',
        ],
      }),
    });
    const rpcJson = (await rpcRes.json()) as { result?: string };
    if (rpcJson.result && rpcJson.result.startsWith('0x')) {
      const balUsdc = Number(BigInt(rpcJson.result)) / 1e6;
      console.log(`USDC balance: $${balUsdc.toFixed(6)} USDC (Base Mainnet)`);
      if (balUsdc < totalUsd) {
        console.log(`⚠️  Warning: balance ($${balUsdc.toFixed(4)}) is below estimated total ($${totalUsd.toFixed(3)}) — higher-priced routes will return 402.`);
      }
    }
  } catch {
    // Non-fatal balance check
  }
  console.log('');

  const client = new x402Client();
  registerExactEvmScheme(client, { signer: account });
  const fetchWithPay = wrapFetchWithPayment(fetch, client);

  let passed = 0;
  let failed = 0;

  for (const t of selected) {
    const url = `${BASE_URL}${t.path}`;
    process.stdout.write(`→ ${t.method.padEnd(4)} ${t.path} ($${t.priceUsd.toFixed(3)}) ... `);
    try {
      const res = await fetchWithPay(url, {
        method: t.method,
        headers: t.method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body: t.method === 'POST' ? JSON.stringify(t.body ?? {}) : undefined,
      });

      if (res.ok) {
        passed++;
        const text = await res.text();
        console.log(`✓ 200 OK (${text.length} bytes)`);
      } else {
        failed++;
        const text = await res.text();
        let detail = text.slice(0, 180);
        if (res.status === 402) {
          const prHeader = res.headers.get('payment-required');
          if (prHeader) {
            try {
              const decoded = JSON.parse(Buffer.from(prHeader, 'base64').toString('utf8')) as {
                error?: string;
                accepts?: Array<{ amount?: string }>;
              };
              if (decoded.error) {
                detail = `x402 error="${decoded.error}"`;
              }
            } catch {
              // ignore decode error
            }
          }
        }
        console.log(`✗ HTTP ${res.status}: ${detail}`);
      }
    } catch (err) {
      failed++;
      console.log(`✗ ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\nDone: ${passed} settled, ${failed} failed.`);
  if (passed > 0) {
    console.log('Wait ~30–60s for Bazaar indexing, then verify with: npm run is-listed');
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
