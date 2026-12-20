/**
 * Deterministic JSON schema guards for all latent Data APIs.
 *
 * Guarantees that every response returned to autonomous agents (whether freshly
 * computed from Gemini/upstream APIs or read from L1/Redis cache) strictly
 * conforms to our published JSON schema — clamping numeric ranges, stripping
 * unexpected keys, filtering malformed array items, and normalizing timestamps.
 */
import type { SentimentResult } from '../services/data-api/sentiment';
import type { CompanyProfile } from '../services/data-api/company';
import type { EmailEnrichment } from '../services/data-api/enrich';
import type { NewsResult, NewsSummary } from '../services/data-api/news';
import type { ExtractResult, ExtractedEntity } from '../services/data-api/extract';
import type { TickerBriefResult } from '../services/data-api/ticker-brief';

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function asIsoDate(value: unknown): string {
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) {
    return value;
  }
  return new Date().toISOString();
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

function asClampedNumber(value: unknown, min: number, max: number, fallback: number, decimals = 4): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return parseFloat(clamped.toFixed(decimals));
}

function asStringArray(value: unknown, maxItems = 20): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeSentimentResult(
  raw: unknown,
  fallbackTicker = ''
): SentimentResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const ticker = asString(obj.ticker, fallbackTicker).toUpperCase();
  const score = asClampedNumber(obj.score, -1, 1, 0, 4);
  const derivedLabel: SentimentResult['label'] =
    score > 0.15 ? 'bullish' : score < -0.15 ? 'bearish' : 'neutral';
  const label: SentimentResult['label'] =
    obj.label === 'bearish' || obj.label === 'neutral' || obj.label === 'bullish'
      ? obj.label
      : derivedLabel;

  return {
    ticker,
    score,
    label,
    volume: asNonNegInt(obj.volume, 0),
    sources: asNonNegInt(obj.sources, 0),
    cachedAt: asIsoDate(obj.cachedAt),
  };
}

export function normalizeCompanyProfile(
  raw: unknown,
  fallbackDomain = ''
): CompanyProfile {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const domain = asString(obj.domain, fallbackDomain).toLowerCase();

  const socialLinks: Record<string, string> = {};
  if (obj.socialLinks && typeof obj.socialLinks === 'object' && !Array.isArray(obj.socialLinks)) {
    for (const [k, v] of Object.entries(obj.socialLinks as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        socialLinks[k.trim()] = v.trim();
      }
    }
  }

  return {
    domain,
    name: asString(obj.name, domain),
    description: asString(obj.description, ''),
    industry: asString(obj.industry, 'Unknown') || 'Unknown',
    employeeCount: asString(obj.employeeCount, 'Unknown') || 'Unknown',
    founded: asString(obj.founded, 'Unknown') || 'Unknown',
    location: asString(obj.location, 'Unknown') || 'Unknown',
    socialLinks,
    techStack: asStringArray(obj.techStack, 15),
    cachedAt: asIsoDate(obj.cachedAt),
  };
}

export function normalizeEmailEnrichment(
  raw: unknown,
  fallbackEmail = ''
): EmailEnrichment {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const email = asString(obj.email, fallbackEmail).toLowerCase();
  const firstName = asString(obj.firstName, '');
  const lastName = asString(obj.lastName, '');
  const fullName = asString(obj.fullName, [firstName, lastName].filter(Boolean).join(' '));

  return {
    email,
    firstName,
    lastName,
    fullName,
    company: asString(obj.company, ''),
    role: asString(obj.role, ''),
    linkedinUrl: asString(obj.linkedinUrl, ''),
    confidence: Math.round(asClampedNumber(obj.confidence, 0, 100, 0, 0)),
    cachedAt: asIsoDate(obj.cachedAt),
  };
}

function normalizeNewsSummaryItem(raw: unknown, idx: number): NewsSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = asString(obj.title, '');
  const summary = asString(obj.summary, '');
  if (!title && !summary) return null;
  return {
    title,
    summary,
    source: asString(obj.source, ''),
    url: asString(obj.url, ''),
    publishedAt: asString(obj.publishedAt, ''),
    relevance: asClampedNumber(obj.relevance, 0, 1, Math.max(0.1, 1 - idx * 0.1), 2),
  };
}

export function normalizeNewsResult(raw: unknown, fallbackQuery = ''): NewsResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const summariesRaw = Array.isArray(obj.summaries) ? obj.summaries : [];
  const summaries: NewsSummary[] = [];
  for (let i = 0; i < summariesRaw.length && summaries.length < 10; i++) {
    const item = normalizeNewsSummaryItem(summariesRaw[i], i);
    if (item) summaries.push(item);
  }

  return {
    query: asString(obj.query, fallbackQuery),
    summaries,
    totalResults: Math.max(summaries.length, asNonNegInt(obj.totalResults, summaries.length)),
    generatedAt: asIsoDate(obj.generatedAt),
  };
}

export function normalizeExtractResult(raw: unknown, fallbackUrl = 'inline'): ExtractResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const entities: ExtractedEntity[] = [];
  if (Array.isArray(obj.entities)) {
    for (const item of obj.entities) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const name = asString(e.name, '');
      const value =
        typeof e.value === 'string'
          ? e.value.trim()
          : typeof e.value === 'number' || typeof e.value === 'boolean'
            ? String(e.value)
            : '';
      if (!name && !value) continue;
      entities.push({
        name: name || 'entity',
        type: asString(e.type, 'unknown') || 'unknown',
        value,
      });
      if (entities.length >= 50) break;
    }
  }

  const tables: Record<string, string>[][] = [];
  if (Array.isArray(obj.tables)) {
    for (const table of obj.tables) {
      if (!Array.isArray(table)) continue;
      const cleanRows: Record<string, string>[] = [];
      for (const row of table) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        const cleanRow: Record<string, string> = {};
        for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
          cleanRow[String(k)] = typeof v === 'string' ? v.trim() : v == null ? '' : String(v);
        }
        if (Object.keys(cleanRow).length > 0) cleanRows.push(cleanRow);
      }
      if (cleanRows.length > 0) tables.push(cleanRows);
      if (tables.length >= 10) break;
    }
  }

  return {
    url: asString(obj.url, fallbackUrl) || fallbackUrl,
    title: asString(obj.title, ''),
    entities,
    facts: asStringArray(obj.facts, 20),
    tables,
    wordCount: asNonNegInt(obj.wordCount, 0),
    extractedAt: asIsoDate(obj.extractedAt),
  };
}

export function normalizeTickerBriefResult(
  raw: unknown,
  fallbackTicker = ''
): TickerBriefResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const ticker = asString(obj.ticker, fallbackTicker).toUpperCase();
  const sent = normalizeSentimentResult(obj.sentiment, ticker);
  const signal: TickerBriefResult['signal'] =
    obj.signal === 'bearish' || obj.signal === 'neutral' || obj.signal === 'bullish'
      ? obj.signal
      : sent.label;

  const headlinesRaw = Array.isArray(obj.headlines) ? obj.headlines : [];
  const headlines: NewsSummary[] = [];
  for (let i = 0; i < headlinesRaw.length && headlines.length < 5; i++) {
    const item = normalizeNewsSummaryItem(headlinesRaw[i], i);
    if (item) headlines.push(item);
  }

  return {
    ticker,
    signal,
    sentiment: {
      score: sent.score,
      label: sent.label,
      volume: sent.volume,
      sources: sent.sources,
    },
    executiveSummary: asString(obj.executiveSummary, ''),
    catalysts: asStringArray(obj.catalysts, 5),
    risks: asStringArray(obj.risks, 5),
    headlines,
    generatedAt: asIsoDate(obj.generatedAt),
  };
}
