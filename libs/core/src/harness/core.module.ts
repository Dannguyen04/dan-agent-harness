// Provides the pure-domain harness services. Port tokens (RUN_REPOSITORY,
// MEMORY_MANAGER, TOOL_REGISTRY, LLM_PROVIDER_FACTORY, TRACE_RECORDER,
// POLICY_RESOLVER, CLOCK, TOOL_CALL_REPO, APPROVAL_SERVICE, ARTIFACT_STORE)
// must be bound by the importing app module — this module deliberately
// contains zero infra imports (§4 boundary rule).

import { Global, Module } from "@nestjs/common";
import { AgentHarness } from "./agent-harness";
import { BudgetGuard } from "./budget-guard";
import { ContextCompiler } from "./context-compiler";
import { LoopDetector } from "./loop-detector";
import { ToolDispatcher } from "./tool-dispatcher";

@Global()
@Module({
    providers: [AgentHarness, BudgetGuard, ContextCompiler, LoopDetector, ToolDispatcher],
    exports: [AgentHarness, BudgetGuard, ContextCompiler, LoopDetector, ToolDispatcher],
})
export class CoreHarnessModule {}
