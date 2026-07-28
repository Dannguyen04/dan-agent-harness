import { describe, expect, it } from "vitest";
import type { ContentBlock } from "../domain/message.types";
import { AgentHarness } from "./agent-harness";
import { BudgetGuard } from "./budget-guard";
import { LoopDetector } from "./loop-detector";
import { ToolDispatcher } from "./tool-dispatcher";
import {
    FakeApprovalService,
    FakeArtifactStore,
    FakeClarificationService,
    FakeClock,
    FakeLlmProviderFactory,
    FakePolicyResolver,
    FakeToolRegistry,
    FakeTraceRecorder,
    InMemoryHarnessStore,
    InMemoryToolCallRepository,
    ScriptedLlmProvider,
    buildAgentDefinition,
    echoTool,
    failTool,
    finalResponse,
    toolUseResponse,
} from "../testing/fixtures";

function buildHarness(store: InMemoryHarnessStore, toolCalls: InMemoryToolCallRepository, registry: FakeToolRegistry, provider: ScriptedLlmProvider) {
    const trace = new FakeTraceRecorder();
    const dispatcher = new ToolDispatcher(
        registry,
        toolCalls,
        trace,
        new FakeApprovalService(),
        new FakeClarificationService(),
        new FakeArtifactStore(),
    );
    return new AgentHarness(
        store,
        store,
        registry,
        new FakeLlmProviderFactory(provider),
        trace,
        new FakePolicyResolver(),
        new FakeClock(),
        toolCalls,
        dispatcher,
        new BudgetGuard(),
        new LoopDetector(store),
    );
}

describe("AgentHarness", () => {
    it("completes a run after one tool call and one final turn", async () => {
        const agent = buildAgentDefinition({ toolKeys: ["echo"] });
        const store = new InMemoryHarnessStore();
        store.seedRun({ id: "run-1", agent });
        store.seedMessage("run-1", "user", [{ type: "text", text: "hi" }]);
        const toolCalls = new InMemoryToolCallRepository(store);
        const registry = new FakeToolRegistry([echoTool]);
        const provider = new ScriptedLlmProvider([toolUseResponse("call-1", "echo", { text: "hi" }), finalResponse("done")]);
        const harness = buildHarness(store, toolCalls, registry, provider);

        const result = await harness.execute("run-1", new AbortController().signal);

        expect(result.status).toBe("COMPLETED");
        expect(result.output).toBe("done");
        const call = store.toolCalls.get("run-1")!.get("call-1")!;
        expect(call.status).toBe("SUCCEEDED");
        expect(call.result).toBe("hi");
    });

    it("stops with BUDGET_EXCEEDED once maxSteps is reached", async () => {
        const agent = buildAgentDefinition({ toolKeys: ["echo"], limits: { maxSteps: 1 } });
        const store = new InMemoryHarnessStore();
        store.seedRun({ id: "run-1", agent });
        store.seedMessage("run-1", "user", [{ type: "text", text: "hi" }]);
        const toolCalls = new InMemoryToolCallRepository(store);
        const registry = new FakeToolRegistry([echoTool]);
        const provider = new ScriptedLlmProvider([toolUseResponse("call-1", "echo", { text: "hi" })]);
        const harness = buildHarness(store, toolCalls, registry, provider);

        const result = await harness.execute("run-1", new AbortController().signal);

        expect(result.status).toBe("BUDGET_EXCEEDED");
    });

    it("stops with STALLED after maxConsecutiveToolErrors identical failures", async () => {
        const agent = buildAgentDefinition({ toolKeys: ["fail"], limits: { maxConsecutiveToolErrors: 2, maxSteps: 10 } });
        const store = new InMemoryHarnessStore();
        store.seedRun({ id: "run-1", agent });
        store.seedMessage("run-1", "user", [{ type: "text", text: "hi" }]);
        const toolCalls = new InMemoryToolCallRepository(store);
        const registry = new FakeToolRegistry([failTool]);
        const provider = new ScriptedLlmProvider([toolUseResponse("call-1", "fail", {}), toolUseResponse("call-2", "fail", {})]);
        const harness = buildHarness(store, toolCalls, registry, provider);

        const result = await harness.execute("run-1", new AbortController().signal);

        expect(result.status).toBe("STALLED");
    });

    it("reconciles an orphaned RUNNING tool call before resuming the loop", async () => {
        const agent = buildAgentDefinition({ toolKeys: ["fail"] });
        const store = new InMemoryHarnessStore();
        store.seedRun({ id: "run-1", agent });
        store.seedMessage("run-1", "user", [{ type: "text", text: "hi" }]);
        store.seedMessage("run-1", "assistant", [{ type: "tool_use", id: "orphan-1", name: "fail", input: {} }]);
        store.seedToolCall("run-1", {
            id: "orphan-1",
            toolKey: "fail",
            args: {},
            status: "RUNNING", // dispatched but never resolved — simulates a crash mid-tool-call
            result: null,
            error: null,
            durationMs: null,
        });
        const toolCalls = new InMemoryToolCallRepository(store);
        const registry = new FakeToolRegistry([failTool]);
        const provider = new ScriptedLlmProvider([finalResponse("recovered")]);
        const harness = buildHarness(store, toolCalls, registry, provider);

        const result = await harness.execute("run-1", new AbortController().signal);

        expect(result.status).toBe("COMPLETED");
        expect(result.output).toBe("recovered");

        const messages = store.messages.get("run-1")!;
        const recoveryMsg = messages.find(
            (m) => m.role === "user" && m.blocks.some((b) => b.type === "tool_result" && b.toolUseId === "orphan-1"),
        );
        expect(recoveryMsg).toBeDefined();
        const block = recoveryMsg!.blocks.find((b) => b.type === "tool_result") as Extract<ContentBlock, { type: "tool_result" }>;
        expect(block.isError).toBe(true);
        expect((block.content[0] as { text: string }).text).toMatch(/interrupted by a system restart/);
    });
});
