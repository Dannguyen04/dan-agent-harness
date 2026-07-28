// Explicit semantic search over MemoryItem (pgvector), independent of the
// automatic semanticRecall pre-fetch in PostgresMemoryManager.loadWorkingSet
// (that layer stays gated off per AgentDefinition.memory.semanticRecall —
// see apps/api/src/agents/dto.ts's comment on why it's not yet a UI toggle).
// This tool lets an agent *ask* for recall on demand instead, which doesn't
// require that automatic layer to be enabled.

import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import {
    MEMORY_MANAGER,
    type MemoryManager,
    type ToolContext,
    type ToolDefinition,
    type ToolOutcome,
} from "@harness/core";
import { HarnessTool } from "../tool.decorator";

const KIND_VALUES = ["fact", "preference", "episode", "artifact", "scratchpad"] as const;

const schema = z.object({
    query: z.string().min(1).max(2000).describe("Natural-language description of what to recall."),
    scope: z
        .string()
        .min(1)
        .max(200)
        .describe(
            'Which memory partition to search, e.g. "user:42" or "project:acme". Use the same ' +
                "scope you (or another tool) previously wrote memories under — searching an unused " +
                "scope always returns zero hits.",
        ),
    topK: z.number().int().positive().max(20).default(5).describe("Maximum number of hits to return."),
    minScore: z
        .number()
        .min(0)
        .max(1)
        .default(0.5)
        .describe("Minimum cosine-similarity score (0-1) for a hit to be included."),
    kinds: z
        .array(z.enum(KIND_VALUES))
        .optional()
        .describe("Restrict results to these memory kinds; omit to search all kinds."),
});

interface VectorSearchResult {
    hits: { content: string; kind: string; importance: number; score: number }[];
}

@Injectable()
@HarnessTool()
export class VectorSearchTool implements ToolDefinition<z.infer<typeof schema>, VectorSearchResult> {
    readonly key = "vector_search";
    readonly description =
        "Semantic search over previously stored memories (facts, preferences, episodes) using vector " +
        "similarity — not a keyword match. Pass a natural-language `query` describing what you're " +
        "looking for and the `scope` it was stored under. Returns the top matches ranked by " +
        "similarity, each with a 0-1 `score`. An empty result means no matching memories exist in " +
        "that scope, not that the search failed.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        requiresApproval: false,
        timeoutMs: 5_000,
        maxResultChars: 4_000,
        requiredScopes: [] as const,
        taintsContext: true, // recalled content may originate from untrusted prior tool output
        costHintUsd: 0.0001, // one embedding call
    };

    constructor(@Inject(MEMORY_MANAGER) private readonly memory: MemoryManager) {}

    async execute(input: z.infer<typeof schema>, ctx: ToolContext): Promise<ToolOutcome<VectorSearchResult>> {
        // Tenant-qualified so two tenants using the same human-readable scope
        // name (e.g. both writing to "user:42") never see each other's
        // memories — recall() itself only partitions by the raw scope string.
        const scope = `${ctx.principal.tenantId}:${input.scope}`;

        try {
            const hits = await this.memory.recall({
                scope,
                query: input.query,
                topK: input.topK,
                minScore: input.minScore,
                kinds: input.kinds,
            });

            return {
                ok: true,
                value: { hits: hits.map((h) => ({ content: h.content, kind: h.kind, importance: h.importance, score: h.score })) },
                display: hits.length ? `${hits.length} hit(s), top score ${hits[0].score.toFixed(2)}` : "0 hits",
            };
        } catch (err) {
            return {
                ok: false,
                error: {
                    code: "UPSTREAM",
                    message: `Semantic recall failed: ${(err as Error).message}`,
                    retryable: true,
                },
            };
        }
    }
}
