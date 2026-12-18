import { Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../../middleware/logger';
import { safeFetch, SsrfError } from '../../utils/ssrf-guard';
import { serializeError } from '../../utils/serialize-error';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD, type GeminiUsage } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { getCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';

const AI_TIMEOUT_MS = 25_000;
const CACHE_TTL = 86400; // 24 hours

export const ContractRequestSchema = z.object({
  url: z.string().url().optional(),
  text: z.string().max(200_000).optional(),
  filename: z.string().optional(),
}).refine((d) => d.url ?? d.text, {
  message: 'Either "url" (PDF/text URL) or "text" (raw contract text) must be provided',
});

interface ContractRisk {
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  clause: string;
}

interface KeyTerm {
  term: string;
  value: string;
  page?: number;
}

interface ContractAnalysis {
  summary: string;
  keyTerms: KeyTerm[];
  risks: ContractRisk[];
  redFlags: string[];
  overallRiskScore: number;
  analyzedAt: string;
}

const SYSTEM_PROMPT = `You are an expert contract attorney and risk analyst. When given a contract, you:
1. Write a concise plain-English summary (3-5 sentences)
2. Extract key terms: parties, dates, payment amounts, termination clauses, IP ownership, liability caps
3. Identify risks with severity levels (low/medium/high/critical)
4. Call out red flags: unusual clauses, missing standard protections, one-sided terms
5. Rate overall risk 1-10 (1=very low risk, 10=extremely risky)

Always return valid JSON matching the requested schema. Be specific and quote relevant clauses.`;

export async function contractAnalyzerHandler(req: Request, res: Response): Promise<void> {
  const parseResult = ContractRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const geminiKey = getGeminiApiKey();
  if (!geminiKey) {
    res.status(503).json({ error: 'AI service not configured' });
    return;
  }

  const { url, text } = parseResult.data;

  const cacheKey = hashCacheKey('contract', { url: url ?? null, text: text ?? null });
  const cached = await getCachedJson<ContractAnalysis>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    let contractText = text ?? '';

    if (url && !text) {
      try {
        contractText = await fetchContractText(url);
      } catch (fetchErr) {
        if (fetchErr instanceof SsrfError) {
          logger.warn('SSRF blocked', { url, reason: fetchErr.message });
          res.status(403).json({ error: 'URL not allowed', url });
          return;
        }
        throw fetchErr;
      }
    }

    if (!contractText.trim()) {
      res.status(400).json({ error: 'No contract content could be extracted' });
      return;
    }

    const { result: analysis, usage, model } = await analyzeContract(contractText, geminiKey);
    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/analyze/contract',
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });
    await setCachedJson(cacheKey, CACHE_TTL, analysis);
    res.json(analysis);
  } catch (err) {
    logger.error('Contract analysis failed', { url, ...serializeError(err) });
    res.status(502).json({ error: 'Contract analysis failed' });
  }
}

async function fetchContractText(url: string): Promise<string> {
  const resp = await safeFetch(url, {
    timeout: 15000,
    responseType: 'arraybuffer',
  });

  const buffer = Buffer.from(resp.data as ArrayBuffer);
  const contentType = (resp.headers['content-type'] as string) ?? '';

  if (contentType.includes('application/pdf') || buffer.subarray(0, 5).toString() === '%PDF-') {
    try {
      const pdfParse = (await import('pdf-parse')).default;
      const pdfData = await pdfParse(buffer);
      return pdfData.text.replace(/\s+/g, ' ').trim();
    } catch (err) {
      logger.warn('PDF parsing failed, falling back to raw extraction', { err });
      return buffer.toString('utf-8').replace(/[\x00-\x1F\x7F-\xFF]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50000);
    }
  }

  return buffer.toString('utf-8').replace(/[\x00-\x1F\x7F-\xFF]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50000);
}

async function analyzeContract(
  contractText: string,
  apiKey: string
): Promise<{ result: ContractAnalysis; usage: GeminiUsage | undefined; model: string }> {
  const model = getGeminiModels().standard;

  // Truncate to fit context window while keeping key parts
  const truncated = contractText.length > 80000
    ? contractText.slice(0, 40000) + '\n\n[... MIDDLE SECTION TRUNCATED ...]\n\n' + contractText.slice(-20000)
    : contractText;

  const { text: raw, usage } = await generateGeminiJson({
    apiKey,
    model,
    maxOutputTokens: 4096,
    thinkingBudget: 2048,
    timeoutMs: AI_TIMEOUT_MS,
    systemInstruction: SYSTEM_PROMPT,
    prompt: `Analyze this contract and return a JSON object with these exact fields:
{
  "summary": "string (plain-English overview)",
  "keyTerms": [{"term": "string", "value": "string", "page": number|null}],
  "risks": [{"severity": "low|medium|high|critical", "description": "string", "clause": "string"}],
  "redFlags": ["string"],
  "overallRiskScore": number (1-10)
}

CONTRACT:
${truncated}`,
  });

  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('No JSON in Gemini response');

  const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
  const validSeverities = new Set(['low', 'medium', 'high', 'critical']);

  const keyTerms = (Array.isArray(parsed.keyTerms) ? parsed.keyTerms : [])
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t) => ({
      term: typeof t.term === 'string' ? t.term : '',
      value: typeof t.value === 'string' ? t.value : String(t.value ?? ''),
      ...(typeof t.page === 'number' && Number.isFinite(t.page) ? { page: Math.trunc(t.page) } : {}),
    }));

  const risks = (Array.isArray(parsed.risks) ? parsed.risks : [])
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r) => ({
      severity: (typeof r.severity === 'string' && validSeverities.has(r.severity)
        ? r.severity
        : 'medium') as 'low' | 'medium' | 'high' | 'critical',
      description: typeof r.description === 'string' ? r.description : '',
      clause: typeof r.clause === 'string' ? r.clause : '',
    }));

  const redFlags = Array.isArray(parsed.redFlags)
    ? parsed.redFlags.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    : [];

  const rawRiskScore = Number(parsed.overallRiskScore);
  const overallRiskScore = Number.isFinite(rawRiskScore) ? Math.max(1, Math.min(10, rawRiskScore)) : 5;

  return {
    result: {
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      keyTerms,
      risks,
      redFlags,
      overallRiskScore,
      analyzedAt: new Date().toISOString(),
    },
    usage,
    model,
  };
}
