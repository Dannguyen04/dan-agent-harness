import { Injectable } from "@nestjs/common";

/**
 * Phase 1 stand-in: resolves `<toolKey>.<name>` secrets from environment
 * variables (`TOOLKEY_NAME`, upper-cased). A real deployment swaps this for
 * a per-tenant vault — the ToolRegistry only depends on this interface.
 */
@Injectable()
export class SecretVault {
    async resolve(_tenantId: string, qualifiedName: string): Promise<string | undefined> {
        const envKey = qualifiedName.replace(/[.\-]/g, "_").toUpperCase();
        return process.env[envKey];
    }
}
