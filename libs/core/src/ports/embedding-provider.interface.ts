// Phase 4 memory port — turns text into vectors for MemoryItem.embedding
// (pgvector). Separate from LlmProviderFactory: embeddings are a distinct
// API surface (no messages/tools/system prompt) and, unlike chat, we only
// need one implementation active at a time rather than per-agent provider
// choice, so a single token is enough (no per-tenant/credentialRef routing
// yet — add it the same way LlmProviderFactory does if that's ever needed).
export interface EmbeddingProvider {
    /** Dimensionality of the vectors this provider returns — must match the
     * MemoryItem.embedding column (vector(1536)). */
    readonly dimensions: number;
    embed(text: string): Promise<number[]>;
    embedMany(texts: string[]): Promise<number[][]>;
}
