// §3.3 of the design.
//
// 95% of agents supply zero hooks — they're pure config. The 5% that need
// real behaviour implement only the one or two methods they care about.
// No base class, no super() calls, no template-method inheritance chain.

import type { ContentBlock } from "./message.types";
import type { LlmRequest, LlmResponse } from "../ports/llm-provider.interface";
import type { ToolOutcome } from "../ports/tool.interface";
import type { RunContext } from "../ports/harness.interface";

export interface ToolInvocation {
    readonly id: string;
    readonly toolKey: string;
    readonly args: unknown;
}

export interface AgentPolicy {
    readonly key: string;

    /** Inject dynamic context (user profile, date, retrieved docs) into the system prompt. */
    buildSystemPrompt?(ctx: RunContext, base: string): Promise<string>;

    /** Last chance to mutate the outbound request. Guardrails, prompt injection, few-shots. */
    onBeforeModelCall?(ctx: RunContext, req: LlmRequest): Promise<LlmRequest>;

    /** Inspect/annotate the model response. Cannot mutate history. */
    onAfterModelCall?(ctx: RunContext, res: LlmResponse): Promise<void>;

    /** Post-process a tool result before it enters context (redaction, reshaping). */
    onToolResult?(
        ctx: RunContext,
        call: ToolInvocation,
        result: ToolOutcome,
    ): Promise<ToolOutcome>;

    /** Custom termination beyond stop_reason (e.g. "stop once `submit` was called"). */
    shouldContinue?(ctx: RunContext): Promise<boolean>;

    /** Parse/validate the final answer against `outputSchema`. */
    parseFinalOutput?(blocks: readonly ContentBlock[]): Promise<unknown>;
}

/** The zero-hook default — pure config, no behavioural overrides. */
export class DefaultAgentPolicy implements AgentPolicy {
    constructor(readonly key: string) {}
}
