import axios from 'axios';
import * as cheerio from 'cheerio';
import { logger } from '../middleware/logger';

export interface RssNewsArticle {
  title: string;
  description: string;
  source: string;
  url: string;
  publishedAt: string;
}

/**
 * Fetches recent news articles via Google News RSS search ($0 upstream cost,
 * commercial-safe fallback when NewsAPI is unset or rate-limited).
 */
export async function fetchGoogleNewsRss(
  query: string,
  limit = 10
): Promise<RssNewsArticle[]> {
  try {
    const resp = await axios.get('https://news.google.com/rss/search', {
      params: {
        q: query.slice(0, 200),
        hl: 'en-US',
        gl: 'US',
        ceid: 'US:en',
      },
      timeout: 8000,
      responseType: 'text',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AgentBot/1.0)',
      },
    });

    return parseGoogleNewsRssXml(resp.data as string, limit);
  } catch (err) {
    logger.warn('Google News RSS fetch failed', { query, err });
    return [];
  }
}

/**
 * Parses Google News RSS XML into normalized articles. Exported for unit tests.
 */
export function parseGoogleNewsRssXml(xml: string, limit = 10): RssNewsArticle[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const articles: RssNewsArticle[] = [];

  $('item').each((_, el) => {
    if (articles.length >= limit) return;
    const rawTitle = $(el).find('title').first().text().trim();
    const url = $(el).find('link').first().text().trim();
    const source = $(el).find('source').first().text().trim();
    const pubDate = $(el).find('pubDate').first().text().trim();
    const rawDesc = $(el).find('description').first().text().trim();

    // Google News descriptions contain an HTML anchor; strip tags cleanly.
    const cleanDesc = rawDesc
      ? cheerio.load(rawDesc).text().replace(/\s+/g, ' ').trim()
      : '';

    // Google News titles often append " - Source Name"; strip trailing duplicate.
    const title =
      source && rawTitle.endsWith(` - ${source}`)
        ? rawTitle.slice(0, -(` - ${source}`).length).trim()
        : rawTitle;

    if (!title) return;

    let publishedAt = pubDate;
    if (pubDate) {
      const parsed = Date.parse(pubDate);
      if (!Number.isNaN(parsed)) {
        publishedAt = new Date(parsed).toISOString();
      }
    }

    articles.push({
      title,
      description: cleanDesc || title,
      source,
      url,
      publishedAt,
    });
  });

  return articles;
}
