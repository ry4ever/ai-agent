import { Request, Response } from 'express';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { getOrComputeCachedJson } from '../../utils/cache';
import { recordProviderCall } from '../../utils/provider-telemetry';
import { normalizeCompanyProfile } from '../../utils/schema-guards';
import { logger } from '../../middleware/logger';
import { safeFetch } from '../../utils/ssrf-guard';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { PRICING, microToUSD } from '../../config/pricing';

const CACHE_TTL = 86400; // 24 hours

export interface CompanyProfile {
  domain: string;
  name: string;
  description: string;
  industry: string;
  employeeCount: string;
  founded: string;
  location: string;
  socialLinks: Record<string, string>;
  techStack: string[];
  cachedAt: string;
}

export async function getCompanyData(req: Request, rawDomain: string): Promise<CompanyProfile> {
  const domain = rawDomain.toLowerCase().trim();
  const cacheKey = `company:${domain}`;

  const raw = await getOrComputeCachedJson<CompanyProfile>(cacheKey, CACHE_TTL, async () =>
    normalizeCompanyProfile(await fetchCompanyProfile(req, domain), domain)
  );
  return normalizeCompanyProfile(raw, domain);
}

export async function companyHandler(req: Request, res: Response): Promise<void> {
  const domain = ((req.params['domain'] as string) ?? '').toLowerCase().trim();

  if (!domain || !/^[a-z0-9.-]{3,100}$/.test(domain)) {
    res.status(400).json({ error: 'Invalid domain name' });
    return;
  }

  try {
    const result = await getCompanyData(req, domain);
    res.json({
      ...result,
      recommendedBundle: {
        endpoint: 'POST /api/v1/bundle/prospect-enrich',
        mcpTool: 'run_prospect_enrich_bundle',
        priceUSDC: `$${microToUSD(PRICING.BUNDLE_PROSPECT_ENRICH)}`,
        maxSavingsPct: 38,
        description: `Bundle up to 5 email enrichments at ${domain} + full B2B prospect dossier (company profile, recent news, pain points & outreach opener) for $${microToUSD(PRICING.BUNDLE_PROSPECT_ENRICH)} (save up to 38%).`,
        exampleBody: { domain, emails: [`hello@${domain}`] },
      },
      suggestedNext: [
        {
          endpoint: 'POST /api/v1/prospect',
          mcpTool: 'build_prospect_dossier',
          priceUSDC: `$${microToUSD(PRICING.PROSPECT)}`,
          description: `Build a B2B sales prospect dossier for ${domain} combining contact enrichment, company profile, recent news, pain points, and a ready-to-send outreach opener.`,
          exampleBody: { domain },
        },
        {
          endpoint: 'POST /api/v1/competitor',
          mcpTool: 'build_competitor_dossier',
          priceUSDC: `$${microToUSD(PRICING.COMPETITOR)}`,
          description: `Build a Competitor Intelligence Dossier for ${domain} combining company profile, pricing/product page extraction, recent news, SWOT analysis, and battlecard talking points.`,
          exampleBody: { domain },
        },
      ],
    });
  } catch (err) {
    logger.error('Company profile fetch failed', { domain, err });
    res.status(502).json({ error: 'Failed to fetch company profile', domain });
  }
}

async function fetchCompanyProfile(req: Request, domain: string): Promise<CompanyProfile> {
  const profile: CompanyProfile = {
    domain,
    name: '',
    description: '',
    industry: '',
    employeeCount: 'Unknown',
    founded: 'Unknown',
    location: 'Unknown',
    socialLinks: {},
    techStack: [],
    cachedAt: new Date().toISOString(),
  };

  // Try Clearbit free tier
  const clearbitKey = process.env.CLEARBIT_API_KEY;
  if (clearbitKey && clearbitKey !== 'your_clearbit_key') {
    const t0 = performance.now();
    try {
      const resp = await axios.get(`https://company.clearbit.com/v2/companies/find`, {
        params: { domain },
        headers: { Authorization: `Bearer ${clearbitKey}` },
        timeout: 8000,
      });
      const data = resp.data as ClearbitCompany;
      recordProviderCall({
        provider: 'clearbit',
        endpoint: '/api/v1/company',
        ok: true,
        latencyMs: performance.now() - t0,
      });
      return mapClearbitToProfile(domain, data);
    } catch (err) {
      recordProviderCall({
        provider: 'clearbit',
        endpoint: '/api/v1/company',
        ok: false,
        latencyMs: performance.now() - t0,
        error: err instanceof Error ? err.message : String(err),
      });
      logger.warn('Clearbit API failed, falling back to scrape', { domain, err });
    }
  }

  // Fallback: scrape company website (+ Gemini Flash-Lite structured extraction)
  return scrapeCompanyWebsite(req, domain, profile);
}

interface ClearbitCompany {
  name?: string;
  description?: string;
  category?: { industry?: string };
  metrics?: { employees?: number; employeesRange?: string };
  foundedYear?: number;
  geo?: { city?: string; country?: string };
  twitter?: { handle?: string };
  linkedin?: { handle?: string };
  facebook?: { handle?: string };
  tech?: string[];
}

function mapClearbitToProfile(domain: string, data: ClearbitCompany): CompanyProfile {
  return {
    domain,
    name: data.name ?? domain,
    description: data.description ?? '',
    industry: data.category?.industry ?? 'Unknown',
    employeeCount: data.metrics?.employeesRange ?? String(data.metrics?.employees ?? 'Unknown'),
    founded: data.foundedYear ? String(data.foundedYear) : 'Unknown',
    location: [data.geo?.city, data.geo?.country].filter(Boolean).join(', ') || 'Unknown',
    socialLinks: {
      ...(data.twitter?.handle ? { twitter: `https://twitter.com/${data.twitter.handle}` } : {}),
      ...(data.linkedin?.handle ? { linkedin: `https://linkedin.com/company/${data.linkedin.handle}` } : {}),
      ...(data.facebook?.handle ? { facebook: `https://facebook.com/${data.facebook.handle}` } : {}),
    },
    techStack: data.tech ?? [],
    cachedAt: new Date().toISOString(),
  };
}

async function scrapeCompanyWebsite(
  req: Request,
  domain: string,
  profile: CompanyProfile
): Promise<CompanyProfile> {
  const scrapeStart = performance.now();
  try {
    const url = `https://${domain}`;
    const resp = await safeFetch(url, {
      timeout: 10000,
      responseType: 'text',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AgentBot/1.0)',
        Accept: 'text/html',
      },
      maxRedirects: 3,
    });

    const $ = cheerio.load(resp.data as string);

    profile.name =
      $('meta[property="og:site_name"]').attr('content') ??
      $('title').text().split(/[|\-–]/)[0].trim() ??
      domain;

    profile.description =
      $('meta[name="description"]').attr('content') ??
      $('meta[property="og:description"]').attr('content') ??
      '';

    // Extract social links
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href') ?? '';
      if (href.includes('twitter.com') || href.includes('x.com')) {
        profile.socialLinks.twitter = href;
      } else if (href.includes('linkedin.com')) {
        profile.socialLinks.linkedin = href;
      } else if (href.includes('github.com')) {
        profile.socialLinks.github = href;
      }
    });

    // Collect lightweight tech hints from meta/scripts before stripping noise
    const techHints: string[] = [];
    const generator = $('meta[name="generator"]').attr('content');
    if (generator) techHints.push(`generator:${generator}`);
    $('script[src]').each((_, el) => {
      const src = $(el).attr('src') ?? '';
      if (src && techHints.length < 15) techHints.push(src.slice(0, 120));
    });

    $('script, style, noscript, svg').remove();
    const bodyText = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 5000);

    const geminiKey = getGeminiApiKey();
    if (geminiKey && bodyText.length > 40) {
      await enrichCompanyWithGemini(req, geminiKey, domain, profile, bodyText, techHints);
    }

    recordProviderCall({
      provider: 'web_scrape',
      endpoint: '/api/v1/company',
      ok: true,
      latencyMs: performance.now() - scrapeStart,
    });
  } catch (err) {
    recordProviderCall({
      provider: 'web_scrape',
      endpoint: '/api/v1/company',
      ok: false,
      latencyMs: performance.now() - scrapeStart,
      error: err instanceof Error ? err.message : String(err),
    });
    logger.warn('Website scrape failed', { domain, err });
    profile.name = domain;
  }

  return profile;
}

interface GeminiCompanyFields {
  name?: string;
  description?: string;
  industry?: string;
  employeeCount?: string;
  founded?: string;
  location?: string;
  techStack?: string[];
}

async function enrichCompanyWithGemini(
  req: Request,
  apiKey: string,
  domain: string,
  profile: CompanyProfile,
  bodyText: string,
  techHints: string[]
): Promise<void> {
  try {
    const model = getGeminiModels().lite;
    const { text: raw, usage } = await generateGeminiJson({
      apiKey,
      model,
      maxOutputTokens: 512,
      thinkingBudget: 0,
      timeoutMs: 10_000,
      prompt: `Extract a structured company profile for "${domain}" using ONLY the provided homepage text and script/meta hints. Do not guess or fabricate facts that are not supported by the input — use "Unknown" for missing scalar fields and [] for missing arrays.

Return a JSON object with:
{
  "name": "string",
  "description": "string (1-2 concise sentences)",
  "industry": "string (e.g. Financial Technology, Developer Tools, or Unknown)",
  "employeeCount": "string (e.g. 50-200, or Unknown if not stated)",
  "founded": "string (4-digit year or Unknown if not stated)",
  "location": "string (City, Country or Unknown if not stated)",
  "techStack": ["string (only technologies clearly evidenced by scripts/meta/page text)"]
}

Existing scraped name: ${profile.name}
Existing meta description: ${profile.description}
Script/meta hints: ${techHints.join(', ')}
Homepage text:
${bodyText}`,
    });

    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/company',
        domain,
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;

    const parsed = JSON.parse(jsonMatch[0]) as GeminiCompanyFields;
    if (parsed.name && parsed.name !== 'Unknown' && !profile.name) profile.name = parsed.name;
    if (parsed.description && parsed.description !== 'Unknown' && !profile.description) {
      profile.description = parsed.description;
    }
    if (parsed.industry && parsed.industry !== 'Unknown') profile.industry = parsed.industry;
    if (parsed.employeeCount && parsed.employeeCount !== 'Unknown') {
      profile.employeeCount = parsed.employeeCount;
    }
    if (parsed.founded && parsed.founded !== 'Unknown') profile.founded = parsed.founded;
    if (parsed.location && parsed.location !== 'Unknown') profile.location = parsed.location;
    if (Array.isArray(parsed.techStack) && parsed.techStack.length > 0) {
      profile.techStack = parsed.techStack
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .slice(0, 15);
    }
  } catch (err) {
    logger.warn('Gemini company enrichment failed, returning scraped fields', { domain, err });
  }
}
