import { Request, Response } from 'express';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { getOrComputeCachedJson } from '../../utils/cache';
import { recordProviderCall } from '../../utils/provider-telemetry';
import { normalizeSentimentResult } from '../../utils/schema-guards';
import { logger } from '../../middleware/logger';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { PRICING, microToUSD } from '../../config/pricing';
import { fetchGoogleNewsRss } from '../../utils/news-rss';
import { getNextRecommendedToolsForRequest } from '../../middleware/next-recommended-tools';

const CACHE_TTL = 300; // 5 minutes

const BULLISH_KEYWORDS = [
  'beat', 'beats', 'surge', 'surges', 'rally', 'rallies', 'soar', 'soars', 'upgrade', 'upgraded',
  'bullish', 'growth', 'record', 'strong', 'outperform', 'breakout', 'gains', 'profit', 'raises',
  'approval', 'partnership', 'buyback', 'expansion', 'momentum', 'optimism',
];

const BEARISH_KEYWORDS = [
  'miss', 'misses', 'plunge', 'plunges', 'drop', 'drops', 'fall', 'falls', 'downgrade', 'downgraded',
  'bearish', 'decline', 'loss', 'weak', 'underperform', 'lawsuit', 'probe', 'investigation', 'cuts',
  'layoffs', 'recall', 'warning', 'risk', 'slump', 'crash', 'tariff', 'headwind', 'debt',
];

export interface SentimentProviderStatus {
  primaryProvider: 'alpha_vantage' | 'finviz';
  alphaVantageConfigured: boolean;
  commercialSafeFallbacks: readonly ['finviz', 'yahoo_rss', 'google_rss', 'lexicon_scorer'];
  commercialSafeFallbacksActive: boolean;
}

/**
 * Reports active primary + commercial-safe fallback providers for `/api/v1/sentiment`.
 * Even when Alpha Vantage is unconfigured or rate-limited, Finviz -> Yahoo Finance RSS ->
 * Google News RSS + Gemini/lexicon scoring remain active at $0 upstream API licensing cost.
 */
export function getSentimentProviderStatus(): SentimentProviderStatus {
  const rawKey = process.env.ALPHA_VANTAGE_API_KEY?.trim();
  const alphaVantageConfigured = Boolean(rawKey && rawKey !== 'your_alpha_vantage_key');
  return {
    primaryProvider: alphaVantageConfigured ? 'alpha_vantage' : 'finviz',
    alphaVantageConfigured,
    commercialSafeFallbacks: ['finviz', 'yahoo_rss', 'google_rss', 'lexicon_scorer'],
    commercialSafeFallbacksActive: true,
  };
}

/**
 * Deterministic commercial-safe headline sentiment scorer used when Gemini is
 * unavailable or unconfigured so fallback headlines still yield a real score.
 */
export function scoreHeadlinesLexicon(headlines: string[]): number {
  if (headlines.length === 0) return 0;
  let hits = 0;
  let balance = 0;
  for (const h of headlines) {
    const words = h.toLowerCase().match(/[a-z]+/g) ?? [];
    for (const w of words) {
      if (BULLISH_KEYWORDS.includes(w)) {
        balance += 1;
        hits += 1;
      } else if (BEARISH_KEYWORDS.includes(w)) {
        balance -= 1;
        hits += 1;
      }
    }
  }
  if (hits === 0) return 0;
  const raw = balance / Math.max(hits, 2);
  return parseFloat(Math.max(-1, Math.min(1, raw)).toFixed(4));
}

export interface SentimentResult {
  ticker: string;
  score: number;
  label: 'bearish' | 'neutral' | 'bullish';
  volume: number;
  sources: number;
  cachedAt: string;
}

export async function getSentimentData(req: Request, rawTicker: string): Promise<SentimentResult> {
  const ticker = rawTicker.toUpperCase().trim();
  const cacheKey = `sentiment:${ticker}`;

  const raw = await getOrComputeCachedJson<SentimentResult>(cacheKey, CACHE_TTL, async () =>
    normalizeSentimentResult(await fetchSentiment(req, ticker), ticker)
  );
  return normalizeSentimentResult(raw, ticker);
}

export async function sentimentHandler(req: Request, res: Response): Promise<void> {
  const ticker = ((req.params['ticker'] as string) ?? '').toUpperCase().trim();

  if (!ticker || !/^[A-Z0-9.-]{1,10}$/.test(ticker)) {
    res.status(400).json({ error: 'Invalid ticker symbol' });
    return;
  }

  try {
    const result = await getSentimentData(req, ticker);
    const briefEndpoint = `GET /api/v1/ticker-brief/${encodeURIComponent(ticker)}`;
    res.json({
      ...result,
      suggestedNext: {
        endpoint: briefEndpoint,
        mcpTool: 'get_ticker_brief',
        priceUSDC: `$${microToUSD(PRICING.TICKER_BRIEF)}`,
        description: `${ticker} is currently ${result.label} (score ${result.score}): escalate to ${briefEndpoint} ($${microToUSD(PRICING.TICKER_BRIEF)}) for summarized news headlines, bullish catalysts, risks, and an executive briefing in one call.`,
      },
      nextRecommendedTools: getNextRecommendedToolsForRequest(
        'GET',
        `/api/v1/sentiment/${encodeURIComponent(ticker)}`
      ),
    });
  } catch (err) {
    logger.error('Sentiment fetch failed', { ticker, err });
    res.status(502).json({ error: 'Failed to fetch sentiment data', ticker });
  }
}

async function fetchSentiment(req: Request, ticker: string): Promise<SentimentResult> {
  const apiKey = process.env.ALPHA_VANTAGE_API_KEY;

  // Alpha Vantage News Sentiment API
  if (apiKey && apiKey !== 'your_alpha_vantage_key') {
    const t0 = performance.now();
    try {
      const resp = await axios.get('https://www.alphavantage.co/query', {
        params: {
          function: 'NEWS_SENTIMENT',
          tickers: ticker,
          apikey: apiKey,
          limit: 50,
        },
        timeout: 8000,
      });

      const data = resp.data as AlphaVantageNewsResponse;

      if (data.feed && data.feed.length > 0) {
        recordProviderCall({
          provider: 'alpha_vantage',
          endpoint: '/api/v1/sentiment',
          ok: true,
          latencyMs: performance.now() - t0,
        });
        return parseAlphaVantageSentiment(ticker, data);
      }
      recordProviderCall({
        provider: 'alpha_vantage',
        endpoint: '/api/v1/sentiment',
        ok: false,
        latencyMs: performance.now() - t0,
        error: 'empty_feed_or_rate_limited',
      });
    } catch (err) {
      recordProviderCall({
        provider: 'alpha_vantage',
        endpoint: '/api/v1/sentiment',
        ok: false,
        latencyMs: performance.now() - t0,
        error: err instanceof Error ? err.message : String(err),
      });
      logger.warn('Alpha Vantage API failed, using fallback', { ticker, err });
    }
  }

  // Fallback: scrape Finviz / Yahoo Finance headlines + Gemini Flash-Lite scoring
  return scrapeAndScoreSentiment(req, ticker);
}

interface AlphaVantageNewsItem {
  ticker_sentiment?: Array<{
    ticker: string;
    ticker_sentiment_score: string;
    relevance_score: string;
  }>;
}

interface AlphaVantageNewsResponse {
  feed?: AlphaVantageNewsItem[];
  overall_sentiment_score?: number;
}

function parseAlphaVantageSentiment(
  ticker: string,
  data: AlphaVantageNewsResponse
): SentimentResult {
  const items = data.feed ?? [];
  let totalScore = 0;
  let count = 0;

  for (const item of items) {
    const tickerSentiment = item.ticker_sentiment?.find(
      (t) => t.ticker === ticker
    );
    if (tickerSentiment) {
      const score = parseFloat(tickerSentiment.ticker_sentiment_score);
      const relevance = parseFloat(tickerSentiment.relevance_score);
      if (!isNaN(score) && relevance > 0.1) {
        totalScore += score * relevance;
        count += relevance;
      }
    }
  }

  const avgScore = count > 0 ? totalScore / count : 0;
  const clampedScore = Math.max(-1, Math.min(1, avgScore));

  return {
    ticker,
    score: parseFloat(clampedScore.toFixed(4)),
    label: scoreToLabel(clampedScore),
    volume: items.length,
    sources: count,
    cachedAt: new Date().toISOString(),
  };
}

async function scrapeAndScoreSentiment(req: Request, ticker: string): Promise<SentimentResult> {
  let finvizHtml = '';
  const headlines: string[] = [];

  const finvizStart = performance.now();
  try {
    const resp = await axios.get(`https://finviz.com/quote.ashx?t=${encodeURIComponent(ticker)}`, {
      timeout: 8000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AgentBot/1.0)',
      },
    });
    finvizHtml = resp.data as string;

    const $ = cheerio.load(finvizHtml);
    $('#news-table a.tab-link-news, table.fullview-news-outer a').each((_, el) => {
      const text = $(el).text().trim();
      if (text.length > 10 && headlines.length < 15) {
        headlines.push(text);
      }
    });
    recordProviderCall({
      provider: 'finviz',
      endpoint: '/api/v1/sentiment',
      ok: headlines.length > 0,
      latencyMs: performance.now() - finvizStart,
      error: headlines.length > 0 ? undefined : 'no_headlines',
    });
  } catch (err) {
    recordProviderCall({
      provider: 'finviz',
      endpoint: '/api/v1/sentiment',
      ok: false,
      latencyMs: performance.now() - finvizStart,
      error: err instanceof Error ? err.message : String(err),
    });
    logger.warn('Finviz scrape failed', { ticker, err });
  }

  // Secondary free headline source: Yahoo Finance RSS
  if (headlines.length === 0) {
    const yahooStart = performance.now();
    try {
      const rssResp = await axios.get(
        `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(ticker)}&region=US&lang=en-US`,
        {
          timeout: 6000,
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AgentBot/1.0)' },
        }
      );
      const $rss = cheerio.load(rssResp.data as string, { xmlMode: true });
      $rss('item > title').each((_, el) => {
        const text = $rss(el).text().trim();
        if (text.length > 10 && headlines.length < 15) {
          headlines.push(text);
        }
      });
      recordProviderCall({
        provider: 'yahoo_rss',
        endpoint: '/api/v1/sentiment',
        ok: headlines.length > 0,
        latencyMs: performance.now() - yahooStart,
        error: headlines.length > 0 ? undefined : 'no_headlines',
      });
    } catch (err) {
      recordProviderCall({
        provider: 'yahoo_rss',
        endpoint: '/api/v1/sentiment',
        ok: false,
        latencyMs: performance.now() - yahooStart,
        error: err instanceof Error ? err.message : String(err),
      });
      logger.warn('Yahoo Finance RSS fetch failed', { ticker, err });
    }
  }

  // Tertiary commercial-safe headline source: Google News RSS (covers crypto like BTC/ETH and non-US tickers)
  if (headlines.length === 0) {
    const googleStart = performance.now();
    try {
      const articles = await fetchGoogleNewsRss(`${ticker} market stock OR crypto`, 10);
      for (const art of articles) {
        if (art.title.length > 10 && headlines.length < 15) {
          headlines.push(art.title);
        }
      }
      recordProviderCall({
        provider: 'google_rss',
        endpoint: '/api/v1/sentiment',
        ok: headlines.length > 0,
        latencyMs: performance.now() - googleStart,
        error: headlines.length > 0 ? undefined : 'no_headlines',
      });
    } catch (err) {
      recordProviderCall({
        provider: 'google_rss',
        endpoint: '/api/v1/sentiment',
        ok: false,
        latencyMs: performance.now() - googleStart,
        error: err instanceof Error ? err.message : String(err),
      });
      logger.warn('Google News RSS sentiment fallback failed', { ticker, err });
    }
  }

  // Score scraped headlines with Gemini Flash-Lite when available
  const geminiKey = getGeminiApiKey();
  if (geminiKey && headlines.length > 0) {
    try {
      const model = getGeminiModels().lite;
      const { text: raw, usage } = await generateGeminiJson({
        apiKey: geminiKey,
        model,
        maxOutputTokens: 256,
        thinkingBudget: 0,
        timeoutMs: 10_000,
        prompt: `Score the overall market sentiment for ticker "${ticker}" based strictly on these recent news headlines. Return ONLY a JSON object: {"score": number} where score is between -1.0 (very bearish) and 1.0 (very bullish), with 0.0 for neutral.

Headlines:
${headlines.map((h, i) => `${i + 1}. ${h}`).join('\n')}`,
      });

      recordEstimatedCost(req, {
        provider: 'gemini',
        source: model,
        usd: estimateGeminiCostUSD(model, usage),
        detail: {
          endpoint: '/api/v1/sentiment',
          ticker,
          headlines: headlines.length,
          input_tokens: usage?.promptTokenCount,
          output_tokens: usage?.candidatesTokenCount,
          thoughts_tokens: usage?.thoughtsTokenCount,
        },
      });

      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as { score?: unknown };
        const numeric = Number(parsed.score);
        if (Number.isFinite(numeric)) {
          const clamped = Math.max(-1, Math.min(1, numeric));
          return {
            ticker,
            score: parseFloat(clamped.toFixed(4)),
            label: scoreToLabel(clamped),
            volume: headlines.length,
            sources: headlines.length,
            cachedAt: new Date().toISOString(),
          };
        }
      }
    } catch (err) {
      logger.warn('Gemini sentiment scoring failed, falling back to analyst rating', { ticker, err });
    }
  }

  // Fallback: extract analyst ratings from Finviz HTML
  if (finvizHtml) {
    const ratingMatch = finvizHtml.match(/Recom[a-z]*.*?(\d+\.\d+)/i);
    if (ratingMatch) {
      // Finviz recommendation: 1=Strong Buy, 5=Strong Sell → convert to -1 to 1
      const rating = parseFloat(ratingMatch[1]);
      const score = ((3 - rating) / 2); // maps [1,5] → [1,-1]
      return {
        ticker,
        score: parseFloat(score.toFixed(4)),
        label: scoreToLabel(score),
        volume: headlines.length,
        sources: 1,
        cachedAt: new Date().toISOString(),
      };
    }
  }

  // Deterministic lexicon fallback when headlines were retrieved via commercial-safe
  // RSS/scrape providers but Gemini is unconfigured or unavailable.
  if (headlines.length > 0) {
    const lexScore = scoreHeadlinesLexicon(headlines);
    return {
      ticker,
      score: lexScore,
      label: scoreToLabel(lexScore),
      volume: headlines.length,
      sources: headlines.length,
      cachedAt: new Date().toISOString(),
    };
  }

  // Last resort: neutral score
  return {
    ticker,
    score: 0,
    label: 'neutral',
    volume: 0,
    sources: 0,
    cachedAt: new Date().toISOString(),
  };
}

function scoreToLabel(score: number): 'bearish' | 'neutral' | 'bullish' {
  if (score > 0.15) return 'bullish';
  if (score < -0.15) return 'bearish';
  return 'neutral';
}
