// Backs both `POST /v1/runs` and the `delegate_to_agent` tool (a "team of
// agents" is just one agent's run launching another agent's run as a
// bounded sub-task). One implementation, two callers — see
// libs/persistence/src/run-launcher.service.ts.

import type { Principal, RunResult } from "../domain/run.types";

export interface LaunchRunInput {
    readonly tenantId: string;
    readonly agentKey: string;
    readonly version?: number;
    readonly input: string;
    readonly principal: Principal;
    /** Set when this run is a delegation target, not a top-level request. */
    readonly delegatedFromRunId?: string;
    readonly delegationDepth?: number;
}

export interface LaunchedRun {
    readonly runId: string;
    readonly result: RunResult;
}

export interface RunLauncher {
    launch(input: LaunchRunInput): Promise<LaunchedRun>;
    /** Fire-and-forget: resolves once the Run row exists, before the model
     * is called. The caller polls for status instead of blocking. */
    launchAsync(input: LaunchRunInput): Promise<{ runId: string }>;
    /** How deep in a delegation chain the given run sits (0 = top-level). */
    getDelegationDepth(runId: string): Promise<number>;
    /** Fire-and-forget: resumes a run suspended in AWAITING_INPUT with the user's answer. */
    resume(runId: string, toolCallId: string, answer: string): Promise<void>;
}
