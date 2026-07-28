// §6.2 of the design — the orchestrator.
//
// Stateless orchestrator. One singleton serves every concurrent run; all
// mutable state lives in the RunContext passed through the call stack.

import { Inject, Injectable, Logger } from "@nestjs/common";
import {
    ApprovalRequiredSignal,
    BudgetExceededError,
    ClarificationRequiredSignal,
    ContextOverflowError,
    LoopStalledError,
    ProviderTransientError,
    RunCancelledError,
    serializeError,
} from "../domain/errors";
import { isText, isToolUse } from "../domain/message.types";
import type { ContentBlock, ToolUseBlock } from "../domain/message.types";
import type { MemoryPolicy } from "../domain/agent.types";
import type { RunResult, RunStatus } from "../domain/run.types";
import type { RunContext } from "../ports/harness.interface";
import type { HarnessPort } from "../ports/harness.interface";
import type { LlmProviderFactory, LlmRequest, LlmResponse, SystemBlock } from "../ports/llm-provider.interface";
import type { MemoryManager } from "../ports/memory.interface";
import type { RunRepository } from "../ports/run-repository.interface";
import type { ToolOutcome, ToolRegistryPort } from "../ports/tool.interface";
import type { ToolCallRepository } from "../ports/tool-call-repository.interface";
import type { TraceRecorder, Span } from "../ports/trace-recorder.interface";
import type { Clock, PolicyResolver } from "../ports/support.interface";
import {
    CLOCK,
    LLM_PROVIDER_FACTORY,
    MEMORY_MANAGER,
    POLICY_RESOLVER,
    RUN_REPOSITORY,
    TOOL_CALL_REPO,
    TOOL_REGISTRY,
    TRACE_RECORDER,
} from "../ports/tokens";
import { BudgetGuard } from "./budget-guard";
import { LoopDetector } from "./loop-detector";
import { ToolDispatcher, type DispatchResult } from "./tool-dispatcher";
import { withRetry } from "./retry";
import { toToolResultBlock } from "./utils";

type StepOutcome = { kind: "final"; output: unknown } | { kind: "continue" };

@Injectable()
export class AgentHarness implements HarnessPort {
    private readonly log = new Logger(AgentHarness.name);

    constructor(
        @Inject(RUN_REPOSITORY) private readonly runs: RunRepository,
        @Inject(MEMORY_MANAGER) private readonly memory: MemoryManager,
        @Inject(TOOL_REGISTRY) private readonly tools: ToolRegistryPort,
        @Inject(LLM_PROVIDER_FACTORY) private readonly providers: LlmProviderFactory,
        @Inject(TRACE_RECORDER) private readonly trace: TraceRecorder,
        @Inject(POLICY_RESOLVER) private readonly policies: PolicyResolver,
        @Inject(CLOCK) private readonly clock: Clock,
        @Inject(TOOL_CALL_REPO) private readonly toolCalls: ToolCallRepository,
        private readonly dispatcher: ToolDispatcher,
        private readonly budget: BudgetGuard,
        private readonly loopDetector: LoopDetector,
    ) {}

    async execute(runId: string, signal: AbortSignal): Promise<RunResult> {
        const ctx = await this.hydrate(runId, signal);

        return this.trace.span(
            {
                runId,
                name: "run",
                kind: "run",
                attributes: { agent: ctx.agent.key, version: ctx.agent.version },
            },
            async () => {
                try {
                    await this.runs.markRunning(runId, this.clock.now());
                    const result = await this.loop(ctx);
                    await this.runs.finalize(runId, result);
                    return result;
                } catch (err) {
                    return this.handleTerminal(ctx, err);
                }
            },
        );
    }

    /**
     * Resumes a run suspended in AWAITING_INPUT: completes the dangling
     * `ask_user` ToolCall with the user's answer, appends the matching
     * tool_result message, then re-enters the normal loop exactly where it
     * left off — the agent sees the answer on its next model call as if the
     * tool had returned it directly.
     */
    async resume(runId: string, toolCallId: string, answer: string, signal: AbortSignal): Promise<RunResult> {
        const ctx = await this.hydrate(runId, signal);
        // Fold however long this run just sat AWAITING_INPUT into the
        // excluded time BEFORE the loop's first budget check — otherwise a
        // human who took their time answering comes back to an instant
        // BUDGET_EXCEEDED for a clock that was never actually theirs.
        ctx.suspendedMs += await this.runs.resumeFromSuspension(runId, this.clock.now());

        return this.trace.span({ runId, name: "run.resume", kind: "run" }, async () => {
            try {
                const outcome: ToolOutcome = { ok: true, value: { answer } };
                await this.toolCalls.complete(runId, toolCallId, {
                    status: "SUCCEEDED",
                    result: outcome.value,
                    error: null,
                    durationMs: 0,
                });
                const [msg] = await this.memory.append(ctx, [
                    { role: "user", blocks: [toToolResultBlock({ toolCallId, toolKey: "ask_user", outcome })] },
                ]);
                await this.runs.advanceCursor(runId, msg.seq, ctx.stepIndex);
                await this.runs.markRunning(runId, this.clock.now());

                const result = await this.loop(ctx);
                await this.runs.finalize(runId, result);
                return result;
            } catch (err) {
                return this.handleTerminal(ctx, err);
            }
        });
    }

    // ── main loop ────────────────────────────────────────────────────────

    private async loop(ctx: RunContext): Promise<RunResult> {
        // Crash recovery: finish any tool calls that were dispatched but never resolved.
        await this.recoverOrphanedToolCalls(ctx);

        while (true) {
            ctx.signal.throwIfAborted();
            this.budget.assertWithinLimits(ctx); // steps · cost · wall-clock

            if (ctx.policy.shouldContinue && !(await ctx.policy.shouldContinue(ctx))) {
                return this.finish(ctx, "COMPLETED", await this.readFinalOutput(ctx));
            }

            const step = await this.runStep(ctx);

            if (step.kind === "final") {
                return this.finish(ctx, "COMPLETED", step.output);
            }
            // step.kind === 'continue' → tool results are persisted; iterate.
            ctx.stepIndex += 1;
        }
    }

    /** One full turn: compile context → call model → dispatch tools. */
    private async runStep(ctx: RunContext): Promise<StepOutcome> {
        return this.trace.span(
            { runId: ctx.runId, name: `step.${ctx.stepIndex}`, kind: "step" },
            async () => {
                // 1 ── Assemble the context window.
                const budget = this.budget.tokenBudget(ctx);
                const compiled = await this.memory.loadWorkingSet(ctx, budget);

                // 2 ── Build the request, let the policy have the last word.
                let request: LlmRequest = {
                    model: ctx.agent.model.model,
                    system: await this.resolveSystem(ctx, compiled.system),
                    messages: compiled.messages,
                    tools: this.tools.describeForModel(ctx.agent.toolKeys),
                    maxTokens: ctx.agent.model.maxOutputTokens,
                    temperature: ctx.agent.model.temperature,
                    stopSequences: ctx.agent.model.stopSequences,
                    signal: ctx.signal,
                };
                if (ctx.policy.onBeforeModelCall) {
                    request = await ctx.policy.onBeforeModelCall(ctx, request);
                }

                // 3 ── Call the model (retry + compaction fallback inside).
                const response = await this.callModel(ctx, request);
                await ctx.policy.onAfterModelCall?.(ctx, response);

                // 4 ── Persist the assistant turn BEFORE running any tool.
                //      Ordering matters: if we crash mid-tool, replay finds the tool_use
                //      blocks and reconciles instead of re-asking the model.
                const [assistantMsg] = await this.memory.append(ctx, [
                    { role: "assistant", blocks: response.blocks },
                ]);
                await this.runs.advanceCursor(ctx.runId, assistantMsg.seq, ctx.stepIndex);

                // 5 ── Terminal?
                const toolUses = response.blocks.filter(isToolUse) as ToolUseBlock[];
                if (response.stopReason !== "tool_use" || toolUses.length === 0) {
                    if (response.stopReason === "max_tokens") {
                        this.log.warn(`Truncated by max_tokens — output may be partial (run ${ctx.runId})`);
                    }
                    return { kind: "final", output: await this.readFinalOutput(ctx, response.blocks) };
                }

                // 6 ── Guard against degenerate repetition before spending money on tools.
                this.loopDetector.assertProgress(ctx, toolUses);

                // 7 ── Dispatch tools concurrently; every call yields exactly one tool_result.
                const results = await this.dispatcher.dispatch(ctx, toolUses, assistantMsg.id);

                await this.rollUpToolCost(ctx, results);
                await this.updateErrorStreak(ctx, results);

                const [toolMsg] = await this.memory.append(ctx, [
                    { role: "user", blocks: results.map(toToolResultBlock) },
                ]);
                await this.runs.advanceCursor(ctx.runId, toolMsg.seq, ctx.stepIndex);

                // 8 ── Compact opportunistically, outside the critical path of the next call.
                await this.memory.compact(ctx, ctx.agent.memory);

                return { kind: "continue" };
            },
        );
    }

    // ── model invocation with layered recovery ───────────────────────────

    private async callModel(ctx: RunContext, req: LlmRequest): Promise<LlmResponse> {
        const provider = await this.providers.for(
            ctx.agent.model.provider,
            ctx.tenantId,
            ctx.agent.credentialRef,
        );

        return this.trace.span(
            { runId: ctx.runId, name: "llm_call", kind: "llm_call", attributes: { model: req.model } },
            async (span) => {
                const response = await withRetry(() => provider.complete(req), {
                    maxAttempts: 5,
                    baseDelayMs: 500,
                    maxDelayMs: 30_000,
                    signal: ctx.signal,
                    isRetryable: (e) => e instanceof ProviderTransientError,
                    retryAfter: (e) => (e as ProviderTransientError).retryAfterMs,
                    onRetry: (attempt, err) =>
                        this.trace.event(span, "llm_retry", { attempt, error: String(err) }),

                    // Context overflow is retryable *only after* we shrink the prompt.
                    recover: async (err) => {
                        if (!(err instanceof ContextOverflowError)) return null;
                        await this.memory.compact(ctx, {
                            ...ctx.agent.memory,
                            aggressive: true,
                        } as MemoryPolicy);
                        const shrunk = await this.memory.loadWorkingSet(ctx, this.budget.tokenBudget(ctx));
                        return { ...req, messages: shrunk.messages } as LlmRequest;
                    },
                });

                // Cost is recorded exactly once, here, from provider-reported usage.
                const cost = await this.trace.recordUsage(ctx, span, response);
                ctx.costUsd += cost;
                ctx.tokensIn += response.usage.inputTokens;
                ctx.tokensOut += response.usage.outputTokens;
                await this.runs.incrementUsage(ctx.runId, response.usage, cost);

                return response;
            },
        );
    }

    // ── crash recovery ───────────────────────────────────────────────────

    /**
     * If the worker died between "assistant emitted tool_use" and "tool_result
     * appended", the transcript is structurally invalid — the provider rejects a
     * tool_use with no matching tool_result. Reconcile before resuming.
     */
    private async recoverOrphanedToolCalls(ctx: RunContext): Promise<void> {
        const orphans = await this.runs.findUnresolvedToolCalls(ctx.runId);
        if (orphans.length === 0) return;

        this.log.warn(`Recovering ${orphans.length} orphaned tool call(s) for run ${ctx.runId}`);

        const results: DispatchResult[] = await Promise.all(
            orphans.map(async (call): Promise<DispatchResult> => {
                const tool = this.tools.tryGet(call.toolKey);
                // Safe to replay only if the tool declares itself idempotent.
                if (tool?.annotations.idempotentHint && call.status !== "RUNNING") {
                    return this.dispatcher.dispatchOne(ctx, {
                        id: call.id,
                        toolKey: call.toolKey,
                        args: call.args,
                        stepIndex: ctx.stepIndex,
                    });
                }
                return {
                    toolCallId: call.id,
                    toolKey: call.toolKey,
                    outcome: {
                        ok: false as const,
                        error: {
                            code: "INTERNAL" as const,
                            message:
                                "This tool call was interrupted by a system restart and its outcome is unknown. " +
                                "Verify the current state before retrying.",
                            retryable: true,
                        },
                    },
                };
            }),
        );

        await this.memory.append(ctx, [{ role: "user", blocks: results.map(toToolResultBlock) }]);
    }

    // ── helpers ──────────────────────────────────────────────────────────

    private async hydrate(runId: string, signal: AbortSignal): Promise<RunContext> {
        const run = await this.runs.loadWithAgent(runId);
        return {
            runId,
            tenantId: run.tenantId,
            agent: run.agent,
            policy: this.policies.resolve(run.agent),
            principal: run.principal,
            signal,
            stepIndex: run.stepIndex,
            costUsd: run.totalCostUsd,
            tokensIn: run.tokensIn,
            tokensOut: run.tokensOut,
            // Rehydrated, not reset to zero — otherwise a crash right before a
            // circuit-breaker trip gives the agent a fresh error/repetition
            // budget on every resume, defeating both guards.
            consecutiveToolErrors: run.consecutiveToolErrors,
            suspendedMs: run.suspendedMs,
            startedAt: run.startedAt?.getTime() ?? this.clock.now(),
            recentCallFingerprints: await this.loopDetector.hydrateFingerprints(runId),
        };
    }

    private async resolveSystem(ctx: RunContext, base: string): Promise<string | SystemBlock[]> {
        const text = ctx.policy.buildSystemPrompt ? await ctx.policy.buildSystemPrompt(ctx, base) : base;

        if (!ctx.agent.model.enablePromptCaching) return text;
        // Stable prefix first, marked cacheable — this is where the money is saved.
        return [{ type: "text", text, cacheControl: { type: "ephemeral" } }];
    }

    /**
     * Tools like delegate_to_agent spend real money on the caller's behalf
     * (a child run's own LLM calls) that never passes through this run's
     * callModel(). Without folding it in here, BudgetGuard only ever sees
     * this run's own token cost — an orchestrator's maxCostUsd would bound
     * its own chatter but not the team it spins up underneath it.
     */
    private async rollUpToolCost(ctx: RunContext, results: DispatchResult[]): Promise<void> {
        const extra = results.reduce((sum, r) => sum + (r.outcome.costUsd ?? 0), 0);
        if (extra <= 0) return;
        ctx.costUsd += extra;
        await this.runs.incrementUsage(
            ctx.runId,
            { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
            extra,
        );
    }

    private async updateErrorStreak(ctx: RunContext, results: DispatchResult[]): Promise<void> {
        const allFailed = results.length > 0 && results.every((r) => !r.outcome.ok);
        ctx.consecutiveToolErrors = allFailed ? ctx.consecutiveToolErrors + 1 : 0;

        // Persisted immediately — this counter is a circuit breaker, and a
        // breaker that resets to zero on every worker restart isn't one.
        await this.runs.updateErrorStreak(ctx.runId, ctx.consecutiveToolErrors);

        if (ctx.consecutiveToolErrors >= ctx.agent.limits.maxConsecutiveToolErrors) {
            throw new LoopStalledError(`Agent failed ${ctx.consecutiveToolErrors} consecutive tool steps`, {
                runId: ctx.runId,
            });
        }
    }

    private async readFinalOutput(ctx: RunContext, blocks?: readonly ContentBlock[]): Promise<unknown> {
        const finalBlocks = blocks ?? (await this.runs.lastAssistantBlocks(ctx.runId));
        if (ctx.policy.parseFinalOutput) return ctx.policy.parseFinalOutput(finalBlocks);
        return finalBlocks
            .filter(isText)
            .map((b) => b.text)
            .join("\n")
            .trim();
    }

    private async handleTerminal(ctx: RunContext, err: unknown): Promise<RunResult> {
        if (err instanceof ClarificationRequiredSignal) {
            await this.runs.suspend(
                ctx.runId,
                "AWAITING_INPUT",
                { clarificationId: err.clarificationId, toolCallId: err.toolCallId },
                this.clock.now(),
            );
            return {
                status: "AWAITING_INPUT",
                output: null,
                steps: ctx.stepIndex,
                costUsd: ctx.costUsd,
            };
        }

        if (err instanceof ApprovalRequiredSignal) {
            await this.runs.suspend(
                ctx.runId,
                "AWAITING_APPROVAL",
                { approvalId: err.approvalId },
                this.clock.now(),
            );
            return {
                status: "AWAITING_APPROVAL",
                output: null,
                steps: ctx.stepIndex,
                costUsd: ctx.costUsd,
            };
        }

        // ctx.signal.aborted covers not just explicit RunCancelledError (thrown
        // from inside a tool call) but also the plain DOMException that
        // `ctx.signal.throwIfAborted()` raises at the top of the loop, and any
        // abort a delegated `launcher.launch()` propagates into a child run —
        // all of those are cancellations, not failures.
        const status: RunStatus =
            err instanceof BudgetExceededError
                ? "BUDGET_EXCEEDED"
                : err instanceof RunCancelledError || ctx.signal.aborted
                  ? "CANCELLED"
                  : err instanceof LoopStalledError
                    ? "STALLED"
                    : "FAILED";

        const serialized = serializeError(err);
        await this.runs.finalize(ctx.runId, {
            status,
            output: null,
            steps: ctx.stepIndex,
            costUsd: ctx.costUsd,
            error: serialized,
        });
        this.log.error(`Run ${ctx.runId} terminated: ${serialized.message}`);
        return { status, output: null, steps: ctx.stepIndex, costUsd: ctx.costUsd, error: serialized };
    }

    private finish(ctx: RunContext, status: RunStatus, output: unknown): RunResult {
        return { status, output, steps: ctx.stepIndex, costUsd: ctx.costUsd };
    }
}
