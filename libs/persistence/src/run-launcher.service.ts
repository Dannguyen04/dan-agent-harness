// Shared by `POST /v1/runs` (apps/api RunsService) and the `delegate_to_agent`
// tool (libs/tools) — a "team of agents" is just one agent's run launching
// another agent's run as a bounded sub-task, through this single seam.

import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
    AgentHarness,
    estimateBlocksTokens,
    type LaunchedRun,
    type LaunchRunInput,
    type RunLauncher as RunLauncherPort,
} from "@harness/core";
import { PrismaService } from "./prisma.service";

@Injectable()
export class PrismaRunLauncher implements RunLauncherPort {
    private readonly log = new Logger(PrismaRunLauncher.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly harness: AgentHarness,
    ) {}

    /** Synchronous: awaits the full run. Used by `delegate_to_agent`, which
     * needs the child's result to return as its own tool outcome. */
    async launch(input: LaunchRunInput): Promise<LaunchedRun> {
        const runId = await this.createRunRow(input);
        const controller = new AbortController();
        const result = await this.harness.execute(runId, controller.signal);
        return { runId, result };
    }

    /**
     * Fire-and-forget: returns as soon as the Run row exists, before the
     * model is ever called. Safe to not await `harness.execute()` — it
     * never throws (AgentHarness.handleTerminal always resolves to a
     * RunResult and persists the outcome), so there's no unhandled
     * rejection risk here. Used by the API for UI-triggered runs, where the
     * caller polls `GET /v1/runs/:id` instead of blocking the request.
     */
    async launchAsync(input: LaunchRunInput): Promise<{ runId: string }> {
        const runId = await this.createRunRow(input);
        const controller = new AbortController();
        this.harness.execute(runId, controller.signal).catch((err) => {
            // Should be unreachable (see above) — logged defensively in case
            // that invariant ever breaks.
            this.log.error(`Unexpected rejection executing run ${runId}`, err as Error);
        });
        return { runId };
    }

    private async createRunRow(input: LaunchRunInput): Promise<string> {
        const agent = await this.prisma.agent.findUnique({
            where: { tenantId_key: { tenantId: input.tenantId, key: input.agentKey } },
            include: {
                versions: {
                    where: input.version ? { version: input.version } : undefined,
                    orderBy: { version: "desc" },
                    take: 1,
                },
            },
        });
        const agentVersion = agent?.versions[0];
        if (!agent || agent.archived || !agentVersion) {
            throw new NotFoundException(
                `No agent "${input.agentKey}"${input.version ? ` version ${input.version}` : ""} for this tenant.`,
            );
        }

        const run = await this.prisma.run.create({
            data: {
                tenantId: input.tenantId,
                agentVersionId: agentVersion.id,
                principal: input.principal as object,
                input: { text: input.input },
                delegatedFromRunId: input.delegatedFromRunId,
                delegationDepth: input.delegationDepth ?? 0,
            },
        });

        const blocks = [{ type: "text" as const, text: input.input }];
        await this.prisma.message.create({
            data: {
                runId: run.id,
                seq: 0,
                role: "user",
                blocks,
                tokenCount: estimateBlocksTokens(blocks),
            },
        });

        return run.id;
    }

    /** Fire-and-forget, same shape as launchAsync: resumes a suspended run
     * with the user's answer and returns immediately — the caller polls
     * `GET /v1/runs/:id` for the outcome instead of blocking on it. */
    async resume(runId: string, toolCallId: string, answer: string): Promise<void> {
        const controller = new AbortController();
        this.harness.resume(runId, toolCallId, answer, controller.signal).catch((err) => {
            this.log.error(`Unexpected rejection resuming run ${runId}`, err as Error);
        });
    }

    async getDelegationDepth(runId: string): Promise<number> {
        const run = await this.prisma.run.findUniqueOrThrow({
            where: { id: runId },
            select: { delegationDepth: true },
        });
        return run.delegationDepth;
    }
}
