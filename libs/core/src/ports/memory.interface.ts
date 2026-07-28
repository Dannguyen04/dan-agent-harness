// §3.5 of the design.

import type { AgentMessage, DraftMessage } from "../domain/message.types";
import type { MemoryPolicy } from "../domain/agent.types";
import type { RunContext } from "./harness.interface";

export interface TokenBudget {
    contextWindow: number;
    reserveForOutput: number;
    reserveForSystem: number;
    readonly available: number;
}

export type MemoryKind = "fact" | "preference" | "episode" | "artifact" | "scratchpad";

export interface RecallQuery {
    scope: string; // tenant / user / session partition
    query: string;
    topK: number;
    minScore: number;
    kinds?: MemoryKind[];
}

export interface MemoryHit {
    id: string;
    content: string;
    kind: MemoryKind;
    importance: number;
    score: number;
}

export interface MemoryWrite {
    tenantId: string;
    scope: string;
    kind: MemoryKind;
    content: string;
    importance: number;
    sourceRunId?: string;
    metadata?: Record<string, unknown>;
}

export interface CompiledContext {
    system: string;
    messages: AgentMessage[];
    estimatedTokens: number;
    droppedMessageIds: string[]; // for the trace — show what the model could NOT see
    summaryApplied: boolean;
}

export interface MemoryManager {
    loadWorkingSet(ctx: RunContext, budget: TokenBudget): Promise<CompiledContext>;
    append(ctx: RunContext, messages: DraftMessage[]): Promise<AgentMessage[]>;
    recall(q: RecallQuery): Promise<MemoryHit[]>;
    write(items: MemoryWrite[]): Promise<void>;
    compact(ctx: RunContext, policy: MemoryPolicy): Promise<void>;
}
