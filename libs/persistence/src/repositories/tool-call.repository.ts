import { Injectable } from "@nestjs/common";
import type {
    CompleteToolCallInput,
    CreateToolCallInput,
    ToolCallRepository as ToolCallRepositoryPort,
} from "@harness/core";
import { PrismaService } from "../prisma.service";

@Injectable()
export class PrismaToolCallRepository implements ToolCallRepositoryPort {
    constructor(private readonly prisma: PrismaService) {}

    async createMany(calls: CreateToolCallInput[]): Promise<void> {
        if (calls.length === 0) return;
        await this.prisma.toolCall.createMany({
            data: calls.map((c) => ({
                id: c.id,
                runId: c.runId,
                messageId: c.messageId,
                stepIndex: c.stepIndex,
                toolKey: c.toolKey,
                args: c.args as object,
            })),
        });
    }

    async markRunning(runId: string, id: string, startedAtMs: number): Promise<void> {
        await this.prisma.toolCall.update({
            where: { runId_id: { runId, id } },
            data: { status: "RUNNING", startedAt: new Date(startedAtMs) },
        });
    }

    async complete(runId: string, id: string, data: CompleteToolCallInput): Promise<void> {
        await this.prisma.toolCall.update({
            where: { runId_id: { runId, id } },
            data: {
                status: data.status,
                result: (data.result ?? undefined) as object | undefined,
                error: (data.error ?? undefined) as object | undefined,
                durationMs: data.durationMs,
                artifactRef: data.artifactRef,
                resultBytes: data.result ? JSON.stringify(data.result).length : undefined,
                endedAt: new Date(),
            },
        });
    }
}
