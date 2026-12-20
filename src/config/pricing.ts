// All prices are in USDC micro-units (6 decimals)
// e.g. 1000 = $0.001, 2000 = $0.002, 5000 = $0.005

export const PRICING = {
  // Data API
  SENTIMENT:    '2000',         // $0.002
  COMPANY:      '5000',         // $0.005
  ENRICH:       '8000',         // $0.008
  NEWS:         '3000',         // $0.003
  EXTRACT:      '4000',         // $0.004
  TICKER_BRIEF: '20000',        // $0.02
  PROSPECT:     '40000',        // $0.04
  COMPETITOR:  '100000',        // $0.10

  // Discounted Multi-Endpoint Workflow Bundles
  BUNDLE_PROSPECT_ENRICH: '50000', // $0.05 (prospect $0.04 + up to 5 email enrichments $0.04 = up to $0.08 standalone)
  BUNDLE_RECON:          '120000', // $0.12 (prospect $0.04 + competitor $0.10 + up to 5 email enrichments = $0.148–$0.18 standalone)

  // Sub-agents
  CONTRACT_ANALYZER: '100000', // $0.10
  CODE_REVIEWER:      '50000', // $0.05
  RESEARCH_SYNTH:    '150000', // $0.15
} as const;

export type PricingKey = keyof typeof PRICING;

// Convert micro-units to display USD string
export function microToUSD(microUnits: string): string {
  const val = parseInt(microUnits) / 1_000_000;
  if (val >= 0.01) return val.toFixed(2);
  return val.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}
