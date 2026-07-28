// §6.5 of the design (read/write sides only — summarization, pgvector
// recall, and embeddings are Phase 4; see the Build Order). `compact()` and
// `recall()`/`write()` are structured as no-ops here rather than omitted, so
// the MemoryManager port's contract is honoured end-to-end from Phase 1.

import { Injectable, Logger } from "@nestjs/common";
import {
    ContextCompiler,
    estimateBlocksTokens,
    type AgentMessage,
    type CompiledContext,
    type ContentBlock,
    type DraftMessage,
    type MemoryHit,
    type MemoryManager,
    type MemoryPolicy,
    type MemoryWrite,
    type RecallQuery,
    type RunContext,
    type TokenBudget,
} from "@harness/core";
import { PrismaService } from "@harness/persistence";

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

    async recall(_q: RecallQuery): Promise<MemoryHit[]> {
        // pgvector semantic recall lands in Phase 4. AgentDefinition.memory
        // .semanticRecall is disabled by every Phase 1 agent, so this is
        // never called on the hot path yet — it exists so the port is whole.
        return [];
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

    async write(_items: MemoryWrite[]): Promise<void> {
        this.log.warn("MemoryManager.write() is a Phase 4 (pgvector recall) capability — no-op for now");
    }

    async compact(_ctx: RunContext, policy: MemoryPolicy): Promise<void> {
        if (!policy.summarization?.enabled) return;
        // Summarization lands in Phase 4; every Phase 1 agent disables it.
        this.log.warn("Summarization requested but not implemented until Phase 4 — skipping compact()");
    }
}
