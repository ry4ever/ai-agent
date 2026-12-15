import { Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../../middleware/logger';
import { serializeError } from '../../utils/serialize-error';
import { recordEstimatedCost } from '../../utils/cost-tracker';
import { estimateGeminiCostUSD, type GeminiUsage } from '../../utils/gemini-cost';
import { generateGeminiJson, getGeminiApiKey, getGeminiModels } from '../../utils/gemini';
import { getCachedJson, hashCacheKey, setCachedJson } from '../../utils/cache';

const CACHE_TTL = 86400; // 24 hours

export const CodeReviewRequestSchema = z.object({
  code: z.string().max(100_000),
  language: z.string().optional(),
  filename: z.string().optional(),
  context: z.string().max(1000).optional(),
});

interface Vulnerability {
  severity: 'low' | 'medium' | 'high' | 'critical';
  type: string;
  description: string;
  line?: number;
}

interface CodeSmell {
  type: string;
  description: string;
  suggestion: string;
}

interface CodeReviewResult {
  summary: string;
  vulnerabilities: Vulnerability[];
  codeSmells: CodeSmell[];
  suggestions: string[];
  overallScore: number;
  reviewedAt: string;
}

const SYSTEM_PROMPT = `You are a senior security engineer and code reviewer with expertise in OWASP Top 10, secure coding practices, and software architecture.

When reviewing code:
1. Identify all security vulnerabilities (SQL injection, XSS, CSRF, auth issues, insecure deserialization, etc.)
2. Find code smells: dead code, long methods, poor naming, god objects, repeated logic
3. Suggest specific improvements with code examples where helpful
4. Score the code quality 1-10 (1=very poor, 10=excellent)

Be specific: reference line numbers and quote problematic code snippets. Return valid JSON.`;

export async function codeReviewerHandler(req: Request, res: Response): Promise<void> {
  const parseResult = CodeReviewRequestSchema.safeParse(req.body);
  if (!parseResult.success) {
    res.status(400).json({ error: 'Invalid request', details: parseResult.error.errors });
    return;
  }

  const geminiKey = getGeminiApiKey();
  if (!geminiKey) {
    res.status(503).json({ error: 'AI service not configured' });
    return;
  }

  const { code, language, filename, context } = parseResult.data;

  const cacheKey = hashCacheKey('code_review', {
    code,
    language: language ?? null,
    filename: filename ?? null,
    context: context ?? null,
  });
  const cached = await getCachedJson<CodeReviewResult>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const { result, usage, model } = await reviewCode({ code, language, filename, context, apiKey: geminiKey });
    recordEstimatedCost(req, {
      provider: 'gemini',
      source: model,
      usd: estimateGeminiCostUSD(model, usage),
      detail: {
        endpoint: '/api/v1/review/code',
        input_tokens: usage?.promptTokenCount,
        output_tokens: usage?.candidatesTokenCount,
        thoughts_tokens: usage?.thoughtsTokenCount,
      },
    });
    await setCachedJson(cacheKey, CACHE_TTL, result);
    res.json(result);
  } catch (err) {
    logger.error('Code review failed', { filename, ...serializeError(err) });
    res.status(502).json({ error: 'Code review failed' });
  }
}

async function reviewCode(params: {
  code: string;
  language?: string;
  filename?: string;
  context?: string;
  apiKey: string;
}): Promise<{ result: CodeReviewResult; usage: GeminiUsage | undefined; model: string }> {
  const { code, language, filename, context, apiKey } = params;
  const model = getGeminiModels().standard;

  const langHint = language ?? (filename ? inferLanguage(filename) : 'unknown');
  const contextNote = context ? `\nContext: ${context}` : '';

  const { text: raw, usage } = await generateGeminiJson({
    apiKey,
    model,
    maxOutputTokens: 4096,
    thinkingBudget: 1024,
    timeoutMs: 25_000,
    systemInstruction: SYSTEM_PROMPT,
    prompt: `Review this ${langHint} code${filename ? ` from file: ${filename}` : ''}${contextNote}.

Return a JSON object with:
{
  "summary": "string (2-3 sentence overall assessment)",
  "vulnerabilities": [{"severity": "low|medium|high|critical", "type": "string", "description": "string", "line": number|null}],
  "codeSmells": [{"type": "string", "description": "string", "suggestion": "string"}],
  "suggestions": ["string"],
  "overallScore": number (1-10)
}

CODE:
\`\`\`${langHint}
${code}
\`\`\``,
  });

  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error('No JSON in Gemini response');

  const parsed = JSON.parse(jsonMatch[0]) as Omit<CodeReviewResult, 'reviewedAt'>;

  return {
    result: {
      ...parsed,
      overallScore: Math.max(1, Math.min(10, parsed.overallScore)),
      reviewedAt: new Date().toISOString(),
    },
    usage,
    model,
  };
}

function inferLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const langMap: Record<string, string> = {
    ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript',
    py: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', java: 'Java',
    cs: 'C#', cpp: 'C++', c: 'C', php: 'PHP', sol: 'Solidity',
    sql: 'SQL', sh: 'bash', yml: 'YAML', yaml: 'YAML',
  };
  return langMap[ext] ?? 'unknown';
}
