import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAdmin } from '../middleware/admin-auth';
import { getNetworkLabel } from '../config/network';
import { getGeminiApiKey } from '../utils/gemini';
import { renderAdminHubHtml } from './hub-ui';
import {
  getAdminReport,
  getAdminTransactions,
  getProposalRun,
  listProposalRuns,
  updateProposal,
  PROPOSAL_STATUSES,
  type BillingRail,
  type AdminReport,
  type AdminTransactionPage,
  type AdminProposalRun,
  type AdminProposalRunSummary,
  type AdminProposal,
  type ProposalStatus,
} from './queries';
import { generateGrowthProposal, type GenerateProposalOptions } from './advisor';

const GenerateProposalBodySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).optional(),
  focus: z.string().trim().max(400).optional(),
});

const UpdateProposalBodySchema = z
  .object({
    status: z.enum(PROPOSAL_STATUSES as unknown as [ProposalStatus, ...ProposalStatus[]]).optional(),
    admin_notes: z.string().max(2000).nullable().optional(),
  })
  .refine((v) => v.status !== undefined || v.admin_notes !== undefined, {
    message: 'At least one of status or admin_notes must be provided',
  });

export interface AdminRouterDeps {
  getAdminReport?: (days: number) => Promise<AdminReport>;
  getAdminTransactions?: (params: {
    limit?: number;
    offset?: number;
    service?: string;
    rail?: BillingRail;
  }) => Promise<AdminTransactionPage>;
  getProposalRun?: (runId?: string) => Promise<AdminProposalRun | null>;
  listProposalRuns?: (limit?: number) => Promise<AdminProposalRunSummary[]>;
  generateGrowthProposal?: (opts: GenerateProposalOptions) => Promise<AdminProposalRun>;
  updateProposal?: (
    proposalId: string,
    updates: { status?: ProposalStatus; admin_notes?: string | null }
  ) => Promise<AdminProposal | null>;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

function clampDays(raw: unknown, fallback = 30): number {
  const n = parseInt(String(raw ?? fallback), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, 365);
}

function parseOptionalInt(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = parseInt(String(raw), 10);
  return Number.isFinite(n) ? n : undefined;
}

function csvEscape(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function buildReportCsv(report: AdminReport): string {
  const lines: string[] = [
    '# Endpoint Performance Report',
    'endpoint,method,category,configured_price_usd,total_requests,unique_agents,total_usdc,est_cost_usd,net_profit_usd,margin_pct,revenue_share_pct',
  ];
  for (const e of report.endpoints) {
    lines.push(
      [
        e.endpoint,
        e.method,
        e.category,
        e.configured_price_usd,
        e.total_requests,
        e.unique_agents,
        e.total_usdc,
        e.est_cost_usd,
        e.net_profit_usd,
        e.margin_pct ?? '',
        e.revenue_share_pct ?? '',
      ]
        .map(csvEscape)
        .join(',')
    );
  }

  lines.push('');
  lines.push('# Daily Trend');
  lines.push('date,total_requests,unique_agents,total_usdc,est_cost_usd,net_profit_usd,x402_usdc,zeroclick_usdc');
  for (const d of report.daily_series) {
    lines.push(
      [
        d.date,
        d.total_requests,
        d.unique_agents,
        d.total_usdc,
        d.est_cost_usd,
        d.net_profit_usd,
        d.x402_usdc,
        d.zeroclick_usdc,
      ]
        .map(csvEscape)
        .join(',')
    );
  }

  return lines.join('\n') + '\n';
}

export function createAdminRouter(deps: AdminRouterDeps = {}): Router {
  const router = Router();

  const _getReport = deps.getAdminReport ?? getAdminReport;
  const _getTransactions = deps.getAdminTransactions ?? getAdminTransactions;
  const _getProposalRun = deps.getProposalRun ?? getProposalRun;
  const _listProposalRuns = deps.listProposalRuns ?? listProposalRuns;
  const _generateProposal = deps.generateGrowthProposal ?? generateGrowthProposal;
  const _updateProposal = deps.updateProposal ?? updateProposal;

  // Serve Admin Hub UI shell (no sensitive data embedded; API calls require ADMIN_API_KEY)
  router.get('/', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.send(renderAdminHubHtml());
  });

  // Protect all Admin Hub API endpoints with ADMIN_API_KEY
  router.use('/api', requireAdmin);

  router.get('/api/verify', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      providerName: process.env.PROVIDER_NAME ?? 'AiScale',
      network: getNetworkLabel(),
      wallet: process.env.WALLET_ADDRESS ?? 'NOT SET',
      geminiConfigured: Boolean(getGeminiApiKey()),
      verifiedAt: new Date().toISOString(),
    });
  });

  router.get(
    '/api/report',
    asyncHandler(async (req, res) => {
      const days = clampDays(req.query.days, 30);
      const report = await _getReport(days);
      res.json(report);
    })
  );

  router.get(
    '/api/transactions',
    asyncHandler(async (req, res) => {
      const limit = parseOptionalInt(req.query.limit);
      const offset = parseOptionalInt(req.query.offset);
      const service = typeof req.query.service === 'string' ? req.query.service : undefined;
      const railRaw = typeof req.query.rail === 'string' ? req.query.rail.trim() : '';
      const rail: BillingRail | undefined =
        railRaw === 'x402' || railRaw === 'zeroclick' ? railRaw : undefined;

      const page = await _getTransactions({ limit, offset, service, rail });
      res.json({
        ...page,
        generatedAt: new Date().toISOString(),
      });
    })
  );

  router.get(
    '/api/export',
    asyncHandler(async (req, res) => {
      const days = clampDays(req.query.days, 30);
      const format = String(req.query.format ?? 'json').toLowerCase();
      const report = await _getReport(days);

      if (format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="aiscale-report-${days}d.csv"`);
        res.send(buildReportCsv(report));
        return;
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="aiscale-report-${days}d.json"`);
      res.send(JSON.stringify(report, null, 2));
    })
  );

  router.get(
    '/api/proposals',
    asyncHandler(async (req, res) => {
      const runId = typeof req.query.runId === 'string' && req.query.runId.trim()
        ? req.query.runId.trim()
        : undefined;
      const [currentRun, runs] = await Promise.all([
        _getProposalRun(runId),
        _listProposalRuns(20),
      ]);
      res.json({
        currentRun,
        runs,
      });
    })
  );

  router.post(
    '/api/proposals/generate',
    asyncHandler(async (req, res) => {
      const parsed = GenerateProposalBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid request body',
          details: parsed.error.flatten(),
        });
        return;
      }

      const run = await _generateProposal({
        days: parsed.data.days ?? 30,
        focus: parsed.data.focus,
      });
      const runs = await _listProposalRuns(20);
      res.status(201).json({ run, runs });
    })
  );

  const handleProposalPatch = asyncHandler(async (req, res) => {
    const rawId = req.params.id;
    const proposalId = typeof rawId === 'string' ? rawId : '';
    if (!proposalId || proposalId.length > 100) {
      res.status(400).json({ error: 'Invalid proposal id' });
      return;
    }

    const parsed = UpdateProposalBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid proposal update payload',
        details: parsed.error.flatten(),
      });
      return;
    }

    const updated = await _updateProposal(proposalId, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Proposal not found' });
      return;
    }
    res.json({ proposal: updated });
  });

  router.patch('/api/proposals/:id', handleProposalPatch);
  router.post('/api/proposals/:id', handleProposalPatch);

  return router;
}
