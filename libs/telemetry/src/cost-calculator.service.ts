// §8.2 of the design.
//
// Three rules that prevent most billing surprises:
// 1. Store Decimal(12,6), never float — summing thousands of floats drifts.
// 2. Seed the pricing table from a migration, never hardcode rates — cache
//    read/write tokens are priced differently from ordinary input tokens.
// 3. Cost per *successful* run is the metric that matters, not cost per run.

import { Injectable } from "@nestjs/common";
import Decimal from "decimal.js";
import type { TokenUsage } from "@harness/core";
import { PricingRepository } from "./pricing.repository";

export interface PriceResult {
    costUsd: Decimal;
    pricingVersionId: string;
}

@Injectable()
export class CostCalculator {
    constructor(private readonly pricing: PricingRepository) {}

    async price(provider: string, model: string, usage: TokenUsage): Promise<PriceResult> {
        const p = await this.pricing.effectiveAt(provider, model, new Date());
        if (!p) throw new Error(`No pricing configured for ${provider}/${model}`);

        const perMTok = (tokens: number, rate: string) => new Decimal(tokens).div(1_000_000).mul(rate);

        const costUsd = perMTok(usage.inputTokens, p.inputPerMTok)
            .plus(perMTok(usage.outputTokens, p.outputPerMTok))
            .plus(perMTok(usage.cacheWriteTokens, p.cacheWritePerMTok))
            .plus(perMTok(usage.cacheReadTokens, p.cacheReadPerMTok));

        return { costUsd: costUsd.toDecimalPlaces(6), pricingVersionId: p.id };
    }
}
