// §6.3 of the design.

import { Inject, Injectable, Logger } from "@nestjs/common";
import { ApprovalRequiredSignal, ClarificationRequiredSignal, RunCancelledError, serializeError } from "../domain/errors";
import type { ToolUseBlock } from "../domain/message.types";
import type { RunContext } from "../ports/harness.interface";
import type { ToolOutcome, ToolRegistryPort } from "../ports/tool.interface";
import type { ToolCallRepository } from "../ports/tool-call-repository.interface";
import type { TraceRecorder, Span } from "../ports/trace-recorder.interface";
import type {
    ApprovalService,
    ArtifactStore,
    ClarificationService,
    PendingToolCall,
} from "../ports/support.interface";
import {
    APPROVAL_SERVICE,
    ARTIFACT_STORE,
    CLARIFICATION_SERVICE,
    TOOL_CALL_REPO,
    TOOL_REGISTRY,
    TRACE_RECORDER,
} from "../ports/tokens";
import { mapErrorStatus, redact, sanitizeForModel, type DispatchResult } from "./utils";

export type { DispatchResult } from "./utils";

@Injectable()
export class ToolDispatcher {
    private readonly log = new Logger(ToolDispatcher.name);

    constructor(
        @Inject(TOOL_REGISTRY) private readonly registry: ToolRegistryPort,
        @Inject(TOOL_CALL_REPO) private readonly repo: ToolCallRepository,
        @Inject(TRACE_RECORDER) private readonly trace: TraceRecorder,
        @Inject(APPROVAL_SERVICE) private readonly approvals: ApprovalService,
        @Inject(CLARIFICATION_SERVICE) private readonly clarifications: ClarificationService,
        @Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore,
    ) {}

    async dispatch(
        ctx: RunContext,
        toolUses: ToolUseBlock[],
        messageId: string,
    ): Promise<DispatchResult[]> {
        // Don't silently drop calls — every tool_use MUST get a tool_result.
        // Calls within the limit are executed normally below; only the
        // overflow tail is short-circuited with a synthetic error result.
        const limit = ctx.agent.limits.maxToolCallsPerStep;
        const runnable = toolUses.slice(0, limit);
        const overflow = toolUses.slice(limit);

        await this.repo.createMany(
            runnable.map((u) => ({
                id: u.id,
                runId: ctx.runId,
                messageId,
                stepIndex: ctx.stepIndex,
                toolKey: u.name,
                args: u.input,
            })),
        );

        // Concurrency-capped fan-out. One call failing internally must not
        // orphan its siblings — dispatchOne never throws (see `execute`).
        const settled = await mapWithConcurrency(runnable, 4, (u) =>
            this.dispatchOne(ctx, {
                id: u.id,
                toolKey: u.name,
                args: u.input,
                stepIndex: ctx.stepIndex,
            }),
        );

        if (overflow.length) {
            settled.push(
                ...overflow.map((u) => ({
                    toolCallId: u.id,
                    toolKey: u.name,
                    outcome: {
                        ok: false as const,
                        error: {
                            code: "VALIDATION" as const,
                            message:
                                `Too many parallel tool calls (limit ${limit}). ` +
                                `This call was not executed — issue it in a later turn.`,
                            retryable: true,
                        },
                    },
                })),
            );
        }

        // Clarification/approval signals bubble up only after all siblings have settled.
        const clarification = settled.find((r) => r.awaitingInput);
        if (clarification) {
            throw new ClarificationRequiredSignal(clarification.toolCallId, clarification.awaitingInput!.clarificationId);
        }
        const pending = settled.find((r) => r.suspend);
        if (pending) {
            throw new ApprovalRequiredSignal(pending.toolCallId, pending.suspend!.approvalId);
        }

        return settled;
    }

    async dispatchOne(ctx: RunContext, call: PendingToolCall): Promise<DispatchResult> {
        return this.trace.span(
            {
                runId: ctx.runId,
                name: `tool.${call.toolKey}`,
                kind: "tool_call",
                attributes: { toolCallId: call.id, args: redact(call.args) },
            },
            async () => {
                const started = Date.now();
                await this.repo.markRunning(ctx.runId, call.id, started);

                const outcome = await this.execute(ctx, call);

                // Pausing for user input: the ToolCall row stays RUNNING —
                // nothing completes it until POST /v1/runs/:id/answer arrives
                // and AgentHarness.resume() finishes it with the real answer.
                if (outcome.awaitingInput) {
                    return { toolCallId: call.id, toolKey: call.toolKey, outcome, awaitingInput: outcome.awaitingInput };
                }

                const { stored, artifactRef } = await this.persistResult(call.id, outcome);
                await this.repo.complete(ctx.runId, call.id, {
                    status: outcome.ok ? "SUCCEEDED" : mapErrorStatus(outcome.error.code),
                    result: outcome.ok ? stored : null,
                    error: outcome.ok ? null : outcome.error,
                    durationMs: Date.now() - started,
                    artifactRef,
                });

                const final = ctx.policy.onToolResult
                    ? await ctx.policy.onToolResult(
                          ctx,
                          { id: call.id, toolKey: call.toolKey, args: call.args },
                          outcome,
                      )
                    : outcome;

                return { toolCallId: call.id, outcome: final, toolKey: call.toolKey };
            },
        );
    }

    /** All recovery layers live here: unknown tool, authz, schema, pause-for-input, approval, bounded execution. */
    private async execute(
        ctx: RunContext,
        call: PendingToolCall,
    ): Promise<ToolOutcome & { awaitingInput?: { clarificationId: string } }> {
        // Layer 1 — unknown tool. Hallucinated names are common; give the model the real list.
        const tool = this.registry.tryGet(call.toolKey);
        if (!tool || !ctx.agent.toolKeys.includes(call.toolKey)) {
            return {
                ok: false,
                error: {
                    code: "NOT_FOUND",
                    message: `Unknown tool "${call.toolKey}". Available tools: ${ctx.agent.toolKeys.join(", ")}.`,
                    retryable: true,
                },
            };
        }

        // Layer 2 — authorisation. Deny by default; never trust the model's framing.
        const missing = tool.annotations.requiredScopes.filter(
            (s) => !ctx.principal.scopes.includes(s),
        );
        if (missing.length) {
            return {
                ok: false,
                error: {
                    code: "PERMISSION",
                    message:
                        `Not permitted. This action requires: ${missing.join(", ")}. ` +
                        `Do not retry; choose a different approach or ask the user.`,
                    retryable: false,
                },
            };
        }

        // Layer 3 — schema validation. The single most common failure mode.
        const parsed = tool.schema.safeParse(call.args);
        if (!parsed.success) {
            return {
                ok: false,
                error: {
                    code: "VALIDATION",
                    message:
                        `Invalid arguments for "${call.toolKey}":\n` +
                        formatZodIssues(parsed.error) +
                        `\nExpected schema:\n${JSON.stringify(this.registry.jsonSchemaFor(call.toolKey), null, 2)}`,
                    retryable: true,
                    details: parsed.error.flatten(),
                },
            };
        }

        // Layer 3.5 — pause for user input. `ask_user` (and any other tool
        // declaring `pausesForInput`) never actually runs its own `execute()`
        // — the dispatcher intercepts here, persists the question, and lets
        // `dispatch()` throw ClarificationRequiredSignal once siblings settle.
        if (tool.annotations.pausesForInput) {
            const args = parsed.data as { question: string; options?: string[]; allowFreeText?: boolean };
            const pending = await this.clarifications.request(ctx, call, {
                question: args.question,
                options: args.options,
                allowFreeText: args.allowFreeText ?? !(args.options && args.options.length > 0),
            });
            return {
                ok: false,
                error: { code: "ABORTED", message: "Awaiting user input", retryable: false },
                awaitingInput: { clarificationId: pending.id },
            };
        }

        // Layer 4 — human approval gate for destructive actions.
        if (tool.annotations.requiresApproval) {
            const decision = await this.approvals.checkOrRequest(ctx, call);
            if (decision.state === "pending") {
                return {
                    ok: false,
                    error: { code: "ABORTED", message: "Awaiting approval", retryable: false },
                };
            }
            if (decision.state === "rejected") {
                return {
                    ok: false,
                    error: {
                        code: "PERMISSION",
                        message: `A human rejected this action. Reason: ${decision.reason ?? "none given"}. Do not retry it.`,
                        retryable: false,
                    },
                };
            }
        }

        // Layer 5 — bounded execution. Timeout + cancellation, never an unbounded await.
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), tool.annotations.timeoutMs);
        const signal = anySignal([ctx.signal, timeout.signal]);

        try {
            return await tool.execute(parsed.data, this.buildToolContext(ctx, call, signal));
        } catch (err) {
            // A tool that throws is a bug in the tool, not in the agent.
            // Convert to a result so the loop stays alive, but log it loudly.
            if (timeout.signal.aborted) {
                return {
                    ok: false,
                    error: {
                        code: "TIMEOUT",
                        message: `"${call.toolKey}" exceeded ${tool.annotations.timeoutMs}ms and was cancelled. Consider a narrower request.`,
                        retryable: true,
                    },
                };
            }
            if (ctx.signal.aborted) {
                throw new RunCancelledError("Run cancelled during tool execution");
            }

            this.log.error(`Tool "${call.toolKey}" threw`, err as Error);
            return {
                ok: false,
                error: {
                    code: "INTERNAL",
                    message: `"${call.toolKey}" failed: ${sanitizeForModel(err)}`,
                    retryable: true,
                    details: serializeError(err),
                },
            };
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Large tool outputs are the #1 silent killer of agent runs: one unbounded
     * result blows the context window and every subsequent call gets more
     * expensive. Store in full, feed the model a bounded head + a retrievable handle.
     */
    private async persistResult(
        callId: string,
        outcome: ToolOutcome,
    ): Promise<{ stored: unknown; artifactRef?: string }> {
        if (!outcome.ok) return { stored: null };

        const serialized = JSON.stringify(outcome.value);
        const limit = 8_000;
        if (serialized.length <= limit) return { stored: outcome.value };

        const artifactRef = await this.artifacts.put(`tool-results/${callId}.json`, serialized);
        (outcome as { value: unknown }).value = {
            _truncated: true,
            _originalBytes: serialized.length,
            _artifactRef: artifactRef,
            _hint:
                `Output truncated. Use the "fetch_artifact" tool with ref "${artifactRef}" to read more, ` +
                `or re-run with a narrower query.`,
            preview: serialized.slice(0, limit),
        };
        return { stored: outcome.value, artifactRef };
    }

    private buildToolContext(ctx: RunContext, call: PendingToolCall, signal: AbortSignal) {
        return {
            runId: ctx.runId,
            stepIndex: ctx.stepIndex,
            toolCallId: call.id,
            agentKey: ctx.agent.key,
            principal: ctx.principal,
            signal,
            logger: new Logger(`Tool:${call.toolKey}`),
            secrets: this.registry.secretsFor(ctx.tenantId, call.toolKey),
            emit: (e: { message: string; data?: Record<string, unknown> }) =>
                this.trace.event({ runId: ctx.runId } as Span, "tool_progress", {
                    message: e.message,
                    ...e.data,
                }),
        };
    }
}

/** Small, dependency-free concurrency limiter. */
async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> {
    const out = new Array<R>(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const i = cursor++;
            out[i] = await fn(items[i]);
        }
    });
    await Promise.all(workers);
    return out;
}

function anySignal(signals: AbortSignal[]): AbortSignal {
    if (typeof (AbortSignal as unknown as { any?: unknown }).any === "function") {
        return (AbortSignal as unknown as { any(s: AbortSignal[]): AbortSignal }).any(signals);
    }
    const controller = new AbortController();
    for (const s of signals) {
        if (s.aborted) {
            controller.abort(s.reason);
            break;
        }
        s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
    }
    return controller.signal;
}

function formatZodIssues(error: { issues: Array<{ path: (string | number)[]; message: string }> }): string {
    return error.issues
        .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("\n");
}
