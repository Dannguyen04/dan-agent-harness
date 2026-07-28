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
    /** Set when this run is a user-initiated "hỏi thêm" follow-up on another run's result. */
    readonly followUpFromRunId?: string;
    /**
     * The caller's own abort signal, if this launch is happening from inside
     * another run's tool call (delegate_to_agent). When it aborts — the
     * parent was cancelled, or the tool call's own timeout fired — the child
     * run is aborted too, instead of being left running orphaned after the
     * parent has already returned an error to its caller.
     */
    readonly signal?: AbortSignal;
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
    /**
     * Aborts an in-flight run's execution loop (see AgentHarness.loop's
     * `ctx.signal.throwIfAborted()`). Cross-process: the run's actual
     * execution loop is very often not running in the same process as the
     * caller (see PrismaRunLauncher — apps/worker executes most runs, not
     * apps/api), so this is best-effort delivery of a cancel signal, not a
     * synchronous confirmation the loop has stopped. Returns false only if
     * the signal couldn't be delivered at all (e.g. the message bus is
     * unreachable).
     */
    cancel(runId: string): Promise<boolean>;
}
