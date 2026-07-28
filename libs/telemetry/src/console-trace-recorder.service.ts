// Phase 1 stand-in for §8.1's TraceRecorder. Spans and UsageEvents are not
// yet persisted to Postgres — that's the observability phase (Span,
// UsageEvent tables + trace waterfall UI). This still satisfies the full
// TraceRecorder contract so AgentHarness never needs to change when the
// Phase 3 implementation (spans -> Postgres + OTel) replaces it — only the
// DI binding for TRACE_RECORDER changes.

import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import type { LlmResponse, RunContext, Span, SpanInit, TraceRecorder } from "@harness/core";
import { CostCalculator } from "./cost-calculator.service";

@Injectable()
export class ConsoleTraceRecorder implements TraceRecorder {
    private readonly log = new Logger("Trace");

    constructor(private readonly costs: CostCalculator) {}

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

        const t0 = performance.now();
        try {
            const result = await fn(span);
            this.log.debug(`${init.kind}:${init.name} ok (${(performance.now() - t0).toFixed(0)}ms) [run ${init.runId}]`);
            return result;
        } catch (err) {
            this.log.warn(
                `${init.kind}:${init.name} error (${(performance.now() - t0).toFixed(0)}ms) [run ${init.runId}]: ${(err as Error).message}`,
            );
            throw err;
        }
    }

    event(span: Span | { runId: string }, name: string, data?: Record<string, unknown>): void {
        this.log.debug(`event:${name} [run ${span.runId}] ${data ? JSON.stringify(data) : ""}`);
    }

    async recordUsage(ctx: RunContext, _span: Span, res: LlmResponse): Promise<number> {
        const { costUsd } = await this.costs.price(ctx.agent.model.provider, res.model, res.usage);
        this.log.log(
            `usage [run ${ctx.runId}] model=${res.model} in=${res.usage.inputTokens} out=${res.usage.outputTokens} ` +
                `cacheRead=${res.usage.cacheReadTokens} cacheWrite=${res.usage.cacheWriteTokens} cost=$${costUsd.toFixed(6)}`,
        );
        return costUsd.toNumber();
    }
}
