import { Injectable, NotFoundException } from "@nestjs/common";
import { DEMO_TENANT_ID, PrismaService, decrypt, encrypt, maskKey } from "@harness/persistence";
import type { UpsertCredentialDto } from "./dto";

export interface CredentialSummary {
    ref: string;
    provider: string;
    baseUrl: string | null;
    maskedKey: string;
    updatedAt: Date;
}

@Injectable()
export class CredentialsService {
    constructor(private readonly prisma: PrismaService) {}

    /** Upsert by (tenantId, ref) — creating a credential with an existing
     * ref rotates its key rather than erroring, matching how you'd expect
     * "update this credential" to work from a form. */
    async upsert(dto: UpsertCredentialDto): Promise<CredentialSummary> {
        const row = await this.prisma.credential.upsert({
            where: { tenantId_ref: { tenantId: DEMO_TENANT_ID, ref: dto.ref } },
            update: { provider: dto.provider, apiKeyCipher: encrypt(dto.apiKey), baseUrl: dto.baseUrl },
            create: {
                tenantId: DEMO_TENANT_ID,
                ref: dto.ref,
                provider: dto.provider,
                apiKeyCipher: encrypt(dto.apiKey),
                baseUrl: dto.baseUrl,
            },
        });
        return this.toSummary(row, dto.apiKey);
    }

    async list(): Promise<CredentialSummary[]> {
        const rows = await this.prisma.credential.findMany({
            where: { tenantId: DEMO_TENANT_ID },
            orderBy: { ref: "asc" },
        });
        // maskKey needs the plaintext tail — decrypt only to mask, never to
        // return. Cheap: this list is small and not hit on any hot path.
        return rows.map((r) => this.toSummary(r, decrypt(r.apiKeyCipher)));
    }

    async remove(ref: string): Promise<void> {
        const existing = await this.prisma.credential.findUnique({
            where: { tenantId_ref: { tenantId: DEMO_TENANT_ID, ref } },
        });
        if (!existing) throw new NotFoundException(`No credential "${ref}"`);
        await this.prisma.credential.delete({ where: { tenantId_ref: { tenantId: DEMO_TENANT_ID, ref } } });
    }

    private toSummary(row: { ref: string; provider: string; baseUrl: string | null; updatedAt: Date }, plaintext: string): CredentialSummary {
        return { ref: row.ref, provider: row.provider, baseUrl: row.baseUrl, maskedKey: maskKey(plaintext), updatedAt: row.updatedAt };
    }
}
