// Shared by `POST /v1/runs` (apps/api RunsService) and the `delegate_to_agent`
// tool (libs/tools) — a "team of agents" is just one agent's run launching
// another agent's run as a bounded sub-task, through this single seam.
//
// Phase 2 (durability): `launchAsync`/`resume` no longer execute
// AgentHarness in this process — they enqueue a job onto the `runs` BullMQ
// queue and apps/worker's RunConsumer is the only thing that actually calls
// `harness.execute`/`resume` now. `launch` (the synchronous delegate_to_agent
// path) is deliberately left calling the harness in-process, unchanged: it
// already runs inside whichever worker is executing the parent run, so
// round-tripping it through the queue would just add latency and a "wait for
// job completion" mechanism for no benefit — see the design doc / plan notes
// on this decision.

import { Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
    AgentHarness,
    estimateBlocksTokens,
    type LaunchedRun,
    type LaunchRunInput,
    type RunLauncher as RunLauncherPort,
} from "@harness/core";
import { CancellationBus, RUN_QUEUE, type RunJobData } from "@harness/queue";
import type { Queue } from "bullmq";
import { PrismaService } from "./prisma.service";

@Injectable()
export class PrismaRunLauncher implements RunLauncherPort {
    private readonly log = new Logger(PrismaRunLauncher.name);

    // Only ever populated by `launch()` (the synchronous delegate_to_agent
    // path) now — `launchAsync`/`resume` hand off to apps/worker, which
    // tracks its own controllers for those. See CancellationBus for how
    // `cancel()` reaches a run this process isn't executing.
    private readonly controllers = new Map<string, AbortController>();

    constructor(
        private readonly prisma: PrismaService,
        private readonly harness: AgentHarness,
        @Inject(RUN_QUEUE) private readonly queue: Queue<RunJobData>,
        private readonly cancelBus: CancellationBus,
    ) {}

    /** Synchronous: awaits the full run. Used by `delegate_to_agent`, which
     * needs the child's result to return as its own tool outcome. */
    async launch(input: LaunchRunInput): Promise<LaunchedRun> {
        const runId = await this.createRunRow(input);
        const controller = new AbortController();
        this.controllers.set(runId, controller);

        // Chain the caller's signal (set by delegate_to_agent) to this child's
        // own controller: if the parent run is cancelled — or the tool call's
        // own timeout fires — the child is aborted too, instead of running on
        // unattended (and unbudgeted, see AgentHarness.rollUpToolCost) after
        // the parent has already returned an error to whoever's waiting on it.
        const onParentAbort = () => controller.abort(input.signal?.reason);
        if (input.signal?.aborted) onParentAbort();
        else input.signal?.addEventListener("abort", onParentAbort, { once: true });

        try {
            const result = await this.harness.execute(runId, controller.signal);
            return { runId, result };
        } finally {
            input.signal?.removeEventListener("abort", onParentAbort);
            this.controllers.delete(runId);
        }
    }

    /**
     * Fire-and-forget: returns as soon as the Run row exists, before the
     * model is ever called. Enqueues onto the `runs` BullMQ queue instead of
     * calling the harness directly — apps/worker's RunConsumer picks it up.
     * The caller (API) polls `GET /v1/runs/:id` for status, same as before.
     */
    async launchAsync(input: LaunchRunInput): Promise<{ runId: string }> {
        const runId = await this.createRunRow(input);
        await this.queue.add("execute", { kind: "execute", runId });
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
                followUpFromRunId: input.followUpFromRunId,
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

    /** Fire-and-forget, same shape as launchAsync: enqueues a resume job for
     * apps/worker instead of resuming in-process. The caller polls
     * `GET /v1/runs/:id` for the outcome instead of blocking on it. */
    async resume(runId: string, toolCallId: string, answer: string): Promise<void> {
        await this.queue.add("resume", { kind: "resume", runId, toolCallId, answer });
    }

    async getDelegationDepth(runId: string): Promise<number> {
        const run = await this.prisma.run.findUniqueOrThrow({
            where: { id: runId },
            select: { delegationDepth: true },
        });
        return run.delegationDepth;
    }

    /**
     * Best-effort, and now cross-process: if this process happens to hold the
     * run's controller (only ever true for `launch()`'s synchronous delegate
     * path), abort it directly. Otherwise publish a cancel signal — whichever
     * worker is actually executing the run picks it up via CancellationBus.
     * Returns false only if delivering the signal itself failed (e.g. Redis
     * unreachable), not "wasn't executing in this process" like before —
     * that distinction no longer means anything once execution always lives
     * in a different process (apps/worker) from the one handling the request.
     */
    async cancel(runId: string): Promise<boolean> {
        const controller = this.controllers.get(runId);
        if (controller) {
            controller.abort();
            return true;
        }
        try {
            await this.cancelBus.publishCancel(runId);
            return true;
        } catch (err) {
            this.log.error(`Failed to publish cancel for run ${runId}`, err as Error);
            return false;
        }
    }
}
