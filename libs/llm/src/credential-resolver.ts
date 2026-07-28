// Resolves which API key (and, for OpenAI-compatible backends, base URL) an
// agent's model calls use. Per-AgentVersion `credentialRef` lets two agents
// on the same provider use different keys/accounts (cost isolation,
// rate-limit isolation) — the same "resolved lazily, never in args or
// transcript" principle as ToolContext.secrets in libs/tools, just scoped to
// LLM calls instead of tool calls.

import { Injectable } from "@nestjs/common";
import { ProviderFatalError } from "@harness/core";
import { decrypt, PrismaService } from "@harness/persistence";

export interface ResolvedCredential {
    readonly provider: string;
    readonly apiKey: string;
    readonly baseUrl?: string;
}

export interface CredentialResolver {
    resolve(tenantId: string, provider: string, credentialRef?: string): Promise<ResolvedCredential>;
}

/** DI token — ProviderFactory depends on this, not a concrete resolver
 * class, so swapping DbCredentialResolver back out (e.g. in a test module)
 * doesn't require touching ProviderFactory. */
export const CREDENTIAL_RESOLVER = Symbol("CREDENTIAL_RESOLVER");

function envKey(parts: string[]): string {
    return parts.join("_").replace(/[^a-zA-Z0-9]/g, "_").toUpperCase();
}

/**
 * Phase 1 stand-in, same spirit as SecretVault in libs/tools: env vars now,
 * swap the DI binding for a real per-tenant vault later without touching
 * ProviderFactory.
 *
 * Convention:
 *   - named credential:  CRED_<REF>_API_KEY   (+ optional CRED_<REF>_BASE_URL)
 *   - provider fallback: <PROVIDER>_API_KEY   (e.g. ANTHROPIC_API_KEY) — keeps
 *     single-agent setups working with zero credentialRef configuration.
 */
@Injectable()
export class EnvCredentialResolver implements CredentialResolver {
    async resolve(_tenantId: string, provider: string, credentialRef?: string): Promise<ResolvedCredential> {
        if (credentialRef) {
            const apiKey = process.env[envKey(["CRED", credentialRef, "API_KEY"])];
            const baseUrl = process.env[envKey(["CRED", credentialRef, "BASE_URL"])];
            if (apiKey) return { provider, apiKey, baseUrl };

            // Ollama runs unauthenticated locally — a credentialRef that only
            // sets a BASE_URL (no key) is a legitimate, common configuration.
            if (provider === "ollama") return { provider, apiKey: "ollama", baseUrl };

            throw new ProviderFatalError(
                `No credential for ref "${credentialRef}" (expected env var ${envKey(["CRED", credentialRef, "API_KEY"])}).`,
            );
        }

        if (provider === "ollama") {
            return { provider, apiKey: "ollama", baseUrl: process.env.OLLAMA_BASE_URL };
        }

        const legacyKey = envKey([provider, "API_KEY"]);
        const apiKey = process.env[legacyKey];
        if (!apiKey) {
            throw new ProviderFatalError(
                `No API key configured for provider "${provider}" ` +
                    `(expected env var ${legacyKey}, or set AgentVersion.credentialRef and CRED_<ref>_API_KEY).`,
            );
        }
        return { provider, apiKey };
    }
}

/**
 * Dashboard-managed credentials, DB-first: looks up `Credential` by
 * (tenantId, credentialRef); if no ref was given or no row matches, falls
 * back to EnvCredentialResolver (composed, not replaced) — nothing already
 * configured via env vars stops working when this becomes the active
 * binding for CredentialResolver.
 */
@Injectable()
export class DbCredentialResolver implements CredentialResolver {
    constructor(
        private readonly prisma: PrismaService,
        private readonly envFallback: EnvCredentialResolver,
    ) {}

    async resolve(tenantId: string, provider: string, credentialRef?: string): Promise<ResolvedCredential> {
        if (credentialRef) {
            const row = await this.prisma.credential.findUnique({
                where: { tenantId_ref: { tenantId, ref: credentialRef } },
            });
            if (row) {
                return { provider: row.provider, apiKey: decrypt(row.apiKeyCipher), baseUrl: row.baseUrl ?? undefined };
            }
        }
        return this.envFallback.resolve(tenantId, provider, credentialRef);
    }
}
