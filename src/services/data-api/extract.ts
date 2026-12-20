import { Request, Response } from 'express';
import * as cheerio from 'cheerio';
import { z } from 'zod';
import { logger } from '../../middleware/logger';
import { safeFetch, SsrfError } from '../../utils/ssrf-guard';
import { serializeError } from '../../utils/serialize-error';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { getCachedJson, getOrComputeCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';
import { normalizeExtractResult } from '../../utils/schema-guards';

const CACHE_TTL = 3600; // 1 hour

/**
 * Canonicalizes a URL for cache key matching so equivalent repeat queries
 * (e.g. `https://example.com` vs `https://example.com/` or uppercase host)
 * share the same L1/L2 cache entry.
 */
export function normalizeExtractUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export const ExtractRequestSchema = z.object({
  url: z.string().url().optional(),
  html: z.string().max(500_000).optional(),
}).refine((data) => data.url ?? data.html, {
  message: 'Either "url" or "html" must be provided',
});

export interface ExtractedEntity {
  name: string;
  type: string;
  value: string;
}

export interface ExtractResult {
  url: string;
  title: string;
  entities: ExtractedEntity[];
  facts: string[];
  tables: Record<string, string>[][];
  wordCount: number;
  extractedAt: string;
}

/**
 * Reusable helper for composite endpoints (e.g. /api/v1/competitor) to fetch
 * and extract structured data from a public URL using the same SSRF guard,
 * cheerio + Gemini pipeline, and Redis cache as POST /api/v1/extract.
 */
export async function extractUrlData(req: Request, url: string): Promise<ExtractResult> {
  const normalizedUrl = normalizeExtractUrl(url);
  const cacheKey = hashCacheKey('extract', { url: normalizedUrl, html: null });
  const raw = await getOrComputeCachedJson(cacheKey, CACHE_TTL, async () => {
    const resp = await safeFetch(url, {
      timeout: 15000,
      maxRedirects: 5,
      responseType: 'text',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AgentBot/1.0)',
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
      validateStatus: () => true,
    });

    if (resp.status >= 400) {
      throw new Error(`Target URL returned HTTP ${resp.status}`);
    }

    return normalizeExtractResult(await extractStructuredData(req, url, resp.data as string), url);
  });
  return normalizeExtractResult(raw, url);
}

export async function extractHandler(req: Request, res: Response): Promise<void> {
  const parseResult = ExtractRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const { url, html: rawHtml } = parseResult.data;

  const normalizedUrl = url ? normalizeExtractUrl(url) : null;
  const cacheKey = hashCacheKey('extract', { url: normalizedUrl, html: rawHtml ?? null });
  const cached = await getCachedJson<ExtractResult>(cacheKey);
  if (cached) {
    res.json(normalizeExtractResult(cached, url ?? 'inline'));
    return;
  }

  try {
    let html = rawHtml ?? '';
    let resolvedUrl = url ?? 'inline';

    if (url && !rawHtml) {
      let resp;
      try {
        resp = await safeFetch(url, {
          timeout: 15000,
          maxRedirects: 5,
          responseType: 'text',
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; AgentBot/1.0)',
            Accept: 'text/html,application/xhtml+xml,*/*',
          },
          validateStatus: () => true,
        });
      } catch (fetchErr: unknown) {
        if (fetchErr instanceof SsrfError) {
          logger.warn('SSRF blocked', { url, reason: fetchErr.message });
          res.status(403).json({ error: 'URL not allowed', url });
          return;
        }
        const code = (fetchErr as NodeJS.ErrnoException).code ?? 'UNKNOWN';
        logger.error('Failed to fetch URL', { url, code, fetchErr });
        res.status(502).json({
          error: 'Failed to fetch URL',
          reason: code,
          url,
        });
        return;
      }

      if (resp.status >= 400) {
        logger.warn('Target URL returned error status', { url, status: resp.status });
        res.status(502).json({
          error: 'Target URL returned an error',
          targetStatus: resp.status,
          url,
        });
        return;
      }

      html = resp.data as string;
      resolvedUrl = url;
    }

    const result = normalizeExtractResult(
      await extractStructuredData(req, resolvedUrl, html),
      resolvedUrl
    );
    await setCachedJson(cacheKey, CACHE_TTL, result);
    res.json(result);
  } catch (err) {
    logger.error('Extraction failed', { url, ...serializeError(err) });
    res.status(500).json({ error: 'Internal extraction error', url });
  }
}

async function extractStructuredData(req: Request, url: string, html: string): Promise<ExtractResult> {
  const $ = cheerio.load(html);

  // Remove noise
  $('script, style, nav, footer, header, aside, .cookie-banner, #cookie-notice').remove();

  const title =
    $('meta[property="og:title"]').attr('content') ??
    $('h1').first().text().trim() ??
    $('title').text().trim();

  // Extract tables
  const tables: Record<string, string>[][] = [];
  $('table').each((_, tableEl) => {
    const headers: string[] = [];
    $(tableEl)
      .find('th')
      .each((_, th) => {
        headers.push($(th).text().trim());
      });

    const rows: Record<string, string>[] = [];
    $(tableEl)
      .find('tr')
      .each((_, tr) => {
        const cells = $(tr).find('td');
        if (cells.length > 0) {
          const row: Record<string, string> = {};
          cells.each((i, td) => {
            const key = headers[i] ?? `col${i}`;
            row[key] = $(td).text().trim();
          });
          rows.push(row);
        }
      });

    if (rows.length > 0) tables.push(rows);
  });

  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const wordCount = bodyText.split(/\s+/).length;

  // Use Gemini Flash-Lite to extract entities and facts if available
  const geminiKey = getGeminiApiKey();
  if (geminiKey) {
    try {
      return await extractWithGemini(req, geminiKey, url, title, bodyText.slice(0, 8000), tables, wordCount);
    } catch (err) {
      logger.warn('Gemini extraction failed, using basic extraction', { err });
    }
  }

  // Basic regex extraction fallback
  return basicExtract(url, title, bodyText, tables, wordCount);
}

async function extractWithGemini(
  req: Request,
  apiKey: string,
  url: string,
  title: string,
  text: string,
  tables: Record<string, string>[][],
  wordCount: number
): Promise<ExtractResult> {
  const model = getGeminiModels().lite;
  const { text: raw, usage } = await generateGeminiJson({
    apiKey,
    model,
    maxOutputTokens: 2048,
    thinkingBudget: 0,
    timeoutMs: 25_000,
    prompt: `Extract structured data from this web page content. Return a JSON object with:
- "entities": array of {name, type, value} (people, companies, numbers, dates, locations)
- "facts": array of key factual statements (max 10)

Page title: ${title}
URL: ${url}
Content: ${text}

Return only valid JSON.`,
  });

  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  const parsed = jsonMatch ? (JSON.parse(jsonMatch[0]) as { entities?: ExtractedEntity[]; facts?: string[] }) : {};

  recordEstimatedCost(req, {
    provider: 'gemini',
    source: model,
    usd: estimateGeminiCostUSD(model, usage),
    detail: {
      endpoint: '/api/v1/extract',
      input_tokens: usage?.promptTokenCount,
      output_tokens: usage?.candidatesTokenCount,
      thoughts_tokens: usage?.thoughtsTokenCount,
    },
  });

  return {
    url,
    title,
    entities: parsed.entities ?? [],
    facts: parsed.facts ?? [],
    tables,
    wordCount,
    extractedAt: new Date().toISOString(),
  };
}

function basicExtract(
  url: string,
  title: string,
  text: string,
  tables: Record<string, string>[][],
  wordCount: number
): ExtractResult {
  // Extract numbers that look like data points
  const numberMatches = text.match(/\$[\d,]+\.?\d*[KMB]?|\d+\.?\d*[KMB]?\s*(?:million|billion|percent|%)/gi) ?? [];
  const entities: ExtractedEntity[] = numberMatches.slice(0, 10).map((val) => ({
    name: 'numeric_value',
    type: 'number',
    value: val,
  }));

  // Extract sentences as facts
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 30).slice(0, 5);
  const facts = sentences.map((s) => s.trim());

  return {
    url,
    title,
    entities,
    facts,
    tables,
    wordCount,
    extractedAt: new Date().toISOString(),
  };
}
