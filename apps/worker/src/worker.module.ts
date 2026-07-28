import { Module } from "@nestjs/common";
import { CoreHarnessModule } from "@harness/core";
import { PersistenceModule } from "@harness/persistence";
import { MemoryModule } from "@harness/memory";
import { ToolsModule } from "@harness/tools";
import { LlmModule } from "@harness/llm";
import { TelemetryModule } from "@harness/telemetry";
import { SupportModule } from "@harness/support";
import { RunConsumer } from "./run.consumer";

@Module({
    imports: [
        // Same port bindings as apps/api's AppModule (see that file's
        // comment) minus the HTTP-only modules (RunsModule/AgentsModule/
        // CredentialsModule/ToolsHttpModule) — this process has no HTTP
        // server, it only drives AgentHarness for queued jobs.
        PersistenceModule,
        MemoryModule,
        ToolsModule,
        LlmModule,
        TelemetryModule,
        SupportModule,
        CoreHarnessModule,
    ],
    providers: [RunConsumer],
})
export class WorkerModule {}
