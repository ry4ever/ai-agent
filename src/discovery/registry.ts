import { Request, Response } from 'express';
import { SERVICE_DEFINITIONS } from '../config/services';
import { getUsdcContract, FACILITATOR_URL } from '../config/network';
import {
  ZEROCLICK_QUICKSTART_GUIDE,
  ZEROCLICK_STOREFRONT_URL,
  getZeroClickSpecForService,
} from '../config/zeroclick';

export function registryHandler(_req: Request, res: Response): void {
  res.json({
    provider: process.env.PROVIDER_NAME ?? 'AiScale',
    providerUrl: process.env.PROVIDER_URL ?? 'https://agents.aiscale.pro',
    billingRails: ['x402', 'zeroclick'],
    x402Version: 1,
    network: process.env.NETWORK ?? 'base-sepolia',
    payTo: process.env.WALLET_ADDRESS ?? '',
    usdcContract: getUsdcContract(),
    facilitatorUrl: FACILITATOR_URL,
    zeroclick: ZEROCLICK_QUICKSTART_GUIDE,
    services: SERVICE_DEFINITIONS.map((svc) => {
      const zcSpec = getZeroClickSpecForService(svc.method, svc.endpoint);
      return {
        endpoint: svc.endpoint,
        method: svc.method,
        description: svc.description,
        priceUSDC: svc.priceUSDC,
        priceDisplay: svc.priceDisplay,
        category: svc.category,
        responseSchema: svc.responseSchema,
        sla: svc.sla,
        ...(zcSpec
          ? {
              zeroClick: {
                serviceSlug: zcSpec.serviceSlug,
                meterSlug: zcSpec.meterSlug,
                storefrontUrl: ZEROCLICK_STOREFRONT_URL,
              },
            }
          : {}),
        ...(svc.params ? { params: svc.params } : {}),
      };
    }),
    updatedAt: new Date().toISOString(),
  });
}
