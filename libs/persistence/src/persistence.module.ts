import { Global, Module } from "@nestjs/common";
import {
    AGENT_REGISTRY,
    CLARIFICATION_SERVICE,
    CoreHarnessModule,
    RUN_LAUNCHER,
    RUN_REPOSITORY,
    TOOL_CALL_REPO,
} from "@harness/core";
import { QueueModule } from "@harness/queue";
import { PrismaService } from "./prisma.service";
import { PrismaRunRepository } from "./repositories/run.repository";
import { PrismaToolCallRepository } from "./repositories/tool-call.repository";
import { PrismaClarificationService } from "./repositories/clarification.service";
import { PrismaRunLauncher } from "./run-launcher.service";
import { PrismaAgentRegistry } from "./agent-registry.service";

@Global()
@Module({
    // CoreHarnessModule (for AgentHarness, used by PrismaRunLauncher's
    // synchronous delegate_to_agent path) and QueueModule (RUN_QUEUE +
    // CancellationBus, for the enqueue-instead-of-execute paths) — both safe
    // to import here, neither has imports of its own that could cycle back.
    imports: [CoreHarnessModule, QueueModule],
    providers: [
        PrismaService,
        { provide: RUN_REPOSITORY, useClass: PrismaRunRepository },
        { provide: TOOL_CALL_REPO, useClass: PrismaToolCallRepository },
        { provide: CLARIFICATION_SERVICE, useClass: PrismaClarificationService },
        { provide: RUN_LAUNCHER, useClass: PrismaRunLauncher },
        { provide: AGENT_REGISTRY, useClass: PrismaAgentRegistry },
    ],
    exports: [
        PrismaService,
        RUN_REPOSITORY,
        TOOL_CALL_REPO,
        CLARIFICATION_SERVICE,
        RUN_LAUNCHER,
        AGENT_REGISTRY,
    ],
})
export class PersistenceModule {}
