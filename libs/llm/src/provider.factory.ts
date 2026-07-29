import { join } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { ARTIFACT_STORE, ProviderFatalError, type ArtifactStore, type LlmProvider, type LlmProviderFactory } from "@harness/core";
import { AnthropicAdapter } from "./anthropic.adapter";
import { GoogleAdapter } from "./google.adapter";
import { OpenAIAdapter } from "./openai.adapter";
import { ReplayAdapter } from "./replay.adapter";
import { CREDENTIAL_RESOLVER, type CredentialResolver } from "./credential-resolver";

/** Default base URLs for providers that speak the OpenAI Chat Completions
 * protocol. A credential's own baseUrl (via CRED_<ref>_BASE_URL) overrides
 * these — this is just what makes zero-config setups work. */
const OPENAI_COMPATIBLE_DEFAULTS: Record<string, string | undefined> = {
    openai: undefined, // SDK default (api.openai.com)
    groq: "https://api.groq.com/openai/v1",
    deepseek: "https://api.deepseek.com",
    openrouter: "https://openrouter.ai/api/v1",
    ollama: "http://localhost:11434/v1",
};

@Injectable()
export class ProviderFactory implements LlmProviderFactory {
    private readonly cache = new Map<string, LlmProvider>();

    constructor(
        @Inject(CREDENTIAL_RESOLVER) private readonly credentials: CredentialResolver,
        @Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore,
    ) {}

    async for(provider: string, tenantId: string, credentialRef?: string): Promise<LlmProvider> {
        const cacheKey = `${tenantId}:${provider}:${credentialRef ?? "default"}`;
        const cached = this.cache.get(cacheKey);
        if (cached) return cached;

        const credential = await this.credentials.resolve(tenantId, provider, credentialRef);
        const built = this.build(provider, credential);

        const adapter =
            process.env.LLM_REPLAY_MODE === "true"
                ? new ReplayAdapter({
                      fixturesDir: join(process.cwd(), "test", "fixtures", "llm", provider),
                      record: built,
                  })
                : built;

        this.cache.set(cacheKey, adapter);
        return adapter;
    }

    private build(provider: string, credential: { apiKey: string; baseUrl?: string }): LlmProvider {
        if (provider === "anthropic") return new AnthropicAdapter(credential, this.artifacts);
        if (provider === "google") return new GoogleAdapter(credential, this.artifacts);
        if (provider in OPENAI_COMPATIBLE_DEFAULTS) {
            const baseUrl = credential.baseUrl ?? OPENAI_COMPATIBLE_DEFAULTS[provider];
            return new OpenAIAdapter({ apiKey: credential.apiKey, baseUrl }, this.artifacts, provider);
        }
        // Unknown provider name, but it did resolve a credential with its own
        // baseUrl (e.g. a self-hosted OpenAI-compatible gateway not in the
        // defaults map above) — treat it as OpenAI-compatible rather than
        // rejecting it outright.
        if (credential.baseUrl) {
            return new OpenAIAdapter({ apiKey: credential.apiKey, baseUrl: credential.baseUrl }, this.artifacts, provider);
        }
        throw new ProviderFatalError(
            `Unknown provider "${provider}". Known: anthropic, google, ${Object.keys(OPENAI_COMPATIBLE_DEFAULTS).join(", ")}, ` +
                `or any provider whose credential sets a BASE_URL (treated as OpenAI-compatible).`,
        );
    }
}
