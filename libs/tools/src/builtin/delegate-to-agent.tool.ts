// The "team of agents" primitive: any agent that lists this in its
// toolKeys can hand a sub-task to another registered agent — possibly on a
// different provider/model/credential — and get its final output back as a
// tool result. The child runs the *full* AgentHarness loop as its own Run
// (own transcript, own budget, own trace), not an inline sub-call — that's
// what makes it debuggable and resumable like everything else in the
// harness, not a special case.

import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import {
    AGENT_REGISTRY,
    RUN_LAUNCHER,
    type AgentRegistry,
    type RunLauncher,
    type ToolContext,
    type ToolDefinition,
    type ToolOutcome,
} from "@harness/core";
import { HarnessTool } from "../tool.decorator";

// Chosen to bound worst-case fan-out (cost and wall-clock) of a runaway
// delegation chain, not because deeper teams are architecturally
// impossible — raise it deliberately if a real workflow needs more.
const MAX_DELEGATION_DEPTH = 3;

const schema = z.object({
    agentKey: z.string().min(1).describe("The `key` of the registered agent to delegate to."),
    version: z.number().int().positive().optional().describe("Specific agent version; omit for the latest."),
    input: z.string().min(1).max(20_000).describe("The task/question to hand to that agent, as plain text."),
});

interface DelegateResult {
    runId: string;
    status: string;
    output: unknown;
    costUsd: number;
    steps: number;
    /**
     * How many delegate_to_agent hops remain before MAX_DELEGATION_DEPTH
     * rejects the next one. Surfaced so an orchestrator can decide not to
     * delegate again *before* burning a call on a delegate that's only
     * going to bounce — the alternative (finding out from the NOT_FOUND-style
     * rejection below) wastes a whole child-run round trip on some agents.
     */
    remainingDelegationDepth: number;
}

@Injectable()
@HarnessTool()
export class DelegateToAgentTool implements ToolDefinition<z.infer<typeof schema>, DelegateResult> {
    readonly key = "delegate_to_agent";
    readonly description =
        "Delegate a sub-task to another registered agent (possibly a different model/provider) and get its " +
        "final answer back. Use this to hand off specialized work instead of trying to do everything yourself. " +
        "The delegate runs independently with its own tools and budget — give it a clear, self-contained task " +
        "description, since it cannot see this conversation. A successful result includes " +
        "remainingDelegationDepth — if it's 0, the agent you just delegated to cannot itself delegate further, " +
        "so don't route another sub-task through it expecting it to hand off again.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        requiresApproval: false,
        timeoutMs: 4 * 60_000,
        maxResultChars: 8_000,
        requiredScopes: [] as const,
        taintsContext: true, // the delegate's output is generated text, not verified fact
        costHintUsd: 0.05,
    };

    constructor(
        @Inject(RUN_LAUNCHER) private readonly launcher: RunLauncher,
        @Inject(AGENT_REGISTRY) private readonly registry: AgentRegistry,
    ) {}

    async execute(input: z.infer<typeof schema>, ctx: ToolContext): Promise<ToolOutcome<DelegateResult>> {
        const depth = await this.launcher.getDelegationDepth(ctx.runId);
        if (depth >= MAX_DELEGATION_DEPTH) {
            return {
                ok: false,
                error: {
                    code: "PERMISSION",
                    message:
                        `Delegation depth limit (${MAX_DELEGATION_DEPTH}) reached — this run is already ` +
                        `${depth} levels deep in a delegation chain. Do not delegate further; either finish ` +
                        `the task directly or return your best partial answer.`,
                    retryable: false,
                },
            };
        }

        try {
            const { runId, result } = await this.launcher.launch({
                tenantId: ctx.principal.tenantId,
                agentKey: input.agentKey,
                version: input.version,
                input: input.input,
                principal: ctx.principal,
                delegatedFromRunId: ctx.runId,
                delegationDepth: depth + 1,
                signal: ctx.signal,
            });

            if (result.status !== "COMPLETED") {
                return {
                    ok: false,
                    error: {
                        code: "UPSTREAM",
                        message:
                            `Agent "${input.agentKey}" did not complete (status: ${result.status})` +
                            (result.error ? `: ${result.error.message}` : "") +
                            `. Sub-run id: ${runId}.`,
                        retryable: result.status === "BUDGET_EXCEEDED" || result.status === "STALLED",
                    },
                    // Even a failed/cancelled child may have spent money before
                    // stopping — still counts against the delegating run's budget.
                    costUsd: result.costUsd,
                };
            }

            return {
                ok: true,
                value: {
                    runId,
                    status: result.status,
                    output: result.output,
                    costUsd: result.costUsd,
                    steps: result.steps,
                    remainingDelegationDepth: MAX_DELEGATION_DEPTH - (depth + 1),
                },
                display: typeof result.output === "string" ? result.output : JSON.stringify(result.output),
                costUsd: result.costUsd,
            };
        } catch (err) {
            return {
                ok: false,
                error: {
                    code: "NOT_FOUND",
                    message: await this.notFoundMessage(input.agentKey, ctx, err as Error),
                    retryable: false,
                },
            };
        }
    }

    /**
     * Mirrors the "unknown tool" error in ToolDispatcher.execute(), which
     * lists the agent's real toolKeys instead of just saying "not found" —
     * a hallucinated/typo'd agentKey should be just as self-correctable as a
     * hallucinated tool name.
     */
    private async notFoundMessage(agentKey: string, ctx: ToolContext, err: Error): Promise<string> {
        const available = await this.registry.listAgents(ctx.principal.tenantId);
        const keys = available.filter((a) => a.key !== ctx.agentKey).map((a) => a.key);
        const hint = keys.length > 0 ? ` Available agents: ${keys.join(", ")}.` : " No other agents are registered.";
        return `Could not delegate to agent "${agentKey}": ${err.message}.${hint}`;
    }
}
