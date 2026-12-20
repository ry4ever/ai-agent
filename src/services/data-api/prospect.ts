import { Request, Response } from 'express';
import { z } from 'zod';
import { getEmailEnrichmentData, type EmailEnrichment } from './enrich';
import { getCompanyData, type CompanyProfile } from './company';
import { getNewsSummaryData, type NewsSummary } from './news';
import { logger } from '../../middleware/logger';
import { getCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';

const CACHE_TTL = 86400; // 24 hours

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
]);

export const ProspectRequestSchema = z
  .object({
    email: z.string().email().optional(),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9.-]{3,100}$/, 'Invalid domain name')
      .optional(),
    name: z.string().trim().max(120).optional(),
    role: z.string().trim().max(120).optional(),
    goal: z.string().trim().max(400).optional(),
  })
  .refine((d) => Boolean(d.email || d.domain), {
    message: 'Either "email" or "domain" must be provided',
  });

export interface ProspectDossier {
  executiveSummary: string;
  painPoints: string[];
  talkingPoints: string[];
  personalizationHooks: string[];
  suggestedSubjectLine: string;
  suggestedOpener: string;
  qualificationScore: number;
}

export interface ProspectResult {
  contact: EmailEnrichment | null;
  company: CompanyProfile | null;
  recentNews: NewsSummary[];
  dossier: ProspectDossier;
  generatedAt: string;
}

export function extractBusinessDomain(email?: string, explicitDomain?: string): string | null {
  if (explicitDomain) return explicitDomain.toLowerCase().trim();
  if (!email) return null;
  const parts = email.toLowerCase().trim().split('@');
  const domain = parts[1];
  if (!domain || FREE_EMAIL_DOMAINS.has(domain)) return null;
  return domain;
}

export interface ProspectInput {
  email?: string;
  domain?: string;
  name?: string;
  role?: string;
  goal?: string;
  /** Optional pre-fetched primary contact enrichment (used by bundle endpoints to avoid duplicate lookups). */
  preEnrichedContact?: EmailEnrichment | null;
}

export async function buildProspectData(
  req: Request,
  input: ProspectInput
): Promise<ProspectResult> {
  const { email, domain, name, role, goal, preEnrichedContact } = input;
  const normalizedEmail = email?.toLowerCase().trim();
  const businessDomain = extractBusinessDomain(normalizedEmail, domain);

  const cacheKey = hashCacheKey('prospect', {
    email: normalizedEmail ?? null,
    domain: businessDomain ?? null,
    name: name ?? null,
    role: role ?? null,
    goal: goal ?? null,
  });

  const cached = await getCachedJson<ProspectResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const [contact, company] = await Promise.all([
    preEnrichedContact !== undefined
      ? Promise.resolve(preEnrichedContact)
      : normalizedEmail
        ? getEmailEnrichmentData(normalizedEmail).catch(() => null)
        : Promise.resolve(null),
    businessDomain ? getCompanyData(req, businessDomain).catch(() => null) : Promise.resolve(null),
  ]);

  const newsQuery =
    company?.name && company.name !== businessDomain
      ? company.name
      : businessDomain ?? contact?.company ?? '';

  const newsResult = newsQuery
    ? await getNewsSummaryData(req, newsQuery).catch(() => ({ summaries: [] as NewsSummary[] }))
    : { summaries: [] as NewsSummary[] };

  const recentNews = newsResult.summaries.slice(0, 5);
  const dossier = await synthesizeProspectDossier(req, {
    contact,
    company,
    recentNews,
    nameHint: name,
    roleHint: role,
    goal,
  });

  const result: ProspectResult = {
    contact,
    company,
    recentNews,
    dossier,
    generatedAt: new Date().toISOString(),
  };

  await setCachedJson(cacheKey, CACHE_TTL, result);
  return result;
}

export async function prospectHandler(req: Request, res: Response): Promise<void> {
  const parseResult = ProspectRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const { email, domain, name, role, goal } = parseResult.data;
  const normalizedEmail = email?.toLowerCase().trim();
  const businessDomain = extractBusinessDomain(normalizedEmail, domain);

  try {
    const result = await buildProspectData(req, {
      email: normalizedEmail,
      domain,
      name,
      role,
      goal,
    });
    res.json(result);
  } catch (err) {
    logger.error('Prospect dossier failed', { email: normalizedEmail, domain: businessDomain, err });
    res.status(502).json({ error: 'Failed to generate prospect dossier' });
  }
}

async function synthesizeProspectDossier(
  req: Request,
  input: {
    contact: EmailEnrichment | null;
    company: CompanyProfile | null;
    recentNews: NewsSummary[];
    nameHint?: string;
    roleHint?: string;
    goal?: string;
  }
): Promise<ProspectDossier> {
  const { contact, company, recentNews, nameHint, roleHint, goal } = input;
  const personName = nameHint || contact?.fullName || 'the prospect';
  const companyName = company?.name || contact?.company || company?.domain || 'their company';

  const fallback: ProspectDossier = {
    executiveSummary: `${personName}${roleHint || contact?.role ? ` (${roleHint || contact?.role})` : ''} at ${companyName}${company?.industry ? ` (${company.industry})` : ''}.`,
    painPoints: [],
    talkingPoints: recentNews.slice(0, 2).map((n) => `Reference recent news: ${n.title}`),
    personalizationHooks: [
      ...(company?.techStack?.length ? [`Tech stack includes ${company.techStack.slice(0, 3).join(', ')}`] : []),
      ...(recentNews[0] ? [`Recent coverage: ${recentNews[0].title}`] : []),
    ],
    suggestedSubjectLine: `Quick idea for ${companyName}`,
    suggestedOpener: `Hi ${personName.split(' ')[0]}, noticed ${companyName}'s recent momentum and wanted to share a quick idea.`,
    qualificationScore: company ? 6 : 4,
  };

  const geminiKey = getGeminiApiKey();
  if (!geminiKey) {
    return fallback;
  }

  try {
    const model = getGeminiModels().lite;
    const { text: raw, usage } = await generateGeminiJson({
      apiKey: geminiKey,
      model,
      maxOutputTokens: 768,
      thinkingBudget: 0,
      timeoutMs: 15_000,
      prompt: `Build an actionable B2B sales / outreach prospect dossier grounded strictly in the provided data. Do not invent biographical facts, revenue numbers, or funding rounds not present below.

Contact: ${JSON.stringify({
        name: nameHint || contact?.fullName || null,
        role: roleHint || contact?.role || null,
        email: contact?.email || null,
        company: contact?.company || null,
        linkedinUrl: contact?.linkedinUrl || null,
        confidence: contact?.confidence ?? null,
      })}
Company: ${JSON.stringify(company)}
Recent company news:
${recentNews.map((n, i) => `${i + 1}. ${n.title} (${n.source}): ${n.summary}`).join('\n') || 'None'}
Outreach goal: ${goal || 'General B2B discovery & partnership outreach'}

Return a JSON object:
{
  "executiveSummary": "2-3 sentence briefing on this prospect and company",
  "painPoints": ["2-4 likely operational or strategic priorities based on industry/role/news"],
  "talkingPoints": ["2-4 specific angles tailored to this prospect"],
  "personalizationHooks": ["1-4 concrete facts from company profile, tech stack, or news"],
  "suggestedSubjectLine": "concise cold email subject line (<60 chars)",
  "suggestedOpener": "2-sentence personalized opening grounded in real details above",
  "qualificationScore": number (1-10 based on data completeness and business fit)
}`,
    });

    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/prospect',
        domain: company?.domain ?? null,
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as Partial<ProspectDossier>;
      return {
        executiveSummary: parsed.executiveSummary || fallback.executiveSummary,
        painPoints: Array.isArray(parsed.painPoints) ? parsed.painPoints.slice(0, 5) : fallback.painPoints,
        talkingPoints: Array.isArray(parsed.talkingPoints) ? parsed.talkingPoints.slice(0, 5) : fallback.talkingPoints,
        personalizationHooks: Array.isArray(parsed.personalizationHooks)
          ? parsed.personalizationHooks.slice(0, 5)
          : fallback.personalizationHooks,
        suggestedSubjectLine: parsed.suggestedSubjectLine || fallback.suggestedSubjectLine,
        suggestedOpener: parsed.suggestedOpener || fallback.suggestedOpener,
        qualificationScore:
          typeof parsed.qualificationScore === 'number' && Number.isFinite(parsed.qualificationScore)
            ? Math.max(1, Math.min(10, Math.round(parsed.qualificationScore)))
            : fallback.qualificationScore,
      };
    }
  } catch (err) {
    logger.warn('Gemini prospect dossier synthesis failed, returning deterministic dossier', { err });
  }

  return fallback;
}
