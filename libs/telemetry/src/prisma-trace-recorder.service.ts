// Phase 3 (observability): the persisted counterpart of ConsoleTraceRecorder.
// Every AgentHarness span (run/step/llm_call/tool_call) lands in the `Span`
// table and every model call's usage lands in `UsageEvent`, so "why did run
// X cost $4.20" is answerable with GET /v1/runs/:id/trace instead of a log
// grep. Swapping this in for ConsoleTraceRecorder is the single-line change
// telemetry.module.ts's own comment describes — see that file.

import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "@harness/persistence";
import type { LlmResponse, RunContext, Span, SpanInit, TraceRecorder } from "@harness/core";
import { CostCalculator } from "./cost-calculator.service";

@Injectable()
export class PrismaTraceRecorder implements TraceRecorder {
    private readonly log = new Logger("Trace");

    constructor(
        private readonly prisma: PrismaService,
        private readonly costs: CostCalculator,
    ) {}

    async span<T>(init: SpanInit, fn: (span: Span) => Promise<T>): Promise<T> {
        const span: Span = {
            id: randomUUID(),
            runId: init.runId,
            parentId: init.parentId,
            name: init.name,
            kind: init.kind,
            status: "ok",
            attributes: init.attributes ?? {},
            startedAt: new Date(),
        };

        // Persisting the span is best-effort: a lost span row must never fail
        // the run it's describing. Awaited (not fire-and-forget) so the later
        // `finish()` update always targets a row that actually exists.
        const created = await this.prisma.span
            .create({
                data: {
                    id: span.id,
                    runId: span.runId,
                    parentId: span.parentId,
                    name: span.name,
                    kind: span.kind,
                    status: span.status,
                    attributes: span.attributes as object,
                    startedAt: span.startedAt,
                },
            })
            .then(() => true)
            .catch((err) => {
                this.log.warn(`Failed to persist span start ${span.id}: ${(err as Error).message}`);
                return false;
            });

        try {
            const result = await fn(span);
            if (created) await this.finish(span, "ok");
            return result;
        } catch (err) {
            if (created) await this.finish(span, "error", (err as Error).message);
            throw err;
        }
    }

    event(span: Span | { runId: string }, name: string, data?: Record<string, unknown>): void {
        // No dedicated Event table in this scope — spans + usage already
        // answer "why did this cost/take so long"; keep this a log passthrough
        // like ConsoleTraceRecorder, matching the pre-existing behavior.
        this.log.debug(`event:${name} [run ${span.runId}] ${data ? JSON.stringify(data) : ""}`);
    }

    async recordUsage(ctx: RunContext, span: Span, res: LlmResponse): Promise<number> {
        const { costUsd, pricingVersionId } = await this.costs.price(ctx.agent.model.provider, res.model, res.usage);

        await this.prisma.usageEvent
            .create({
                data: {
                    id: randomUUID(),
                    runId: ctx.runId,
                    spanId: span.id,
                    provider: ctx.agent.model.provider,
                    model: res.model,
                    inputTokens: res.usage.inputTokens,
                    outputTokens: res.usage.outputTokens,
                    cacheReadTokens: res.usage.cacheReadTokens,
                    cacheWriteTokens: res.usage.cacheWriteTokens,
                    costUsd: costUsd.toNumber(),
                    pricingVersionId,
                },
            })
            .catch((err) => this.log.warn(`Failed to persist usage event for run ${ctx.runId}: ${(err as Error).message}`));

        this.log.log(
            `usage [run ${ctx.runId}] model=${res.model} in=${res.usage.inputTokens} out=${res.usage.outputTokens} ` +
                `cacheRead=${res.usage.cacheReadTokens} cacheWrite=${res.usage.cacheWriteTokens} cost=$${costUsd.toFixed(6)}`,
        );
        return costUsd.toNumber();
    }

    private async finish(span: Span, status: "ok" | "error", errorMessage?: string): Promise<void> {
        const endedAt = new Date();
        const durationMs = endedAt.getTime() - span.startedAt.getTime();
        await this.prisma.span
            .update({
                where: { id: span.id },
                data: {
                    status,
                    endedAt,
                    durationMs,
                    ...(errorMessage ? { attributes: { ...span.attributes, error: errorMessage } as object } : {}),
                },
            })
            .catch((err) => this.log.warn(`Failed to persist span end ${span.id}: ${(err as Error).message}`));
    }
}
