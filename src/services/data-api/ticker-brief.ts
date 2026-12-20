import { Request, Response } from 'express';
import { getSentimentData, type SentimentResult } from './sentiment';
import { getNewsSummaryData, type NewsSummary } from './news';
import { logger } from '../../middleware/logger';
import { getCachedJson, setCachedJson } from '../../utils/cache';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { getNextRecommendedTools } from '../../mcp/tools';
import { normalizeTickerBriefResult } from '../../utils/schema-guards';

const CACHE_TTL = 300; // 5 minutes

export interface TickerBriefResult {
  ticker: string;
  signal: 'bearish' | 'neutral' | 'bullish';
  sentiment: {
    score: number;
    label: 'bearish' | 'neutral' | 'bullish';
    volume: number;
    sources: number;
  };
  executiveSummary: string;
  catalysts: string[];
  risks: string[];
  headlines: NewsSummary[];
  generatedAt: string;
}

export async function tickerBriefHandler(req: Request, res: Response): Promise<void> {
  const ticker = ((req.params['ticker'] as string) ?? '').toUpperCase().trim();

  if (!ticker || !/^[A-Z0-9.-]{1,10}$/.test(ticker)) {
    res.status(400).json({ error: 'Invalid ticker symbol' });
    return;
  }

  const cacheKey = `ticker_brief:${ticker}`;
  const cached = await getCachedJson<TickerBriefResult>(cacheKey);
  if (cached) {
    res.json({
      ...normalizeTickerBriefResult(cached, ticker),
      nextRecommendedTools: getNextRecommendedTools('get_ticker_brief'),
    });
    return;
  }

  try {
    const [sentiment, news] = await Promise.all([
      getSentimentData(req, ticker),
      getNewsSummaryData(req, `${ticker} stock`),
    ]);

    const brief = normalizeTickerBriefResult(
      await buildTickerBrief(req, ticker, sentiment, news.summaries),
      ticker
    );
    await setCachedJson(cacheKey, CACHE_TTL, brief);
    res.json({
      ...brief,
      nextRecommendedTools: getNextRecommendedTools('get_ticker_brief'),
    });
  } catch (err) {
    logger.error('Ticker brief generation failed', { ticker, err });
    res.status(502).json({ error: 'Failed to generate ticker brief', ticker });
  }
}

interface GeminiBriefPayload {
  executiveSummary?: string;
  catalysts?: string[];
  risks?: string[];
}

async function buildTickerBrief(
  req: Request,
  ticker: string,
  sentiment: SentimentResult,
  headlines: NewsSummary[]
): Promise<TickerBriefResult> {
  const base: TickerBriefResult = {
    ticker,
    signal: sentiment.label,
    sentiment: {
      score: sentiment.score,
      label: sentiment.label,
      volume: sentiment.volume,
      sources: sentiment.sources,
    },
    executiveSummary:
      headlines.length > 0
        ? `${ticker} currently shows ${sentiment.label} sentiment (score ${sentiment.score}) across ${headlines.length} recent news items. Top headline: ${headlines[0].title}.`
        : `${ticker} currently shows ${sentiment.label} sentiment (score ${sentiment.score}).`,
    catalysts: headlines.slice(0, 3).map((h) => h.title),
    risks: [],
    headlines: headlines.slice(0, 5),
    generatedAt: new Date().toISOString(),
  };

  const geminiKey = getGeminiApiKey();
  if (!geminiKey || headlines.length === 0) {
    return base;
  }

  try {
    const model = getGeminiModels().lite;
    const headlineContext = headlines
      .slice(0, 5)
      .map((h, i) => `${i + 1}. ${h.title} (${h.source || 'news'}): ${h.summary}`)
      .join('\n');

    const { text: raw, usage } = await generateGeminiJson({
      apiKey: geminiKey,
      model,
      maxOutputTokens: 512,
      thinkingBudget: 0,
      timeoutMs: 12_000,
      prompt: `Create a concise market brief for ticker "${ticker}" grounded strictly in the provided sentiment metrics and recent news headlines. Do not invent prices or numbers not present in the input.

Sentiment score: ${sentiment.score} (${sentiment.label}), volume: ${sentiment.volume}, sources: ${sentiment.sources}
Recent headlines:
${headlineContext}

Return a JSON object:
{
  "executiveSummary": "2-3 sentence market briefing",
  "catalysts": ["up to 4 positive or notable drivers from the headlines"],
  "risks": ["up to 4 risks, headwinds, or concerns mentioned in the headlines"]
}`,
    });

    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/ticker-brief',
        ticker,
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as GeminiBriefPayload;
      if (parsed.executiveSummary) base.executiveSummary = parsed.executiveSummary;
      if (Array.isArray(parsed.catalysts)) {
        base.catalysts = parsed.catalysts
          .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          .slice(0, 5);
      }
      if (Array.isArray(parsed.risks)) {
        base.risks = parsed.risks
          .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          .slice(0, 5);
      }
    }
  } catch (err) {
    logger.warn('Gemini ticker brief synthesis failed, returning deterministic brief', { ticker, err });
  }

  return base;
}
