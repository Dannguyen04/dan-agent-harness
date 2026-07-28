import { Global, Module } from "@nestjs/common";
import { CLARIFICATION_SERVICE, CoreHarnessModule, RUN_LAUNCHER, RUN_REPOSITORY, TOOL_CALL_REPO } from "@harness/core";
import { PrismaService } from "./prisma.service";
import { PrismaRunRepository } from "./repositories/run.repository";
import { PrismaToolCallRepository } from "./repositories/tool-call.repository";
import { PrismaClarificationService } from "./repositories/clarification.service";
import { PrismaRunLauncher } from "./run-launcher.service";

@Global()
@Module({
    // CoreHarnessModule (for AgentHarness, used by PrismaRunLauncher) — safe
    // to import here: it has zero imports of its own (§4 boundary rule), so
    // this doesn't create a cycle, just PersistenceModule -> CoreHarnessModule.
    imports: [CoreHarnessModule],
    providers: [
        PrismaService,
        { provide: RUN_REPOSITORY, useClass: PrismaRunRepository },
        { provide: TOOL_CALL_REPO, useClass: PrismaToolCallRepository },
        { provide: CLARIFICATION_SERVICE, useClass: PrismaClarificationService },
        { provide: RUN_LAUNCHER, useClass: PrismaRunLauncher },
    ],
    exports: [PrismaService, RUN_REPOSITORY, TOOL_CALL_REPO, CLARIFICATION_SERVICE, RUN_LAUNCHER],
})
export class PersistenceModule {}
