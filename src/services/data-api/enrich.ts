import { Request, Response } from 'express';
import axios from 'axios';
import { getCachedJson, setCachedJson } from '../../utils/cache';
import { recordProviderCall } from '../../utils/provider-telemetry';
import { normalizeEmailEnrichment } from '../../utils/schema-guards';
import { logger } from '../../middleware/logger';
import { PRICING, microToUSD } from '../../config/pricing';
import { extractBusinessDomain } from '../../utils/email-domain';

const CACHE_TTL = 604800; // 7 days — minimizes paid contact API lookups

export interface EmailEnrichment {
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  company: string;
  role: string;
  linkedinUrl: string;
  confidence: number;
  cachedAt: string;
}

export async function getEmailEnrichmentData(rawEmail: string): Promise<EmailEnrichment> {
  const email = rawEmail.toLowerCase().trim();
  const cacheKey = `enrich:${email}`;

  const cached = await getCachedJson<EmailEnrichment>(cacheKey);
  if (cached) {
    return normalizeEmailEnrichment(cached, email);
  }

  const result = normalizeEmailEnrichment(await enrichEmail(email), email);
  await setCachedJson(cacheKey, CACHE_TTL, result);

  return result;
}

export async function enrichHandler(req: Request, res: Response): Promise<void> {
  const email = ((req.params['email'] as string) ?? '').toLowerCase().trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Invalid email address' });
    return;
  }

  try {
    const result = await getEmailEnrichmentData(email);
    const businessDomain = extractBusinessDomain(email);
    const bundlePrice = `$${microToUSD(PRICING.BUNDLE_PROSPECT_ENRICH)}`;
    const bundleExampleBody = businessDomain
      ? { emails: [email], domain: businessDomain }
      : { emails: [email] };
    const bundleDescription = businessDomain
      ? `BEST NEXT STEP for ${email}: Bundle up to 5 email enrichments at ${businessDomain} + full B2B prospect dossier (company profile, recent news, pain points & outreach opener) for ${bundlePrice} (save up to 38%).`
      : `BEST NEXT STEP for ${email}: Bundle up to 5 email enrichments + full B2B prospect dossier (company profile, recent news, pain points & outreach opener) for ${bundlePrice} (save up to 38%).`;

    res.json({
      ...result,
      recommendedBundle: {
        endpoint: 'POST /api/v1/bundle/prospect-enrich',
        mcpTool: 'run_prospect_enrich_bundle',
        priceUSDC: bundlePrice,
        maxSavingsPct: 38,
        description: bundleDescription,
        exampleBody: bundleExampleBody,
      },
      suggestedNext: [
        {
          endpoint: 'POST /api/v1/bundle/prospect-enrich',
          mcpTool: 'run_prospect_enrich_bundle',
          priceUSDC: bundlePrice,
          description: bundleDescription,
          exampleBody: bundleExampleBody,
        },
        {
          endpoint: 'POST /api/v1/prospect',
          mcpTool: 'build_prospect_dossier',
          priceUSDC: `$${microToUSD(PRICING.PROSPECT)}`,
          description: `Generate a complete B2B prospect dossier with company firmographics, news, personalization hooks, and a ready-to-send opener for ${email}.`,
          exampleBody: businessDomain ? { email, domain: businessDomain } : { email },
        },
      ],
    });
  } catch (err) {
    logger.error('Email enrichment failed', { email, err });
    res.status(502).json({ error: 'Failed to enrich email', email });
  }
}

async function enrichEmail(email: string): Promise<EmailEnrichment> {
  const hunterKey = process.env.HUNTER_API_KEY;

  // Hunter.io email enrichment
  if (hunterKey && hunterKey !== 'your_hunter_io_key') {
    const t0 = performance.now();
    try {
      const resp = await axios.get('https://api.hunter.io/v2/email-enrichment', {
        params: { email, api_key: hunterKey },
        timeout: 8000,
      });

      const data = resp.data as HunterEnrichmentResponse;
      if (data.data) {
        recordProviderCall({
          provider: 'hunter',
          endpoint: '/api/v1/enrich/email',
          ok: true,
          latencyMs: performance.now() - t0,
        });
        return mapHunterToEnrichment(email, data.data);
      }
      recordProviderCall({
        provider: 'hunter',
        endpoint: '/api/v1/enrich/email',
        ok: false,
        latencyMs: performance.now() - t0,
        error: 'empty_data',
      });
    } catch (err) {
      recordProviderCall({
        provider: 'hunter',
        endpoint: '/api/v1/enrich/email',
        ok: false,
        latencyMs: performance.now() - t0,
        error: err instanceof Error ? err.message : String(err),
      });
      logger.warn('Hunter.io API failed', { email, err });
    }
  }

  // Fallback: derive info from email domain
  const deriveStart = performance.now();
  const derived = deriveFromEmail(email);
  recordProviderCall({
    provider: 'email_derive',
    endpoint: '/api/v1/enrich/email',
    ok: true,
    latencyMs: performance.now() - deriveStart,
  });
  return derived;
}

interface HunterEnrichmentData {
  first_name?: string;
  last_name?: string;
  position?: string;
  company?: string;
  linkedin?: string;
  confidence?: number;
}

interface HunterEnrichmentResponse {
  data?: HunterEnrichmentData;
}

function mapHunterToEnrichment(email: string, data: HunterEnrichmentData): EmailEnrichment {
  const firstName = data.first_name ?? '';
  const lastName = data.last_name ?? '';
  return {
    email,
    firstName,
    lastName,
    fullName: [firstName, lastName].filter(Boolean).join(' '),
    company: data.company ?? '',
    role: data.position ?? '',
    linkedinUrl: data.linkedin ?? '',
    confidence: data.confidence ?? 0,
    cachedAt: new Date().toISOString(),
  };
}

function deriveFromEmail(email: string): EmailEnrichment {
  const [localPart, domain] = email.split('@');
  const nameParts = localPart.split(/[._-]/);
  const firstName = nameParts[0] ? capitalize(nameParts[0]) : '';
  const lastName = nameParts[1] ? capitalize(nameParts[1]) : '';
  const company = domain.split('.')[0];

  return {
    email,
    firstName,
    lastName,
    fullName: [firstName, lastName].filter(Boolean).join(' '),
    company: capitalize(company),
    role: '',
    linkedinUrl: '',
    confidence: 20,
    cachedAt: new Date().toISOString(),
  };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}
