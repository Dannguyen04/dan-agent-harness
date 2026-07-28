import type { LlmResponse } from "./llm-provider.interface";
import type { RunContext } from "./harness.interface";

export interface SpanInit {
    runId: string;
    parentId?: string;
    name: string;
    kind: "run" | "step" | "llm_call" | "tool_call" | "memory";
    attributes?: Record<string, unknown>;
}

export interface Span {
    id: string;
    runId: string;
    parentId?: string;
    name: string;
    kind: string;
    status: "ok" | "error";
    attributes: Record<string, unknown>;
    startedAt: Date;
}

export interface TraceRecorder {
    span<T>(init: SpanInit, fn: (span: Span) => Promise<T>): Promise<T>;
    event(span: Span | { runId: string }, name: string, data?: Record<string, unknown>): void;
    recordUsage(ctx: RunContext, span: Span, res: LlmResponse): Promise<number>;
}
