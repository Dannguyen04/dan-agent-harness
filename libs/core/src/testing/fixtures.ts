// Test-only fakes for the ports AgentHarness/ToolDispatcher/BudgetGuard/
// LoopDetector depend on. Deliberately hand-written in-memory implementations
// (no mocking library, no Nest TestingModule) — these are plain classes
// satisfying the same interfaces the Prisma-backed adapters satisfy, so a
// spec can `new AgentHarness(store, store, ...)` exactly like the real DI
// wiring does, just with in-memory state instead of Postgres.
//
// Not exported from `../index.ts` — this is test-only surface, not part of
// the package's public API.

import { z } from "zod";
import { DefaultAgentPolicy } from "../domain/agent-policy.interface";
import type { AgentDefinition, MemoryPolicy, ModelConfig, RunLimits } from "../domain/agent.types";
import { isToolUse } from "../domain/message.types";
import type { AgentMessage, ContentBlock, DraftMessage, MessageRole } from "../domain/message.types";
import type { Principal, RunResult, RunStatus } from "../domain/run.types";
import type { RunContext } from "../ports/harness.interface";
import type {
    CreateToolCallInput,
    CompleteToolCallInput,
    ToolCallRepository,
    ToolCallStatus,
} from "../ports/tool-call-repository.interface";
import type { LoadedRun, RunRepository, UnresolvedToolCall } from "../ports/run-repository.interface";
import type { CompiledContext, MemoryHit, MemoryManager, TokenBudget } from "../ports/memory.interface";
import type {
    LlmProvider,
    LlmProviderFactory,
    LlmRequest,
    LlmResponse,
    LlmStreamEvent,
    TokenUsage,
} from "../ports/llm-provider.interface";
import type { Span, SpanInit, TraceRecorder } from "../ports/trace-recorder.interface";
import type { SecretResolver, ToolDefinition, ToolRegistryPort, ToolSpecOut } from "../ports/tool.interface";
import type {
    ApprovalDecision,
    ApprovalService,
    ArtifactStore,
    Clock,
    ClarificationService,
    PendingClarification,
    PendingToolCall,
    PolicyResolver,
} from "../ports/support.interface";

// ── Agent / RunContext builders ─────────────────────────────────────────

export function buildAgentDefinition(
    overrides: Partial<Omit<AgentDefinition, "model" | "limits" | "memory">> & {
        model?: Partial<ModelConfig>;
        limits?: Partial<RunLimits>;
        memory?: Partial<MemoryPolicy>;
    } = {},
): AgentDefinition {
    const { model, limits, memory, ...rest } = overrides;
    return {
        id: "agent-1",
        key: "test-agent",
        version: 1,
        name: "Test Agent",
        systemPrompt: "You are a test agent.",
        toolKeys: [],
        model: { provider: "test", model: "test-model", maxOutputTokens: 512, contextWindow: 8_000, ...model },
        limits: {
            maxSteps: 5,
            maxToolCallsPerStep: 4,
            maxCostUsd: 10,
            maxWallClockMs: 60_000,
            maxConsecutiveToolErrors: 2,
            maxRepairAttemptsPerCall: 2,
            ...limits,
        },
        memory: { workingWindowTurns: 20, summarization: null, semanticRecall: null, ...memory },
        ...rest,
    };
}

export function buildRunContext(overrides: Partial<Omit<RunContext, "agent">> & { agent?: AgentDefinition } = {}): RunContext {
    const agent = overrides.agent ?? buildAgentDefinition();
    return {
        runId: overrides.runId ?? "run-1",
        tenantId: overrides.tenantId ?? "tenant-1",
        agent,
        policy: overrides.policy ?? new DefaultAgentPolicy(agent.key),
        principal: overrides.principal ?? { id: "user-1", tenantId: "tenant-1", scopes: [] },
        signal: overrides.signal ?? new AbortController().signal,
        stepIndex: overrides.stepIndex ?? 0,
        costUsd: overrides.costUsd ?? 0,
        tokensIn: overrides.tokensIn ?? 0,
        tokensOut: overrides.tokensOut ?? 0,
        consecutiveToolErrors: overrides.consecutiveToolErrors ?? 0,
        suspendedMs: overrides.suspendedMs ?? 0,
        startedAt: overrides.startedAt ?? Date.now(),
        recentCallFingerprints: overrides.recentCallFingerprints ?? [],
    };
}

// ── In-memory RunRepository + MemoryManager (one store, two ports) ─────

interface RunRecord {
    id: string;
    tenantId: string;
    agent: AgentDefinition;
    principal: Principal;
    status: RunStatus;
    stepIndex: number;
    cursorSeq: number;
    totalCostUsd: number;
    tokensIn: number;
    tokensOut: number;
    consecutiveToolErrors: number;
    startedAt: Date | null;
    suspendedMs: number;
    suspendedAt: number | null;
    output: unknown;
    error: unknown;
    metadata: Record<string, unknown> | null;
}

interface ToolCallRecord {
    id: string;
    runId: string;
    toolKey: string;
    args: unknown;
    status: ToolCallStatus;
    result: unknown;
    error: unknown;
    durationMs: number | null;
}

export class InMemoryHarnessStore implements RunRepository, MemoryManager {
    readonly runs = new Map<string, RunRecord>();
    readonly messages = new Map<string, AgentMessage[]>();
    readonly toolCalls = new Map<string, Map<string, ToolCallRecord>>();
    private msgIdCounter = 0;

    seedRun(overrides: Partial<RunRecord> & { id: string; agent: AgentDefinition }): void {
        const record: RunRecord = {
            tenantId: "tenant-1",
            principal: { id: "user-1", tenantId: "tenant-1", scopes: [] },
            status: "PENDING",
            stepIndex: 0,
            cursorSeq: 0,
            totalCostUsd: 0,
            tokensIn: 0,
            tokensOut: 0,
            consecutiveToolErrors: 0,
            startedAt: null,
            suspendedMs: 0,
            suspendedAt: null,
            output: null,
            error: null,
            metadata: null,
            ...overrides,
        };
        this.runs.set(record.id, record);
        if (!this.messages.has(record.id)) this.messages.set(record.id, []);
        if (!this.toolCalls.has(record.id)) this.toolCalls.set(record.id, new Map());
    }

    seedMessage(runId: string, role: MessageRole, blocks: ContentBlock[]): AgentMessage {
        const list = this.messages.get(runId) ?? [];
        const msg: AgentMessage = {
            id: `msg-${++this.msgIdCounter}`,
            runId,
            seq: list.length,
            role,
            blocks,
            tokenCount: null,
            createdAt: new Date(),
        };
        list.push(msg);
        this.messages.set(runId, list);
        return msg;
    }

    seedToolCall(runId: string, rec: Omit<ToolCallRecord, "runId">): void {
        const map = this.toolCalls.get(runId) ?? new Map();
        map.set(rec.id, { ...rec, runId });
        this.toolCalls.set(runId, map);
    }

    private req(runId: string): RunRecord {
        const r = this.runs.get(runId);
        if (!r) throw new Error(`InMemoryHarnessStore: no such run "${runId}"`);
        return r;
    }

    // ── RunRepository ──
    async loadWithAgent(runId: string): Promise<LoadedRun> {
        const r = this.req(runId);
        return {
            id: r.id,
            tenantId: r.tenantId,
            agent: r.agent,
            principal: r.principal,
            stepIndex: r.stepIndex,
            totalCostUsd: r.totalCostUsd,
            tokensIn: r.tokensIn,
            tokensOut: r.tokensOut,
            consecutiveToolErrors: r.consecutiveToolErrors,
            startedAt: r.startedAt,
            suspendedMs: r.suspendedMs,
        };
    }
    async markRunning(runId: string, now: number): Promise<void> {
        const r = this.req(runId);
        r.status = "RUNNING";
        if (!r.startedAt) r.startedAt = new Date(now);
    }
    async finalize(runId: string, result: RunResult): Promise<void> {
        const r = this.req(runId);
        r.status = result.status;
        r.output = result.output;
        r.error = result.error ?? null;
    }
    async advanceCursor(runId: string, seq: number, stepIndex: number): Promise<void> {
        const r = this.req(runId);
        r.cursorSeq = seq;
        r.stepIndex = stepIndex;
    }
    async incrementUsage(runId: string, usage: TokenUsage, costUsd: number): Promise<void> {
        const r = this.req(runId);
        r.totalCostUsd += costUsd;
        r.tokensIn += usage.inputTokens;
        r.tokensOut += usage.outputTokens;
    }
    async updateErrorStreak(runId: string, count: number): Promise<void> {
        this.req(runId).consecutiveToolErrors = count;
    }
    async findUnresolvedToolCalls(runId: string): Promise<UnresolvedToolCall[]> {
        const calls = this.toolCalls.get(runId) ?? new Map();
        return [...calls.values()]
            .filter((c) => c.status === "PENDING" || c.status === "RUNNING")
            .map((c) => ({ id: c.id, toolKey: c.toolKey, args: c.args, status: c.status }));
    }
    async suspend(runId: string, status: RunStatus, data: Record<string, unknown>, now: number): Promise<void> {
        const r = this.req(runId);
        r.status = status;
        r.metadata = data;
        r.suspendedAt = now;
    }
    async resumeFromSuspension(runId: string, now: number): Promise<number> {
        const r = this.req(runId);
        const gap = r.suspendedAt != null ? now - r.suspendedAt : 0;
        r.suspendedMs += gap;
        r.suspendedAt = null;
        return gap;
    }
    async lastAssistantBlocks(runId: string): Promise<ContentBlock[]> {
        const msgs = this.messages.get(runId) ?? [];
        for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === "assistant") return [...msgs[i].blocks];
        }
        return [];
    }
    async recentToolUseBlocks(runId: string, take: number): Promise<ContentBlock[]> {
        const msgs = this.messages.get(runId) ?? [];
        const blocks = msgs.filter((m) => m.role === "assistant").flatMap((m) => m.blocks.filter(isToolUse));
        return blocks.slice(-take);
    }

    // ── MemoryManager ──
    async loadWorkingSet(ctx: RunContext, _budget: TokenBudget): Promise<CompiledContext> {
        return {
            system: ctx.agent.systemPrompt,
            messages: this.messages.get(ctx.runId) ?? [],
            estimatedTokens: 0,
            droppedMessageIds: [],
            summaryApplied: false,
        };
    }
    async append(ctx: RunContext, drafts: DraftMessage[]): Promise<AgentMessage[]> {
        return drafts.map((d) => this.seedMessage(ctx.runId, d.role, [...d.blocks]));
    }
    async recall(): Promise<MemoryHit[]> {
        return [];
    }
    async write(): Promise<void> {}
    async compact(): Promise<void> {}
}

/** Separate class mirroring how PrismaRunRepository/PrismaToolCallRepository
 * are two ports over one `ToolCall` table — avoids a `markRunning` name
 * clash if RunRepository and ToolCallRepository were merged into one class. */
export class InMemoryToolCallRepository implements ToolCallRepository {
    constructor(private readonly store: InMemoryHarnessStore) {}

    async createMany(calls: CreateToolCallInput[]): Promise<void> {
        for (const c of calls) {
            this.store.seedToolCall(c.runId, {
                id: c.id,
                toolKey: c.toolKey,
                args: c.args,
                status: "PENDING",
                result: null,
                error: null,
                durationMs: null,
            });
        }
    }
    async markRunning(runId: string, id: string, _startedAtMs: number): Promise<void> {
        const c = this.store.toolCalls.get(runId)?.get(id);
        if (c) c.status = "RUNNING";
    }
    async complete(runId: string, id: string, data: CompleteToolCallInput): Promise<void> {
        const c = this.store.toolCalls.get(runId)?.get(id);
        if (!c) return;
        c.status = data.status;
        c.result = data.result;
        c.error = data.error;
        c.durationMs = data.durationMs;
    }
}

// ── Tools ────────────────────────────────────────────────────────────────

export const echoTool: ToolDefinition<{ text: string }, string> = {
    key: "echo",
    description: "Echoes text back.",
    schema: z.object({ text: z.string() }),
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        requiresApproval: false,
        timeoutMs: 1_000,
        maxResultChars: 8_000,
        requiredScopes: [],
        taintsContext: false,
    },
    async execute(input) {
        return { ok: true, value: input.text };
    },
};

export const failTool: ToolDefinition<Record<string, never>, never> = {
    key: "fail",
    description: "Always fails.",
    schema: z.object({}),
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        requiresApproval: false,
        timeoutMs: 1_000,
        maxResultChars: 8_000,
        requiredScopes: [],
        taintsContext: false,
    },
    async execute() {
        return { ok: false, error: { code: "INTERNAL", message: "always fails", retryable: true } };
    },
};

export class FakeToolRegistry implements ToolRegistryPort {
    private readonly byKey = new Map<string, ToolDefinition>();
    constructor(tools: ToolDefinition[]) {
        for (const t of tools) this.byKey.set(t.key, t);
    }
    tryGet(key: string): ToolDefinition | undefined {
        return this.byKey.get(key);
    }
    jsonSchemaFor(): Record<string, unknown> {
        return {};
    }
    describeForModel(allowedKeys: readonly string[]): ToolSpecOut[] {
        return allowedKeys
            .filter((k) => this.byKey.has(k))
            .map((k) => ({ name: k, description: this.byKey.get(k)!.description, input_schema: {} }));
    }
    secretsFor(): SecretResolver {
        return { async get() { return undefined; } };
    }
    listAll(): ToolSpecOut[] {
        return [...this.byKey.values()].map((t) => ({ name: t.key, description: t.description, input_schema: {} }));
    }
}

// ── LLM ──────────────────────────────────────────────────────────────────

export function toolUseResponse(id: string, name: string, input: unknown, usage: Partial<TokenUsage> = {}): LlmResponse {
    return {
        blocks: [{ type: "tool_use", id, name, input }],
        stopReason: "tool_use",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, ...usage },
        model: "test-model",
        latencyMs: 1,
    };
}

export function finalResponse(text: string, usage: Partial<TokenUsage> = {}): LlmResponse {
    return {
        blocks: [{ type: "text", text }],
        stopReason: "end_turn",
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, ...usage },
        model: "test-model",
        latencyMs: 1,
    };
}

/** Serves canned responses in order; throws once exhausted (a test asking for
 * more model calls than it scripted is a bug in the test, not something to
 * paper over silently). */
export class ScriptedLlmProvider implements LlmProvider {
    readonly name = "scripted";
    private cursor = 0;
    constructor(private readonly responses: LlmResponse[]) {}

    async complete(_req: LlmRequest): Promise<LlmResponse> {
        if (this.cursor >= this.responses.length) {
            throw new Error(`ScriptedLlmProvider: no more scripted responses (asked for call #${this.cursor + 1})`);
        }
        return this.responses[this.cursor++];
    }
    async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
        const response = await this.complete(req);
        for (const [index, block] of response.blocks.entries()) {
            yield { type: "block_start", index, block };
            yield { type: "block_stop", index };
        }
        yield { type: "message_stop", response };
    }
    async countTokens(): Promise<number> {
        return 0;
    }
}

export class FakeLlmProviderFactory implements LlmProviderFactory {
    constructor(private readonly provider: LlmProvider) {}
    async for(): Promise<LlmProvider> {
        return this.provider;
    }
}

// ── Trace / support ports ───────────────────────────────────────────────

export class FakeTraceRecorder implements TraceRecorder {
    constructor(private readonly costPerCall = 0) {}
    async span<T>(init: SpanInit, fn: (span: Span) => Promise<T>): Promise<T> {
        const span: Span = {
            id: `span-${Math.random().toString(36).slice(2)}`,
            runId: init.runId,
            parentId: init.parentId,
            name: init.name,
            kind: init.kind,
            status: "ok",
            attributes: init.attributes ?? {},
            startedAt: new Date(),
        };
        return fn(span);
    }
    event(): void {}
    async recordUsage(): Promise<number> {
        return this.costPerCall;
    }
}

export class FakePolicyResolver implements PolicyResolver {
    resolve(agent: AgentDefinition) {
        return new DefaultAgentPolicy(agent.key);
    }
}

export class FakeApprovalService implements ApprovalService {
    async checkOrRequest(): Promise<ApprovalDecision> {
        return { state: "approved" };
    }
}

export class FakeClarificationService implements ClarificationService {
    async request(
        _ctx: RunContext,
        call: PendingToolCall,
        args: { question: string; options?: string[]; allowFreeText: boolean },
    ): Promise<PendingClarification> {
        return { id: `clar-${call.id}`, question: args.question, options: args.options ?? [], allowFreeText: args.allowFreeText };
    }
}

export class FakeArtifactStore implements ArtifactStore {
    private readonly store = new Map<string, string>();
    private readonly binaryStore = new Map<string, { data: Buffer; mediaType: string }>();
    async put(key: string, content: string): Promise<string> {
        this.store.set(key, content);
        return key;
    }
    async get(key: string): Promise<string> {
        const v = this.store.get(key);
        if (v == null) throw new Error(`FakeArtifactStore: no artifact "${key}"`);
        return v;
    }
    async putBinary(key: string, data: Buffer, mediaType: string): Promise<string> {
        this.binaryStore.set(key, { data, mediaType });
        return key;
    }
    async getBinary(key: string): Promise<{ data: Buffer; mediaType: string }> {
        const v = this.binaryStore.get(key);
        if (v == null) throw new Error(`FakeArtifactStore: no binary artifact "${key}"`);
        return v;
    }
}

export class FakeClock implements Clock {
    constructor(private current = Date.now()) {}
    now(): number {
        return this.current;
    }
    advance(ms: number): void {
        this.current += ms;
    }
    set(ms: number): void {
        this.current = ms;
    }
}
