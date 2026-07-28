// §6.5 of the design. `recall()`/`write()` now do real pgvector semantic
// search (see the vector_search tool, libs/tools/src/builtin/vector-search.tool.ts)
// — summarization/`compact()` is still Phase 4 unfinished (see below); the
// two land separately since recall doesn't depend on summarization.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
    ContextCompiler,
    EMBEDDING_PROVIDER,
    estimateBlocksTokens,
    type AgentMessage,
    type CompiledContext,
    type ContentBlock,
    type DraftMessage,
    type EmbeddingProvider,
    type MemoryHit,
    type MemoryManager,
    type MemoryPolicy,
    type MemoryWrite,
    type RecallQuery,
    type RunContext,
    type TokenBudget,
} from "@harness/core";
import { PrismaService } from "@harness/persistence";

/** pgvector's text input format for a vector literal: `[0.1,0.2,...]`. Built
 * manually (not JSON.stringify) because pgvector doesn't accept scientific
 * notation, which `Number#toString()` can emit for very small magnitudes. */
function toPgVector(values: number[]): string {
    return `[${values.map((v) => v.toFixed(8)).join(",")}]`;
}

interface MemoryItemRow {
    id: string;
    content: string;
    kind: string;
    importance: number;
    score: number;
}

function toDomainMessage(row: {
    id: string;
    runId: string;
    seq: number;
    role: string;
    blocks: unknown;
    tokenCount: number | null;
    createdAt: Date;
    metadata: unknown;
}): AgentMessage {
    return {
        id: row.id,
        runId: row.runId,
        seq: row.seq,
        role: row.role as AgentMessage["role"],
        blocks: row.blocks as ContentBlock[],
        tokenCount: row.tokenCount,
        createdAt: row.createdAt,
        metadata: (row.metadata as Record<string, unknown>) ?? undefined,
    };
}

@Injectable()
export class PostgresMemoryManager implements MemoryManager {
    private readonly log = new Logger(PostgresMemoryManager.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly compiler: ContextCompiler,
        @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    ) {}

    async loadWorkingSet(ctx: RunContext, budget: TokenBudget): Promise<CompiledContext> {
        const policy = ctx.agent.memory;

        const messages = await this.prisma.message.findMany({
            where: { runId: ctx.runId },
            orderBy: { seq: "asc" },
        });

        return this.compiler.compile({
            systemPrompt: ctx.agent.systemPrompt,
            pinned: [],
            recalled: [],
            summary: null,
            messages: messages.map(toDomainMessage),
            budget,
            workingWindowTurns: policy.workingWindowTurns,
        });
    }

    /**
     * Cosine similarity search over `MemoryItem`, partitioned by `scope`
     * (the caller decides the partitioning convention — e.g. `tenant:<id>`
     * or `user:<id>:<id>` — recall doesn't otherwise know about tenants; see
     * the vector_search tool for how it builds a tenant-qualified scope).
     * Empty `query` short-circuits rather than embedding whitespace.
     */
    async recall(q: RecallQuery): Promise<MemoryHit[]> {
        if (!q.query.trim()) return [];

        const [vector] = await this.embeddings.embedMany([q.query]);
        const literal = toPgVector(vector);
        const kindsFilter = q.kinds?.length ? Prisma.sql`AND kind = ANY(${q.kinds})` : Prisma.empty;

        const rows = await this.prisma.$queryRaw<MemoryItemRow[]>`
            SELECT id, content, kind, importance,
                   1 - (embedding <=> ${literal}::vector) AS score
            FROM "MemoryItem"
            WHERE scope = ${q.scope}
              AND embedding IS NOT NULL
              AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
              ${kindsFilter}
              AND 1 - (embedding <=> ${literal}::vector) >= ${q.minScore}
            ORDER BY embedding <=> ${literal}::vector
            LIMIT ${q.topK};
        `;

        return rows.map((r) => ({
            id: r.id,
            content: r.content,
            kind: r.kind as MemoryHit["kind"],
            importance: r.importance,
            score: r.score,
        }));
    }

    /**
     * Appends are transactional and allocate `seq` under a row lock on the Run.
     * Without the lock, two concurrent appends can collide on (runId, seq).
     */
    async append(ctx: RunContext, drafts: DraftMessage[]): Promise<AgentMessage[]> {
        if (drafts.length === 0) return [];

        return this.prisma.$transaction(async (tx) => {
            // Postgres rejects `FOR UPDATE` combined with an aggregate (MAX),
            // so the lock and the seq computation have to be two statements:
            // lock the Run row first (serializes concurrent appenders for
            // this run), then read MAX(seq) — now race-free — without a lock
            // of its own.
            await tx.$queryRaw`SELECT id FROM "Run" WHERE id = ${ctx.runId}::uuid FOR UPDATE;`;
            const [{ next }] = await tx.$queryRaw<[{ next: number }]>`
                SELECT COALESCE(MAX(seq), -1) + 1 AS next
                FROM "Message" WHERE "runId" = ${ctx.runId}::uuid;
            `;

            const rows = await Promise.all(
                drafts.map((d, i) =>
                    tx.message.create({
                        data: {
                            runId: ctx.runId,
                            seq: next + i,
                            role: d.role,
                            blocks: d.blocks as object,
                            tokenCount: estimateBlocksTokens(d.blocks),
                            metadata: (d.metadata as object) ?? undefined,
                        },
                    }),
                ),
            );
            return rows.map(toDomainMessage);
        });
    }

    async write(items: MemoryWrite[]): Promise<void> {
        if (items.length === 0) return;

        const vectors = await this.embeddings.embedMany(items.map((i) => i.content));
        await this.prisma.$transaction(
            items.map(
                (item, i) => this.prisma.$executeRaw`
                    INSERT INTO "MemoryItem"
                        (id, "tenantId", scope, kind, content, embedding, importance, "sourceRunId", metadata)
                    VALUES (gen_random_uuid(), ${item.tenantId}::uuid, ${item.scope}, ${item.kind},
                            ${item.content}, ${toPgVector(vectors[i])}::vector, ${item.importance},
                            ${item.sourceRunId ?? null}::uuid, ${JSON.stringify(item.metadata ?? {})}::jsonb);
                `,
            ),
        );
    }

    async compact(_ctx: RunContext, policy: MemoryPolicy): Promise<void> {
        if (!policy.summarization?.enabled) return;
        // Summarization lands in Phase 4; every Phase 1 agent disables it.
        this.log.warn("Summarization requested but not implemented until Phase 4 — skipping compact()");
    }
}
