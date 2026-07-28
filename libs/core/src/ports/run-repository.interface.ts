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
    suspend(runId: string, status: RunStatus, data: Record<string, unknown>): Promise<void>;
    lastAssistantBlocks(runId: string): Promise<ContentBlock[]>;
    /**
     * Tool-use blocks from the most recent assistant turns, oldest first,
     * capped at `take`. Used by the LoopDetector to rebuild its sliding
     * window on resume without the core layer touching Prisma directly.
     */
    recentToolUseBlocks(runId: string, take: number): Promise<ContentBlock[]>;
}
