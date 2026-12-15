import { describe, it, expect } from 'vitest';
import { estimateGeminiCostUSD, EXPORTED_FOR_TESTS } from '../src/utils/gemini-cost';

const { rateFor, MODEL_PRICING } = EXPORTED_FOR_TESTS;

describe('rateFor (Gemini)', () => {
  it('matches flash-lite before flash', () => {
    expect(rateFor('gemini-2.5-flash-lite')).toBe(MODEL_PRICING.flashLite);
  });

  it('matches flash', () => {
    expect(rateFor('gemini-2.5-flash')).toBe(MODEL_PRICING.flash);
  });

  it('matches pro <=200k and >200k prompt tiers', () => {
    expect(rateFor('gemini-2.5-pro', 100_000)).toBe(MODEL_PRICING.pro);
    expect(rateFor('gemini-2.5-pro', 200_000)).toBe(MODEL_PRICING.pro);
    expect(rateFor('gemini-2.5-pro', 200_001)).toBe(MODEL_PRICING.proLong);
  });

  it('is case-insensitive', () => {
    expect(rateFor('GEMINI-2.5-FLASH-LITE')).toBe(MODEL_PRICING.flashLite);
  });

  it('defaults unknown slugs to pro rate as a conservative upper bound', () => {
    expect(rateFor('some-unknown-model')).toBe(MODEL_PRICING.pro);
  });
});

describe('estimateGeminiCostUSD', () => {
  it('returns null when usage is missing', () => {
    expect(estimateGeminiCostUSD('gemini-2.5-flash', undefined)).toBeNull();
    expect(estimateGeminiCostUSD('gemini-2.5-flash', null)).toBeNull();
  });

  it('computes flash-lite pricing: $0.10/MTok in, $0.40/MTok out', () => {
    const usd = estimateGeminiCostUSD('gemini-2.5-flash-lite', {
      promptTokenCount: 1_000_000,
      candidatesTokenCount: 1_000_000,
    });
    expect(usd).toBeCloseTo(0.10 + 0.40, 6);
  });

  it('bills thinking tokens at the output token rate on flash', () => {
    const usd = estimateGeminiCostUSD('gemini-2.5-flash', {
      promptTokenCount: 1_000_000,
      candidatesTokenCount: 500_000,
      thoughtsTokenCount: 500_000,
    });
    // 1M in * $0.30 + (500k + 500k) out * $2.50 = $2.80
    expect(usd).toBeCloseTo(0.30 + 2.50, 6);
  });

  it('discounts cached prompt tokens without double-counting them', () => {
    const usd = estimateGeminiCostUSD('gemini-2.5-flash', {
      promptTokenCount: 1_000_000,
      cachedContentTokenCount: 600_000,
      candidatesTokenCount: 0,
    });
    // 400k uncached * $0.30 + 600k cached * $0.03 = $0.12 + $0.018 = $0.138
    expect(usd).toBeCloseTo(0.12 + 0.018, 6);
  });

  it('applies pro long-context pricing above 200k prompt tokens', () => {
    const usd = estimateGeminiCostUSD('gemini-2.5-pro', {
      promptTokenCount: 300_000,
      candidatesTokenCount: 100_000,
    });
    // 0.3M * $2.50 + 0.1M * $15.00 = $0.75 + $1.50 = $2.25
    expect(usd).toBeCloseTo(0.75 + 1.50, 6);
  });

  it('treats null token fields as zero', () => {
    const usd = estimateGeminiCostUSD('gemini-2.5-flash-lite', {
      promptTokenCount: 1_000_000,
      candidatesTokenCount: null,
      thoughtsTokenCount: null,
      cachedContentTokenCount: null,
    });
    expect(usd).toBeCloseTo(0.10, 6);
  });

  it('returns null when any token count is non-finite', () => {
    const usd = estimateGeminiCostUSD('gemini-2.5-flash', {
      promptTokenCount: Number.POSITIVE_INFINITY,
      candidatesTokenCount: 1,
    });
    expect(usd).toBeNull();
  });

  it('is zero for a zero-token response', () => {
    expect(
      estimateGeminiCostUSD('gemini-2.5-flash', {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
      })
    ).toBe(0);
  });
});
