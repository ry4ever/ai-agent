import { Request, Response } from 'express';
import { z } from 'zod';
import { getEmailEnrichmentData, type EmailEnrichment } from './enrich';
import {
  buildProspectData,
  extractBusinessDomain,
  type ProspectDossier,
  type ProspectResult,
} from './prospect';
import { buildCompetitorData, type CompetitorResult } from './competitor';
import type { CompanyProfile } from './company';
import type { NewsSummary } from './news';
import { PRICING } from '../../config/pricing';
import { getCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';
import { logger } from '../../middleware/logger';

const CACHE_TTL = 86400; // 24 hours
const MAX_BUNDLE_EMAILS = 5;

const DomainField = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]{3,100}$/, 'Invalid domain name');

export const ProspectEnrichBundleRequestSchema = z.object({
  emails: z
    .array(z.string().trim().email())
    .min(1, 'At least 1 email address is required')
    .max(MAX_BUNDLE_EMAILS, `At most ${MAX_BUNDLE_EMAILS} email addresses are allowed per bundle`),
  domain: DomainField.optional(),
  primaryEmail: z.string().trim().email().optional(),
  goal: z.string().trim().max(400).optional(),
});

export const ReconBundleRequestSchema = z
  .object({
    email: z.string().trim().email().optional(),
    emails: z
      .array(z.string().trim().email())
      .max(MAX_BUNDLE_EMAILS, `At most ${MAX_BUNDLE_EMAILS} email addresses are allowed per bundle`)
      .optional(),
    domain: DomainField.optional(),
    competitorDomain: DomainField.optional(),
    focusUrl: z.string().url().optional(),
    name: z.string().trim().max(120).optional(),
    role: z.string().trim().max(120).optional(),
    goal: z.string().trim().max(400).optional(),
    yourProduct: z.string().trim().max(400).optional(),
  })
  .refine((d) => Boolean(d.email || (d.emails && d.emails.length > 0) || d.domain), {
    message: 'At least one of "email", "emails", or "domain" must be provided',
  });

export interface BundlePricingSummary {
  bundlePriceUSD: number;
  standalonePriceUSD: number;
  savingsUSD: number;
  savingsPct: number;
  includedEndpoints: string[];
}

export interface ProspectEnrichBundleResult {
  domain: string | null;
  contacts: EmailEnrichment[];
  primaryContact: EmailEnrichment | null;
  company: CompanyProfile | null;
  recentNews: NewsSummary[];
  dossier: ProspectDossier;
  bundlePricing: BundlePricingSummary;
  generatedAt: string;
}

export interface ReconSummary {
  accountName: string;
  primaryContactName: string | null;
  primaryContactRole: string | null;
  competitorAnalyzed: string | null;
  threatLevel: 'low' | 'medium' | 'high' | null;
  qualificationScore: number;
  topPersonalizationHooks: string[];
  recommendedWinningAngle: string;
}

export interface ReconBundleResult {
  targetDomain: string | null;
  competitorDomain: string | null;
  contacts: EmailEnrichment[];
  prospect: ProspectResult;
  competitor: CompetitorResult | null;
  reconSummary: ReconSummary;
  bundlePricing: BundlePricingSummary;
  generatedAt: string;
}

function roundUsd(amount: number): number {
  return Math.round(amount * 1_000_000) / 1_000_000;
}

function microToNumber(micro: string): number {
  return parseInt(micro, 10) / 1_000_000;
}

function deduplicateEmails(emails: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of emails) {
    const normalized = raw.toLowerCase().trim();
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out.slice(0, MAX_BUNDLE_EMAILS);
}

function pickPrimaryContact(
  contacts: EmailEnrichment[],
  primaryEmail?: string
): EmailEnrichment | null {
  if (contacts.length === 0) return null;
  if (primaryEmail) {
    const normalized = primaryEmail.toLowerCase().trim();
    const explicit = contacts.find((c) => c.email === normalized);
    if (explicit) return explicit;
  }
  // Prefer highest confidence contact with a known role, then highest confidence overall.
  return [...contacts].sort((a, b) => {
    const aRoleScore = a.role ? 1 : 0;
    const bRoleScore = b.role ? 1 : 0;
    if (bRoleScore !== aRoleScore) return bRoleScore - aRoleScore;
    return b.confidence - a.confidence;
  })[0];
}

function resolveBusinessDomain(emails: string[], explicitDomain?: string): string | null {
  if (explicitDomain) return explicitDomain.toLowerCase().trim();
  for (const email of emails) {
    const domain = extractBusinessDomain(email);
    if (domain) return domain;
  }
  return null;
}

export function calculateBundlePricing(params: {
  bundlePriceUSD: number;
  standalonePriceUSD: number;
  includedEndpoints: string[];
}): BundlePricingSummary {
  const bundlePriceUSD = roundUsd(params.bundlePriceUSD);
  const standalonePriceUSD = roundUsd(params.standalonePriceUSD);
  const savingsUSD = roundUsd(Math.max(0, standalonePriceUSD - bundlePriceUSD));
  const savingsPct =
    standalonePriceUSD > 0
      ? Math.round((savingsUSD / standalonePriceUSD) * 1000) / 10
      : 0;

  return {
    bundlePriceUSD,
    standalonePriceUSD,
    savingsUSD,
    savingsPct,
    includedEndpoints: params.includedEndpoints,
  };
}

/**
 * POST /api/v1/bundle/prospect-enrich ($0.05 USDC)
 *
 * Discounted composite bundle combining POST /api/v1/prospect ($0.04) with
 * up to 5 parallel GET /api/v1/enrich/email/:email ($0.008 each) lookups in a
 * single settlement. Standalone value: $0.048–$0.080 (save up to 38%).
 */
export async function prospectEnrichBundleHandler(req: Request, res: Response): Promise<void> {
  const parseResult = ProspectEnrichBundleRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const { emails: rawEmails, domain, primaryEmail, goal } = parseResult.data;
  const emails = deduplicateEmails(rawEmails);
  const businessDomain = resolveBusinessDomain(emails, domain);

  const cacheKey = hashCacheKey('bundle:prospect-enrich', {
    emails,
    domain: businessDomain,
    primaryEmail: primaryEmail?.toLowerCase().trim() ?? null,
    goal: goal ?? null,
  });

  const cached = await getCachedJson<ProspectEnrichBundleResult>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const enrichedResults = await Promise.all(
      emails.map((email) => getEmailEnrichmentData(email).catch(() => null))
    );
    const contacts = enrichedResults.filter((c): c is EmailEnrichment => c !== null);
    const primaryContact = pickPrimaryContact(contacts, primaryEmail);

    const prospect = await buildProspectData(req, {
      email: primaryContact?.email ?? emails[0],
      domain: businessDomain ?? undefined,
      goal,
      preEnrichedContact: primaryContact,
    });

    const prospectPrice = microToNumber(PRICING.PROSPECT);
    const enrichPrice = microToNumber(PRICING.ENRICH);
    const bundlePrice = microToNumber(PRICING.BUNDLE_PROSPECT_ENRICH);
    const standalonePrice = prospectPrice + emails.length * enrichPrice;

    const result: ProspectEnrichBundleResult = {
      domain: businessDomain ?? prospect.company?.domain ?? null,
      contacts,
      primaryContact,
      company: prospect.company,
      recentNews: prospect.recentNews,
      dossier: prospect.dossier,
      bundlePricing: calculateBundlePricing({
        bundlePriceUSD: bundlePrice,
        standalonePriceUSD: standalonePrice,
        includedEndpoints: [
          'POST /api/v1/prospect',
          ...emails.map(() => 'GET /api/v1/enrich/email/:email'),
        ],
      }),
      generatedAt: new Date().toISOString(),
    };

    await setCachedJson(cacheKey, CACHE_TTL, result);
    res.json(result);
  } catch (err) {
    logger.error('Prospect + enrich bundle failed', { emails, domain: businessDomain, err });
    res.status(502).json({ error: 'Failed to generate prospect + email enrichment bundle' });
  }
}

/**
 * POST /api/v1/bundle/recon ($0.12 USDC)
 *
 * Full multi-endpoint Account Reconnaissance Bundle combining:
 *   - POST /api/v1/prospect ($0.04)
 *   - GET /api/v1/enrich/email/:email (up to 5 contacts × $0.008)
 *   - POST /api/v1/competitor ($0.10)
 *
 * Standalone value: $0.140–$0.180 → $0.12 package rate (14%–33% discount).
 */
export async function reconBundleHandler(req: Request, res: Response): Promise<void> {
  const parseResult = ReconBundleRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const {
    email,
    emails: rawEmails,
    domain,
    competitorDomain: explicitCompetitorDomain,
    focusUrl,
    name,
    role,
    goal,
    yourProduct,
  } = parseResult.data;

  const emails = deduplicateEmails([...(email ? [email] : []), ...(rawEmails ?? [])]);
  const targetDomain = resolveBusinessDomain(emails, domain);
  const competitorDomain = explicitCompetitorDomain ?? targetDomain;

  const cacheKey = hashCacheKey('bundle:recon', {
    emails,
    targetDomain,
    competitorDomain,
    focusUrl: focusUrl ?? null,
    name: name ?? null,
    role: role ?? null,
    goal: goal ?? null,
    yourProduct: yourProduct ?? null,
  });

  const cached = await getCachedJson<ReconBundleResult>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    // 1. Enrich all supplied contacts in parallel alongside competitor battlecard (if a domain is known)
    const [enrichedResults, competitor] = await Promise.all([
      Promise.all(emails.map((e) => getEmailEnrichmentData(e).catch(() => null))),
      competitorDomain
        ? buildCompetitorData(req, {
            domain: competitorDomain,
            focusUrl,
            yourProduct: yourProduct ?? goal,
          }).catch((err) => {
            logger.warn('Recon bundle competitor step failed', { competitorDomain, err });
            return null;
          })
        : Promise.resolve(null),
    ]);

    const contacts = enrichedResults.filter((c): c is EmailEnrichment => c !== null);
    const primaryContact = pickPrimaryContact(contacts, email);

    // 2. Build the prospect dossier reusing the pre-enriched primary contact
    const prospect = await buildProspectData(req, {
      email: primaryContact?.email ?? emails[0],
      domain: targetDomain ?? undefined,
      name,
      role,
      goal,
      preEnrichedContact: primaryContact ?? (emails.length === 0 ? null : undefined),
    });

    const prospectPrice = microToNumber(PRICING.PROSPECT);
    const enrichPrice = microToNumber(PRICING.ENRICH);
    const competitorPrice = microToNumber(PRICING.COMPETITOR);
    const bundlePrice = microToNumber(PRICING.BUNDLE_RECON);

    const includedEndpoints = ['POST /api/v1/prospect'];
    let standalonePrice = prospectPrice;
    for (let i = 0; i < emails.length; i++) {
      includedEndpoints.push('GET /api/v1/enrich/email/:email');
      standalonePrice += enrichPrice;
    }
    if (competitorDomain) {
      includedEndpoints.push('POST /api/v1/competitor');
      standalonePrice += competitorPrice;
    }

    const accountName =
      prospect.company?.name ||
      primaryContact?.company ||
      targetDomain ||
      competitorDomain ||
      'Target Account';

    const recommendedWinningAngle =
      competitor?.dossier.opportunitiesToWin?.[0] ||
      competitor?.dossier.battlecardTalkingPoints?.[0] ||
      prospect.dossier.talkingPoints?.[0] ||
      prospect.dossier.suggestedOpener;

    const reconSummary: ReconSummary = {
      accountName,
      primaryContactName: primaryContact?.fullName || name || null,
      primaryContactRole: primaryContact?.role || role || null,
      competitorAnalyzed: competitor?.domain ?? null,
      threatLevel: competitor?.dossier.threatLevel ?? null,
      qualificationScore: prospect.dossier.qualificationScore,
      topPersonalizationHooks: prospect.dossier.personalizationHooks.slice(0, 4),
      recommendedWinningAngle,
    };

    const result: ReconBundleResult = {
      targetDomain,
      competitorDomain: competitor?.domain ?? competitorDomain ?? null,
      contacts,
      prospect,
      competitor,
      reconSummary,
      bundlePricing: calculateBundlePricing({
        bundlePriceUSD: bundlePrice,
        standalonePriceUSD: standalonePrice,
        includedEndpoints,
      }),
      generatedAt: new Date().toISOString(),
    };

    await setCachedJson(cacheKey, CACHE_TTL, result);
    res.json(result);
  } catch (err) {
    logger.error('Recon bundle failed', { emails, targetDomain, competitorDomain, err });
    res.status(502).json({ error: 'Failed to generate account reconnaissance bundle' });
  }
}
