// Phase 4 memory: turns text into vectors for MemoryItem.embedding
// (pgvector, see libs/memory/src/postgres-memory.service.ts). Deliberately
// reads OPENAI_API_KEY directly rather than going through CredentialResolver
// — RecallQuery/MemoryWrite (libs/core/src/ports/memory.interface.ts) carry
// no tenantId/credentialRef the way ModelConfig does for chat, so there's no
// per-tenant routing to do yet. Same "env var now, real vault later" spirit
// as EnvCredentialResolver — swap the EMBEDDING_PROVIDER binding, not callers.

import { Injectable } from "@nestjs/common";
import OpenAI from "openai";
import { ProviderFatalError, ProviderTransientError, type EmbeddingProvider } from "@harness/core";

const MODEL = "text-embedding-3-small";
const DIMENSIONS = 1536; // must match MemoryItem.embedding's vector(1536) column

@Injectable()
export class OpenAiEmbeddingProvider implements EmbeddingProvider {
    readonly dimensions = DIMENSIONS;
    private client: OpenAI | undefined;

    private getClient(): OpenAI {
        if (this.client) return this.client;
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) {
            throw new ProviderFatalError(
                "No OPENAI_API_KEY configured — required for semantic recall (MemoryItem embeddings), " +
                    "independent of any agent's own model credential.",
            );
        }
        this.client = new OpenAI({ apiKey });
        return this.client;
    }

    async embed(text: string): Promise<number[]> {
        const [vector] = await this.embedMany([text]);
        return vector;
    }

    async embedMany(texts: string[]): Promise<number[][]> {
        if (texts.length === 0) return [];
        try {
            const response = await this.getClient().embeddings.create({
                model: MODEL,
                input: texts,
                dimensions: DIMENSIONS,
            });
            return response.data
                .sort((a, b) => a.index - b.index)
                .map((d) => d.embedding as number[]);
        } catch (err) {
            if (err instanceof OpenAI.APIError) {
                if (err.status === 429 || (err.status ?? 0) >= 500) {
                    throw new ProviderTransientError(err.message, undefined, { status: err.status });
                }
                throw new ProviderFatalError(err.message, { status: err.status });
            }
            throw err;
        }
    }
}
