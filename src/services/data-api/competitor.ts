import { Request, Response } from 'express';
import { z } from 'zod';
import { getCompanyData, type CompanyProfile } from './company';
import { getNewsSummaryData, type NewsSummary } from './news';
import { extractUrlData, type ExtractResult } from './extract';
import { logger } from '../../middleware/logger';
import { getCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';

const CACHE_TTL = 86400; // 24 hours

export const CompetitorRequestSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.-]{3,100}$/, 'Invalid domain name'),
  focusUrl: z.string().url().optional(),
  yourProduct: z.string().trim().max(400).optional(),
});

export interface CompetitorDossier {
  executiveSummary: string;
  positioning: string;
  targetAudience: string;
  pricingSignals: string[];
  strengths: string[];
  weaknesses: string[];
  opportunitiesToWin: string[];
  recentMoves: string[];
  battlecardTalkingPoints: string[];
  threatLevel: 'low' | 'medium' | 'high';
}

export interface CompetitorResult {
  domain: string;
  company: CompanyProfile | null;
  extractedPage: ExtractResult | null;
  recentNews: NewsSummary[];
  dossier: CompetitorDossier;
  generatedAt: string;
}

async function fetchCompetitorPage(
  req: Request,
  domain: string,
  focusUrl?: string
): Promise<ExtractResult | null> {
  if (focusUrl) {
    return extractUrlData(req, focusUrl).catch((err) => {
      logger.warn('Competitor focusUrl extraction failed', { domain, focusUrl, err });
      return null;
    });
  }

  // Prefer pricing page for richer competitive intel; fall back to homepage.
  const pricingUrl = `https://${domain}/pricing`;
  const pricingData = await extractUrlData(req, pricingUrl).catch(() => null);
  if (pricingData && pricingData.wordCount >= 30) {
    return pricingData;
  }

  const homepageUrl = `https://${domain}`;
  return extractUrlData(req, homepageUrl).catch((err) => {
    logger.warn('Competitor homepage extraction failed', { domain, err });
    return pricingData;
  });
}

export interface CompetitorInput {
  domain: string;
  focusUrl?: string;
  yourProduct?: string;
}

export async function buildCompetitorData(
  req: Request,
  input: CompetitorInput
): Promise<CompetitorResult> {
  const { domain, focusUrl, yourProduct } = input;
  const normalizedDomain = domain.toLowerCase().trim();

  const cacheKey = hashCacheKey('competitor', {
    domain: normalizedDomain,
    focusUrl: focusUrl ?? null,
    yourProduct: yourProduct ?? null,
  });

  const cached = await getCachedJson<CompetitorResult>(cacheKey);
  if (cached) {
    return cached;
  }

  const [company, extractedPage] = await Promise.all([
    getCompanyData(req, normalizedDomain).catch(() => null),
    fetchCompetitorPage(req, normalizedDomain, focusUrl),
  ]);

  const newsQuery =
    company?.name && company.name !== normalizedDomain
      ? company.name
      : normalizedDomain;

  const newsResult = await getNewsSummaryData(req, newsQuery).catch(() => ({
    summaries: [] as NewsSummary[],
  }));
  const recentNews = newsResult.summaries.slice(0, 5);

  const dossier = await synthesizeCompetitorDossier(req, {
    domain: normalizedDomain,
    company,
    extractedPage,
    recentNews,
    yourProduct,
  });

  const result: CompetitorResult = {
    domain: normalizedDomain,
    company,
    extractedPage,
    recentNews,
    dossier,
    generatedAt: new Date().toISOString(),
  };

  await setCachedJson(cacheKey, CACHE_TTL, result);
  return result;
}

export async function competitorHandler(req: Request, res: Response): Promise<void> {
  const parseResult = CompetitorRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const { domain, focusUrl, yourProduct } = parseResult.data;

  try {
    const result = await buildCompetitorData(req, { domain, focusUrl, yourProduct });
    res.json(result);
  } catch (err) {
    logger.error('Competitor dossier failed', { domain, err });
    res.status(502).json({ error: 'Failed to generate competitor intelligence dossier', domain });
  }
}

async function synthesizeCompetitorDossier(
  req: Request,
  input: {
    domain: string;
    company: CompanyProfile | null;
    extractedPage: ExtractResult | null;
    recentNews: NewsSummary[];
    yourProduct?: string;
  }
): Promise<CompetitorDossier> {
  const { domain, company, extractedPage, recentNews, yourProduct } = input;
  const companyName = company?.name || domain;

  const pricingSignals = (extractedPage?.facts ?? [])
    .filter((f) => /\$|price|pricing|tier|plan|month|annual|enterprise|free|seat|usage/i.test(f))
    .slice(0, 5);

  const fallback: CompetitorDossier = {
    executiveSummary: `${companyName}${company?.industry ? ` operates in ${company.industry}` : ''}${company?.description ? `: ${company.description}` : '.'}`,
    positioning: company?.description || extractedPage?.title || `${companyName} (${domain})`,
    targetAudience: company?.industry ? `${company.industry} buyers` : 'General business buyers',
    pricingSignals,
    strengths: [
      ...(company?.techStack?.length ? [`Modern technical footprint (${company.techStack.slice(0, 4).join(', ')})`] : []),
      ...(recentNews[0] ? [`Active market visibility: ${recentNews[0].title}`] : []),
    ],
    weaknesses: [],
    opportunitiesToWin: [
      ...(pricingSignals.length === 0 ? ['Transparent self-serve pricing signals were limited — differentiate on clear, predictable pricing.'] : []),
      ...(yourProduct ? [`Position against ${companyName} by emphasizing: ${yourProduct}`] : []),
    ],
    recentMoves: recentNews.slice(0, 4).map((n) => `${n.title}${n.source ? ` (${n.source})` : ''}`),
    battlecardTalkingPoints: [
      ...(recentNews[0] ? [`Acknowledge recent coverage: "${recentNews[0].title}"`] : []),
      ...(extractedPage?.facts?.[0] ? [`Key public claim: ${extractedPage.facts[0]}`] : []),
    ],
    threatLevel: recentNews.length >= 3 ? 'high' : 'medium',
  };

  const geminiKey = getGeminiApiKey();
  if (!geminiKey) {
    return fallback;
  }

  try {
    const model = getGeminiModels().standard;
    const { text: raw, usage } = await generateGeminiJson({
      apiKey: geminiKey,
      model,
      maxOutputTokens: 1024,
      thinkingBudget: 0,
      timeoutMs: 20_000,
      prompt: `Build a concise, actionable Competitor Intelligence Dossier and sales battlecard for "${companyName}" (${domain}) grounded strictly in the provided company profile, extracted web page data, and recent news. Do not fabricate revenue, funding, or customer numbers not present in the input.

Company profile:
${JSON.stringify(company)}

Extracted page (${extractedPage?.url ?? 'none'}):
${JSON.stringify(
        extractedPage
          ? {
              title: extractedPage.title,
              entities: extractedPage.entities.slice(0, 15),
              facts: extractedPage.facts.slice(0, 10),
              tables: extractedPage.tables.slice(0, 2),
            }
          : null
      )}

Recent news:
${recentNews.map((n, i) => `${i + 1}. ${n.title} (${n.source}): ${n.summary}`).join('\n') || 'None'}

Caller's product/positioning context: ${yourProduct || 'General competitive evaluation'}

Return ONLY a valid JSON object:
{
  "executiveSummary": "2-3 sentence competitive overview grounded in the evidence above",
  "positioning": "1-2 sentences describing how this competitor positions itself in the market",
  "targetAudience": "Primary buyer persona / segment evidenced by the page and profile",
  "pricingSignals": ["up to 5 pricing tiers, monetization cues, or commercial packaging facts from the page/news"],
  "strengths": ["2-4 evidenced competitive strengths"],
  "weaknesses": ["2-4 evidenced gaps, friction points, or potential vulnerabilities"],
  "opportunitiesToWin": ["2-4 concrete ways to differentiate and win deals against them"],
  "recentMoves": ["up to 4 notable launches, partnerships, or news events"],
  "battlecardTalkingPoints": ["2-4 sharp sales/product talking points when competing head-to-head"],
  "threatLevel": "low" | "medium" | "high"
}`,
    });

    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/competitor',
        domain,
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as Partial<CompetitorDossier>;
      const validThreat =
        parsed.threatLevel === 'low' || parsed.threatLevel === 'medium' || parsed.threatLevel === 'high'
          ? parsed.threatLevel
          : fallback.threatLevel;

      return {
        executiveSummary: parsed.executiveSummary || fallback.executiveSummary,
        positioning: parsed.positioning || fallback.positioning,
        targetAudience: parsed.targetAudience || fallback.targetAudience,
        pricingSignals: Array.isArray(parsed.pricingSignals) ? parsed.pricingSignals.slice(0, 5) : fallback.pricingSignals,
        strengths: Array.isArray(parsed.strengths) ? parsed.strengths.slice(0, 5) : fallback.strengths,
        weaknesses: Array.isArray(parsed.weaknesses) ? parsed.weaknesses.slice(0, 5) : fallback.weaknesses,
        opportunitiesToWin: Array.isArray(parsed.opportunitiesToWin)
          ? parsed.opportunitiesToWin.slice(0, 5)
          : fallback.opportunitiesToWin,
        recentMoves: Array.isArray(parsed.recentMoves) ? parsed.recentMoves.slice(0, 5) : fallback.recentMoves,
        battlecardTalkingPoints: Array.isArray(parsed.battlecardTalkingPoints)
          ? parsed.battlecardTalkingPoints.slice(0, 5)
          : fallback.battlecardTalkingPoints,
        threatLevel: validThreat,
      };
    }
  } catch (err) {
    logger.warn('Gemini competitor dossier synthesis failed, returning deterministic dossier', { domain, err });
  }

  return fallback;
}
