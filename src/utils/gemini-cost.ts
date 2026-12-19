/**
 * Per-call cost estimator for Google Gemini API responses.
 *
 * Takes `response.usageMetadata` from `@google/genai` plus the model id and
 * returns the estimated USD cost of that call. Thinking tokens are billed at
 * the output token rate; cached prompt tokens are billed at the discounted
 * cache rate (and subtracted from `promptTokenCount`, which includes them).
 *
 * Returns `null` on malformed/missing input so callers persist `null` instead
 * of fabricating a zero.
 */

export interface GeminiUsage {
  promptTokenCount?: number | null;
  candidatesTokenCount?: number | null;
  thoughtsTokenCount?: number | null;
  cachedContentTokenCount?: number | null;
}

/** USD per million tokens. */
interface ModelRate {
  input: number;
  cachedInput: number;
  output: number;
}

// Google Gemini paid-tier list pricing (USD per MTok).
const MODEL_PRICING: Record<
  'flashLite' | 'flash' | 'flashLite35' | 'flash35' | 'pro' | 'proLong',
  ModelRate
> = {
  flashLite:   { input: 0.10, cachedInput: 0.01,  output: 0.40 },
  flash:       { input: 0.30, cachedInput: 0.03,  output: 2.50 },
  flashLite35: { input: 0.30, cachedInput: 0.03,  output: 2.50 },
  flash35:     { input: 1.50, cachedInput: 0.15,  output: 9.00 },
  pro:         { input: 1.25, cachedInput: 0.125, output: 10.00 },
  proLong:     { input: 2.50, cachedInput: 0.25,  output: 15.00 },
};

const PRO_LONG_CONTEXT_THRESHOLD = 200_000;

function rateFor(model: string, promptTokens = 0): ModelRate {
  const m = model.toLowerCase();
  if (m.includes('gemini-3')) {
    if (m.includes('flash-lite')) return MODEL_PRICING.flashLite35;
    if (m.includes('flash')) return MODEL_PRICING.flash35;
  }
  if (m.includes('flash-lite')) return MODEL_PRICING.flashLite;
  if (m.includes('flash')) return MODEL_PRICING.flash;
  if (m.includes('pro')) {
    return promptTokens > PRO_LONG_CONTEXT_THRESHOLD
      ? MODEL_PRICING.proLong
      : MODEL_PRICING.pro;
  }
  // Conservative upper bound for unknown Gemini model slugs.
  return MODEL_PRICING.pro;
}

export function estimateGeminiCostUSD(
  model: string,
  usage: GeminiUsage | undefined | null
): number | null {
  if (!usage) return null;

  const promptTokens = Number(usage.promptTokenCount ?? 0);
  const candidatesTokens = Number(usage.candidatesTokenCount ?? 0);
  const thoughtsTokens = Number(usage.thoughtsTokenCount ?? 0);
  const cachedTokens = Number(usage.cachedContentTokenCount ?? 0);

  if (
    !Number.isFinite(promptTokens) ||
    !Number.isFinite(candidatesTokens) ||
    !Number.isFinite(thoughtsTokens) ||
    !Number.isFinite(cachedTokens)
  ) {
    return null;
  }

  const billedCached = Math.min(Math.max(0, promptTokens), Math.max(0, cachedTokens));
  const uncachedInput = Math.max(0, promptTokens - billedCached);
  const billableOutput = Math.max(0, candidatesTokens) + Math.max(0, thoughtsTokens);

  const rate = rateFor(model, promptTokens);
  const inputUSD = (uncachedInput / 1_000_000) * rate.input;
  const cachedUSD = (billedCached / 1_000_000) * rate.cachedInput;
  const outputUSD = (billableOutput / 1_000_000) * rate.output;

  return inputUSD + cachedUSD + outputUSD;
}

export const EXPORTED_FOR_TESTS = { rateFor, MODEL_PRICING };
