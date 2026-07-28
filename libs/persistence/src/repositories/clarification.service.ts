import { Injectable } from "@nestjs/common";
import type { ClarificationService, PendingClarification, PendingToolCall, RunContext } from "@harness/core";
import { PrismaService } from "../prisma.service";

@Injectable()
export class PrismaClarificationService implements ClarificationService {
    constructor(private readonly prisma: PrismaService) {}

    async request(
        ctx: RunContext,
        call: PendingToolCall,
        args: { question: string; options?: string[]; allowFreeText: boolean },
    ): Promise<PendingClarification> {
        const row = await this.prisma.clarification.create({
            data: {
                runId: ctx.runId,
                toolCallId: call.id,
                question: args.question,
                options: args.options ?? [],
                allowFreeText: args.allowFreeText,
            },
        });
        return { id: row.id, question: row.question, options: row.options, allowFreeText: row.allowFreeText };
    }
}
