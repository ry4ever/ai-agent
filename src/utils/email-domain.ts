const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
]);

/**
 * Extracts a business company domain from an explicit domain or email address,
 * returning null for consumer freemail domains (gmail, outlook, icloud, etc.).
 */
export function extractBusinessDomain(email?: string, explicitDomain?: string): string | null {
  if (explicitDomain) return explicitDomain.toLowerCase().trim();
  if (!email) return null;
  const parts = email.toLowerCase().trim().split('@');
  const domain = parts[1];
  if (!domain || FREE_EMAIL_DOMAINS.has(domain)) return null;
  return domain;
}
