import { Injectable } from "@nestjs/common";
import { PrismaService } from "@harness/persistence";

export interface PricingRow {
    id: string;
    inputPerMTok: string;
    outputPerMTok: string;
    cacheWritePerMTok: string;
    cacheReadPerMTok: string;
}

@Injectable()
export class PricingRepository {
    constructor(private readonly prisma: PrismaService) {}

    async effectiveAt(provider: string, model: string, at: Date): Promise<PricingRow | null> {
        const row = await this.prisma.modelPricing.findFirst({
            where: {
                provider,
                model,
                effectiveFrom: { lte: at },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
            },
            orderBy: { effectiveFrom: "desc" },
        });
        if (!row) return null;
        return {
            id: row.id,
            inputPerMTok: row.inputPerMTok.toString(),
            outputPerMTok: row.outputPerMTok.toString(),
            cacheWritePerMTok: row.cacheWritePerMTok.toString(),
            cacheReadPerMTok: row.cacheReadPerMTok.toString(),
        };
    }
}
