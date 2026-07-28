import type { AgentDefinition } from "../domain/agent.types";
import type { ContentBlock } from "../domain/message.types";
import type { Principal, RunResult, RunStatus } from "../domain/run.types";
import type { TokenUsage } from "./llm-provider.interface";

export interface LoadedRun {
    id: string;
    tenantId: string;
    agent: AgentDefinition;
    principal: Principal;
    stepIndex: number;
    totalCostUsd: number;
    tokensIn: number;
    tokensOut: number;
    consecutiveToolErrors: number;
    startedAt: Date | null;
    /** Cumulative ms already excluded from wall-clock budget by past suspend/resume cycles. */
    suspendedMs: number;
}

export interface UnresolvedToolCall {
    id: string;
    toolKey: string;
    args: unknown;
    status: string;
}

export interface RunRepository {
    loadWithAgent(runId: string): Promise<LoadedRun>;
    markRunning(runId: string, now: number): Promise<void>;
    finalize(runId: string, result: RunResult): Promise<void>;
    advanceCursor(runId: string, seq: number, stepIndex: number): Promise<void>;
    incrementUsage(runId: string, usage: TokenUsage, costUsd: number): Promise<void>;
    updateErrorStreak(runId: string, count: number): Promise<void>;
    findUnresolvedToolCalls(runId: string): Promise<UnresolvedToolCall[]>;
    suspend(runId: string, status: RunStatus, data: Record<string, unknown>, now: number): Promise<void>;
    /**
     * Closes out the current suspension: reads how long the run has been
     * suspended since `suspend()` last stamped it, folds that gap into the
     * persisted cumulative `suspendedMs`, clears the stamp, and returns the
     * gap so the caller can apply it to its in-memory RunContext too.
     */
    resumeFromSuspension(runId: string, now: number): Promise<number>;
    lastAssistantBlocks(runId: string): Promise<ContentBlock[]>;
    /**
     * Tool-use blocks from the most recent assistant turns, oldest first,
     * capped at `take`. Used by the LoopDetector to rebuild its sliding
     * window on resume without the core layer touching Prisma directly.
     */
    recentToolUseBlocks(runId: string, take: number): Promise<ContentBlock[]>;
}
