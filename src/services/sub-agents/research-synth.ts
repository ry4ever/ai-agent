import { Request, Response } from 'express';
import axios from 'axios';
import { z } from 'zod';
import { logger } from '../../middleware/logger';
import { serializeError } from '../../utils/serialize-error';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD, type GeminiUsage } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { getCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';
import { fetchGoogleNewsRss } from '../../utils/news-rss';

const CACHE_TTL = 3600; // 1 hour

export const ResearchRequestSchema = z.object({
  question: z.string().min(10).max(500),
  depth: z.enum(['quick', 'standard', 'deep']).default('standard'),
});

interface Citation {
  title: string;
  url: string;
  relevance: number;
}

interface ResearchSection {
  title: string;
  content: string;
}

interface ResearchResult {
  question: string;
  summary: string;
  keyFindings: string[];
  sections: ResearchSection[];
  citations: Citation[];
  confidence: number;
  generatedAt: string;
}

const SYSTEM_PROMPT = `You are an expert research analyst. When given a research question:
1. Write a concise executive summary (3-5 sentences)
2. List 5-8 key findings as bullet points
3. Organize detailed analysis into logical sections
4. Cite all sources with relevance scores
5. Estimate confidence (0-1) based on source quality and consensus

Return valid JSON. Be factual, cite evidence, acknowledge uncertainty.`;

export async function researchSynthHandler(req: Request, res: Response): Promise<void> {
  const parseResult = ResearchRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const geminiKey = getGeminiApiKey();
  if (!geminiKey) {
    res.status(503).json({ error: 'AI service not configured' });
    return;
  }

  const { question, depth } = parseResult.data;

  const cacheKey = hashCacheKey('research', {
    question: question.toLowerCase().trim(),
    depth,
  });
  const cached = await getCachedJson<ResearchResult>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const { result, usage, model } = await synthesizeResearch({ question, depth, apiKey: geminiKey });
    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/research',
        depth,
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });
    await setCachedJson(cacheKey, CACHE_TTL, result);
    res.json(result);
  } catch (err) {
    logger.error('Research synthesis failed', { question, ...serializeError(err) });
    res.status(502).json({ error: 'Research synthesis failed' });
  }
}

async function synthesizeResearch(params: {
  question: string;
  depth: 'quick' | 'standard' | 'deep';
  apiKey: string;
}): Promise<{ result: ResearchResult; usage: GeminiUsage | undefined; model: string }> {
  const { question, depth, apiKey } = params;

  // Gather sources from news API if available
  const sources = await gatherSources(question, depth);

  const sourcesContext = sources.length > 0
    ? `\n\nRelevant sources found:\n${sources.map((s, i) => `${i + 1}. ${s.title} (${s.url}): ${s.snippet}`).join('\n')}`
    : '';

  const models = getGeminiModels();
  const maxOutputTokens = depth === 'deep' ? 6000 : depth === 'standard' ? 4000 : 2000;
  const thinkingBudget = depth === 'deep' ? 4096 : depth === 'standard' ? 2048 : 0;
  const model = depth === 'quick' ? models.lite : depth === 'deep' ? models.deep : models.standard;

  const { text: raw, usage } = await generateGeminiJson({
    apiKey,
    model,
    maxOutputTokens,
    thinkingBudget,
    timeoutMs: 45_000,
    systemInstruction: SYSTEM_PROMPT,
    prompt: `Research question: "${question}"${sourcesContext}

Return a JSON object:
{
  "summary": "string (executive summary)",
  "keyFindings": ["string"],
  "sections": [{"title": "string", "content": "string"}],
  "citations": [{"title": "string", "url": "string", "relevance": number (0-1)}],
  "confidence": number (0-1)
}`,
  });

  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('No JSON in Gemini response');

  const parsed = JSON.parse(jsonMatch[0]) as Omit<ResearchResult, 'question' | 'generatedAt'>;

  // Merge gathered sources with any Gemini-generated citations
  const allCitations = [
    ...sources.slice(0, 3).map((s) => ({ title: s.title, url: s.url, relevance: 0.8 })),
    ...(parsed.citations ?? []),
  ].slice(0, 10);

  const rawConfidence = Number(parsed.confidence);
  const confidence = Number.isFinite(rawConfidence) ? Math.max(0, Math.min(1, rawConfidence)) : 0.5;

  return {
    result: {
      question,
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      keyFindings: Array.isArray(parsed.keyFindings)
        ? parsed.keyFindings.filter((f): f is string => typeof f === 'string')
        : [],
      sections: Array.isArray(parsed.sections)
        ? parsed.sections
            .filter((s): s is { title: string; content: string } => Boolean(s && typeof s === 'object'))
            .map((s) => ({
              title: typeof s.title === 'string' ? s.title : '',
              content: typeof s.content === 'string' ? s.content : '',
            }))
        : [],
      citations: allCitations,
      confidence,
      generatedAt: new Date().toISOString(),
    },
    usage,
    model,
  };
}

interface RawSource {
  title: string;
  url: string;
  snippet: string;
}

async function gatherSources(question: string, depth: string): Promise<RawSource[]> {
  const pageSize = depth === 'deep' ? 10 : 5;
  const newsApiKey = process.env.NEWS_API_KEY;

  if (newsApiKey && newsApiKey !== 'your_news_api_key') {
    try {
      const resp = await axios.get('https://newsapi.org/v2/everything', {
        params: {
          q: question.slice(0, 100),
          apiKey: newsApiKey,
          pageSize,
          sortBy: 'relevancy',
          language: 'en',
        },
        timeout: 8000,
      });

      interface NewsArticle {
        title?: string;
        url?: string;
        description?: string;
      }
      interface NewsResponse {
        articles?: NewsArticle[];
      }

      const data = resp.data as NewsResponse;
      const mapped = (data.articles ?? []).map((a) => ({
        title: a.title ?? '',
        url: a.url ?? '',
        snippet: a.description ?? '',
      }));
      if (mapped.length > 0) return mapped;
    } catch (err) {
      logger.warn('Source gathering via NewsAPI failed', { question, err });
    }
  }

  // Free commercial-safe fallback: Google News RSS
  const rssArticles = await fetchGoogleNewsRss(question.slice(0, 100), pageSize);
  return rssArticles.map((a) => ({
    title: a.title,
    url: a.url,
    snippet: a.description,
  }));
}
