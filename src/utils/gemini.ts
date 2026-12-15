import type { GenerateContentResponseUsageMetadata } from '@google/genai' with {
  'resolution-mode': 'import',
};

type GenAiModule = typeof import('@google/genai', {
  with: { 'resolution-mode': 'import' },
});

let _genAiModulePromise: Promise<GenAiModule> | null = null;

function loadGenAiModule(): Promise<GenAiModule> {
  if (!_genAiModulePromise) {
    _genAiModulePromise = import('@google/genai');
  }
  return _genAiModulePromise;
}

/**
 * Margin-optimized Gemini 2.5 model tiers (overridable via env vars).
 *
 * - LITE:     $0.10 / $0.40 per MTok — high-margin for $0.003–$0.004 data APIs & quick research
 * - STANDARD: $0.30 / $2.50 per MTok — strong reasoning with capped thinking budget for code/contract/research
 * - DEEP:     defaults to gemini-2.5-flash (set GEMINI_MODEL_DEEP=gemini-2.5-pro for Pro tier)
 */
export function getGeminiModels() {
  return {
    lite: process.env.GEMINI_MODEL_LITE?.trim() || 'gemini-2.5-flash-lite',
    standard: process.env.GEMINI_MODEL_STANDARD?.trim() || 'gemini-2.5-flash',
    deep: process.env.GEMINI_MODEL_DEEP?.trim() || 'gemini-2.5-flash',
  };
}

export function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'your_gemini_api_key') return null;
  return key;
}

export interface GenerateGeminiJsonParams {
  apiKey: string;
  model: string;
  prompt: string;
  systemInstruction?: string;
  maxOutputTokens: number;
  /**
   * Thinking token cap. Set 0 on low-price endpoints so thinking tokens
   * (billed at output token rates) never erode sub-cent margins.
   */
  thinkingBudget?: number;
  timeoutMs: number;
}

export interface GenerateGeminiJsonResult {
  text: string;
  usage: GenerateContentResponseUsageMetadata | undefined;
}

export async function generateGeminiJson(
  params: GenerateGeminiJsonParams
): Promise<GenerateGeminiJsonResult> {
  const { GoogleGenAI } = await loadGenAiModule();
  const client = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: { timeout: params.timeoutMs },
  });

  const response = await client.models.generateContent({
    model: params.model,
    contents: params.prompt,
    config: {
      ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
      maxOutputTokens: params.maxOutputTokens,
      responseMimeType: 'application/json',
      ...(params.thinkingBudget !== undefined
        ? { thinkingConfig: { thinkingBudget: params.thinkingBudget } }
        : {}),
    },
  });

  return {
    text: response.text ?? '',
    usage: response.usageMetadata,
  };
}
