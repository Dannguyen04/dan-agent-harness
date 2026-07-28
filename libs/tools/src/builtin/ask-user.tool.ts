// Lets an agent pause its run and ask the end user a clarifying question,
// optionally with a fixed set of options. The ToolDispatcher intercepts this
// tool before `execute()` ever runs (see tool-dispatcher.ts's "Layer 3.5",
// gated on `annotations.pausesForInput`) — it persists a Clarification row
// and suspends the run (AWAITING_INPUT) instead. `execute()` below is
// unreachable in normal operation; it only guards against a future bug where
// the dispatcher's pause check is bypassed.

import { Injectable } from "@nestjs/common";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolOutcome } from "@harness/core";
import { HarnessTool } from "../tool.decorator";

const schema = z.object({
    question: z.string().min(1).max(2000).describe("The clarifying question to ask the end user."),
    options: z
        .array(z.string().min(1).max(200))
        .min(2)
        .max(6)
        .optional()
        .describe("A short list of choices to present as buttons, if the answer is enumerable."),
    allowFreeText: z
        .boolean()
        .default(true)
        .describe("Whether a free-text answer is also accepted alongside/instead of the options."),
});

@Injectable()
@HarnessTool()
export class AskUserTool implements ToolDefinition<z.infer<typeof schema>, { answer: string }> {
    readonly key = "ask_user";
    readonly description =
        "Pause the run and ask the end user a clarifying question. Pass `options` when the " +
        "answer is a small enumerable set of choices (renders as buttons); omit it for an open " +
        "question (renders as a text box). Use this instead of writing the question as plain " +
        "text output — the run suspends until the user actually answers, and your next turn " +
        "receives that answer as this tool's result.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        requiresApproval: false,
        pausesForInput: true,
        timeoutMs: 0,
        maxResultChars: 2_000,
        requiredScopes: [] as const,
        taintsContext: false,
        costHintUsd: 0,
    };

    async execute(_input: z.infer<typeof schema>, _ctx: ToolContext): Promise<ToolOutcome<{ answer: string }>> {
        throw new Error(
            "ask_user.execute() should never run — ToolDispatcher intercepts tools with " +
                "annotations.pausesForInput before calling execute().",
        );
    }
}
