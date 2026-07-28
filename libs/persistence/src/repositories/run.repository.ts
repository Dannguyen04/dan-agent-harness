import { Injectable } from "@nestjs/common";
import type {
    AgentDefinition,
    ContentBlock,
    LoadedRun,
    Principal,
    RunRepository as RunRepositoryPort,
    RunResult,
    RunStatus,
    TokenUsage,
    UnresolvedToolCall,
} from "@harness/core";
import { isToolUse } from "@harness/core";
import { PrismaService } from "../prisma.service";

function toAgentDefinition(av: {
    id: string;
    version: number;
    systemPrompt: string;
    modelConfig: unknown;
    toolKeys: string[];
    limits: unknown;
    memoryPolicy: unknown;
    outputSchema: unknown;
    credentialRef: string | null;
    agent: { key: string; name: string };
}): AgentDefinition {
    return {
        id: av.id,
        key: av.agent.key,
        version: av.version,
        name: av.agent.name,
        systemPrompt: av.systemPrompt,
        model: av.modelConfig as AgentDefinition["model"],
        toolKeys: av.toolKeys,
        limits: av.limits as AgentDefinition["limits"],
        memory: av.memoryPolicy as AgentDefinition["memory"],
        outputSchema: (av.outputSchema ?? undefined) as AgentDefinition["outputSchema"],
        credentialRef: av.credentialRef ?? undefined,
    };
}

@Injectable()
export class PrismaRunRepository implements RunRepositoryPort {
    constructor(private readonly prisma: PrismaService) {}

    async loadWithAgent(runId: string): Promise<LoadedRun> {
        const run = await this.prisma.run.findUniqueOrThrow({
            where: { id: runId },
            include: { agentVersion: { include: { agent: true } } },
        });

        return {
            id: run.id,
            tenantId: run.tenantId,
            agent: toAgentDefinition(run.agentVersion),
            principal: run.principal as unknown as Principal,
            stepIndex: run.stepIndex,
            totalCostUsd: Number(run.totalCostUsd),
            tokensIn: run.tokensIn,
            tokensOut: run.tokensOut,
            consecutiveToolErrors: run.consecutiveToolErrors,
            startedAt: run.startedAt,
            suspendedMs: run.suspendedMs,
        };
    }

    async markRunning(runId: string, now: number): Promise<void> {
        const existing = await this.prisma.run.findUniqueOrThrow({
            where: { id: runId },
            select: { startedAt: true },
        });
        await this.prisma.run.update({
            where: { id: runId },
            data: { status: "RUNNING", startedAt: existing.startedAt ?? new Date(now) },
        });
    }

    async finalize(runId: string, result: RunResult): Promise<void> {
        await this.prisma.run.update({
            where: { id: runId },
            data: {
                status: result.status,
                output: (result.output ?? undefined) as object | undefined,
                error: (result.error ?? undefined) as object | undefined,
                endedAt: new Date(),
            },
        });
    }

    async advanceCursor(runId: string, seq: number, stepIndex: number): Promise<void> {
        await this.prisma.run.update({
            where: { id: runId },
            data: { cursorSeq: seq, stepIndex },
        });
    }

    async incrementUsage(runId: string, usage: TokenUsage, costUsd: number): Promise<void> {
        await this.prisma.run.update({
            where: { id: runId },
            data: {
                tokensIn: { increment: usage.inputTokens },
                tokensOut: { increment: usage.outputTokens },
                totalCostUsd: { increment: costUsd },
            },
        });
    }

    async updateErrorStreak(runId: string, count: number): Promise<void> {
        await this.prisma.run.update({
            where: { id: runId },
            data: { consecutiveToolErrors: count },
        });
    }

    async findUnresolvedToolCalls(runId: string): Promise<UnresolvedToolCall[]> {
        const rows = await this.prisma.toolCall.findMany({
            where: { runId, status: { in: ["PENDING", "RUNNING"] } },
        });
        return rows.map((r) => ({ id: r.id, toolKey: r.toolKey, args: r.args, status: r.status }));
    }

    async suspend(runId: string, status: RunStatus, data: Record<string, unknown>, now: number): Promise<void> {
        await this.prisma.run.update({
            where: { id: runId },
            data: { status, metadata: data as object, suspendedAt: new Date(now) },
        });
    }

    async resumeFromSuspension(runId: string, now: number): Promise<number> {
        const existing = await this.prisma.run.findUniqueOrThrow({
            where: { id: runId },
            select: { suspendedAt: true },
        });
        if (!existing.suspendedAt) return 0;

        const gapMs = now - existing.suspendedAt.getTime();
        await this.prisma.run.update({
            where: { id: runId },
            data: { suspendedAt: null, suspendedMs: { increment: gapMs } },
        });
        return gapMs;
    }

    async lastAssistantBlocks(runId: string): Promise<ContentBlock[]> {
        const msg = await this.prisma.message.findFirst({
            where: { runId, role: "assistant" },
            orderBy: { seq: "desc" },
        });
        return (msg?.blocks as unknown as ContentBlock[]) ?? [];
    }

    async recentToolUseBlocks(runId: string, take: number): Promise<ContentBlock[]> {
        const rows = await this.prisma.message.findMany({
            where: { runId, role: "assistant" },
            orderBy: { seq: "desc" },
            take,
        });
        return rows
            .reverse()
            .flatMap((m) => (m.blocks as unknown as ContentBlock[]).filter(isToolUse));
    }
}
