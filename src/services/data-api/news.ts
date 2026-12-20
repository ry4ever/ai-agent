import { Request, Response } from 'express';
import axios from 'axios';
import { getCachedJson, setCachedJson } from '../../utils/cache';
import { logger } from '../../middleware/logger';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { fetchGoogleNewsRss } from '../../utils/news-rss';
import { recordProviderCall } from '../../utils/provider-telemetry';
import { normalizeNewsResult } from '../../utils/schema-guards';

const CACHE_TTL = 3600; // 1 hour

export interface NewsSummary {
  title: string;
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
  relevance: number;
}

export interface NewsResult {
  query: string;
  summaries: NewsSummary[];
  totalResults: number;
  generatedAt: string;
}

export async function getNewsSummaryData(req: Request, rawQuery: string): Promise<NewsResult> {
  const query = rawQuery.trim();
  const cacheKey = `news:${query.toLowerCase().replace(/\s+/g, '_').slice(0, 80)}`;

  const cached = await getCachedJson<NewsResult>(cacheKey);
  if (cached) {
    return normalizeNewsResult(cached, query);
  }

  const result = normalizeNewsResult(await fetchAndSummarizeNews(req, query), query);
  await setCachedJson(cacheKey, CACHE_TTL, result);

  return result;
}

export async function newsHandler(req: Request, res: Response): Promise<void> {
  const query = ((req.query.q as string) ?? '').trim();

  if (!query || query.length < 2 || query.length > 200) {
    res.status(400).json({ error: 'Query parameter "q" is required (2-200 chars)' });
    return;
  }

  try {
    const result = await getNewsSummaryData(req, query);
    res.json(result);
  } catch (err) {
    logger.error('News fetch failed', { query, err });
    res.status(502).json({ error: 'Failed to fetch news', query });
  }
}

interface NewsAPIArticle {
  title?: string;
  description?: string;
  source?: { name?: string };
  url?: string;
  publishedAt?: string;
}

interface NewsAPIResponse {
  totalResults?: number;
  articles?: NewsAPIArticle[];
}

async function fetchAndSummarizeNews(req: Request, query: string): Promise<NewsResult> {
  const newsApiKey = process.env.NEWS_API_KEY;
  let articles: NewsAPIArticle[] = [];

  if (newsApiKey && newsApiKey !== 'your_news_api_key') {
    const t0 = performance.now();
    try {
      const resp = await axios.get('https://newsapi.org/v2/everything', {
        params: {
          q: query,
          apiKey: newsApiKey,
          pageSize: 10,
          sortBy: 'relevancy',
          language: 'en',
        },
        timeout: 8000,
      });
      const data = resp.data as NewsAPIResponse;
      articles = data.articles ?? [];
      recordProviderCall({
        provider: 'newsapi',
        endpoint: '/api/v1/news/summary',
        ok: articles.length > 0,
        latencyMs: performance.now() - t0,
        error: articles.length > 0 ? undefined : 'empty_articles',
      });
    } catch (err) {
      recordProviderCall({
        provider: 'newsapi',
        endpoint: '/api/v1/news/summary',
        ok: false,
        latencyMs: performance.now() - t0,
        error: err instanceof Error ? err.message : String(err),
      });
      logger.warn('NewsAPI failed', { query, err });
    }
  }

  // Free commercial-safe fallback: Google News RSS when NewsAPI is unset or empty
  if (articles.length === 0) {
    const rssStart = performance.now();
    const rssArticles = await fetchGoogleNewsRss(query, 10);
    recordProviderCall({
      provider: 'google_rss',
      endpoint: '/api/v1/news/summary',
      ok: rssArticles.length > 0,
      latencyMs: performance.now() - rssStart,
      error: rssArticles.length > 0 ? undefined : 'empty_rss',
    });
    articles = rssArticles.map((a) => ({
      title: a.title,
      description: a.description,
      source: { name: a.source },
      url: a.url,
      publishedAt: a.publishedAt,
    }));
  }

  // Build summaries, using Gemini if available for better quality
  const summaries = await buildSummaries(req, query, articles);

  return {
    query,
    summaries,
    totalResults: articles.length,
    generatedAt: new Date().toISOString(),
  };
}

async function buildSummaries(req: Request, query: string, articles: NewsAPIArticle[]): Promise<NewsSummary[]> {
  if (articles.length === 0) {
    return [];
  }

  const geminiKey = getGeminiApiKey();

  // Use Gemini Flash-Lite to generate better summaries if available
  if (geminiKey && articles.length > 0) {
    try {
      const model = getGeminiModels().lite;
      const articleText = articles
        .slice(0, 5)
        .map((a, i) => `${i + 1}. ${a.title ?? ''}: ${a.description ?? ''}`)
        .join('\n');

      const { text, usage } = await generateGeminiJson({
        apiKey: geminiKey,
        model,
        maxOutputTokens: 1024,
        thinkingBudget: 0,
        timeoutMs: 15_000,
        prompt: `Summarize these news articles about "${query}" in 1-2 sentences each. Return a JSON array with objects containing "index" (1-based) and "summary" fields only.\n\nArticles:\n${articleText}`,
      });

      recordEstimatedCost(req, {
        provider: 'gemini',
        source: model,
        usd: estimateGeminiCostUSD(model, usage),
        detail: {
          endpoint: '/api/v1/news/summary',
          input_tokens: usage?.promptTokenCount,
          output_tokens: usage?.candidatesTokenCount,
          thoughts_tokens: usage?.thoughtsTokenCount,
        },
      });

      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const aiSummaries = JSON.parse(jsonMatch[0]) as Array<{ index: number; summary: string }>;
        return articles.slice(0, 5).map((article, i) => {
          const aiSummary = aiSummaries.find((s) => s.index === i + 1);
          return {
            title: article.title ?? '',
            summary: aiSummary?.summary ?? article.description ?? '',
            source: article.source?.name ?? '',
            url: article.url ?? '',
            publishedAt: article.publishedAt ?? '',
            relevance: 1 - i * 0.1,
          };
        });
      }
    } catch (err) {
      logger.warn('Gemini summarization failed, using raw descriptions', { err });
    }
  }

  // Fallback: use raw descriptions
  return articles.slice(0, 5).map((article, i) => ({
    title: article.title ?? '',
    summary: article.description ?? '',
    source: article.source?.name ?? '',
    url: article.url ?? '',
    publishedAt: article.publishedAt ?? '',
    relevance: 1 - i * 0.1,
  }));
}
