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
    RUN_LAUNCHER,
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
}

@Injectable()
@HarnessTool()
export class DelegateToAgentTool implements ToolDefinition<z.infer<typeof schema>, DelegateResult> {
    readonly key = "delegate_to_agent";
    readonly description =
        "Delegate a sub-task to another registered agent (possibly a different model/provider) and get its " +
        "final answer back. Use this to hand off specialized work instead of trying to do everything yourself. " +
        "The delegate runs independently with its own tools and budget — give it a clear, self-contained task " +
        "description, since it cannot see this conversation.";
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

    constructor(@Inject(RUN_LAUNCHER) private readonly launcher: RunLauncher) {}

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
                };
            }

            return {
                ok: true,
                value: { runId, status: result.status, output: result.output, costUsd: result.costUsd, steps: result.steps },
                display: typeof result.output === "string" ? result.output : JSON.stringify(result.output),
            };
        } catch (err) {
            return {
                ok: false,
                error: {
                    code: "NOT_FOUND",
                    message: `Could not delegate to agent "${input.agentKey}": ${(err as Error).message}`,
                    retryable: false,
                },
            };
        }
    }
}
