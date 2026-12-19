import type {
  GenerateContentResponseUsageMetadata,
  ThinkingLevel,
} from '@google/genai' with {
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
 * Margin-optimized Gemini 3.5 model tiers (overridable via env vars).
 *
 * Google deprecated gemini-2.5-flash / 2.5-flash-lite for new API projects in
 * favor of gemini-3.5-flash-lite ($0.30 / $2.50 per MTok, thinkingLevel presets).
 * - LITE:     gemini-3.5-flash-lite (MINIMAL thinking on sub-cent data APIs)
 * - STANDARD: gemini-3.5-flash-lite (LOW/MEDIUM thinking for code/contract/advisor)
 * - DEEP:     defaults to gemini-3.5-flash-lite (set GEMINI_MODEL_DEEP=gemini-3.5-flash for higher tier)
 */
export function getGeminiModels() {
  return {
    lite: process.env.GEMINI_MODEL_LITE?.trim() || 'gemini-3.5-flash-lite',
    standard: process.env.GEMINI_MODEL_STANDARD?.trim() || 'gemini-3.5-flash-lite',
    deep: process.env.GEMINI_MODEL_DEEP?.trim() || 'gemini-3.5-flash-lite',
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
   * Thinking token cap. On Gemini 3+ models this is automatically mapped to
   * `thinkingLevel` (0 -> MINIMAL, <=1024 -> LOW, <=2048 -> MEDIUM, >2048 -> HIGH).
   */
  thinkingBudget?: number;
  thinkingLevel?: ThinkingLevel;
  timeoutMs: number;
}

export interface GenerateGeminiJsonResult {
  text: string;
  usage: GenerateContentResponseUsageMetadata | undefined;
}

export function buildThinkingConfig(params: {
  model: string;
  thinkingBudget?: number;
  thinkingLevel?: ThinkingLevel;
}): { thinkingLevel?: ThinkingLevel; thinkingBudget?: number } | undefined {
  if (params.thinkingLevel !== undefined) {
    return { thinkingLevel: params.thinkingLevel };
  }
  if (params.thinkingBudget === undefined) {
    return undefined;
  }
  // Gemini 3+ uses thinkingLevel presets instead of numeric thinkingBudget
  if (/gemini-3/i.test(params.model)) {
    const level = (
      params.thinkingBudget <= 0
        ? 'MINIMAL'
        : params.thinkingBudget <= 1024
          ? 'LOW'
          : params.thinkingBudget <= 2048
            ? 'MEDIUM'
            : 'HIGH'
    ) as ThinkingLevel;
    return { thinkingLevel: level };
  }
  return { thinkingBudget: params.thinkingBudget };
}

export async function generateGeminiJson(
  params: GenerateGeminiJsonParams
): Promise<GenerateGeminiJsonResult> {
  const { GoogleGenAI } = await loadGenAiModule();
  const client = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: { timeout: params.timeoutMs },
  });

  const thinkingConfig = buildThinkingConfig(params);

  const response = await client.models.generateContent({
    model: params.model,
    contents: params.prompt,
    config: {
      ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
      maxOutputTokens: params.maxOutputTokens,
      responseMimeType: 'application/json',
      ...(thinkingConfig ? { thinkingConfig } : {}),
    },
  });

  return {
    text: response.text ?? '',
    usage: response.usageMetadata,
  };
}
