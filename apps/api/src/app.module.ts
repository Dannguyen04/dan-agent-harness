import { Module } from "@nestjs/common";
import { CoreHarnessModule } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { MemoryModule } from "@harness/memory";
import { ToolsModule } from "@harness/tools";
import { LlmModule } from "@harness/llm";
import { TelemetryModule } from "@harness/telemetry";
import { SupportModule } from "@harness/support";
import { RunsModule } from "./runs/runs.module";
import { AgentsModule } from "./agents/agents.module";
import { CredentialsModule } from "./credentials/credentials.module";
import { ToolsHttpModule } from "./tools/tools.module";
import { ArtifactsModule } from "./artifacts/artifacts.module";

@Module({
    imports: [
        // All @Global() — each binds one or more of the core harness's port
        // tokens (RUN_REPOSITORY, MEMORY_MANAGER, TOOL_REGISTRY,
        // LLM_PROVIDER_FACTORY, TRACE_RECORDER, CLOCK, POLICY_RESOLVER,
        // APPROVAL_SERVICE, ARTIFACT_STORE). Importing them once here makes
        // every token available application-wide without RunsModule (or any
        // future module) needing to know the wiring.
        PersistenceModule,
        MemoryModule,
        ToolsModule,
        LlmModule,
        TelemetryModule,
        SupportModule,
        CoreHarnessModule,
        RunsModule,
        AgentsModule,
        CredentialsModule,
        ToolsHttpModule,
        ArtifactsModule,
    ],
})
export class AppModule {}
