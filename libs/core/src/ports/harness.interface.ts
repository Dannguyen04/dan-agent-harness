// §3.7 of the design.

import type { AgentDefinition } from "../domain/agent.types";
import type { Principal, RunResult } from "../domain/run.types";
import type { AgentPolicy } from "../domain/agent-policy.interface";

export interface RunContext {
    readonly runId: string;
    readonly tenantId: string;
    readonly agent: AgentDefinition;
    readonly policy: AgentPolicy;
    readonly principal: Principal;
    readonly signal: AbortSignal;

    // mutable per-run accumulators (owned by the context, never by the harness)
    stepIndex: number;
    costUsd: number;
    tokensIn: number;
    tokensOut: number;
    consecutiveToolErrors: number;
    /** Cumulative ms spent AWAITING_INPUT/AWAITING_APPROVAL — excluded from wall-clock budget. */
    suspendedMs: number;
    readonly startedAt: number;
    readonly recentCallFingerprints: string[];
}

export interface HarnessPort {
    execute(runId: string, signal: AbortSignal): Promise<RunResult>;
    /** Resumes a run suspended in AWAITING_INPUT after `ask_user`'s question was answered. */
    resume(runId: string, toolCallId: string, answer: string, signal: AbortSignal): Promise<RunResult>;
}

export type { RunResult };
