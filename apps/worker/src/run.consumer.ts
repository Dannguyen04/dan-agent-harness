// The only thing in the system that still calls AgentHarness.execute/resume
// directly (besides PrismaRunLauncher.launch's synchronous delegate_to_agent
// path, which runs inside whichever worker process is already executing the
// parent run). Consumes the `runs` BullMQ queue that PrismaRunLauncher's
// launchAsync/resume now enqueue onto instead of running in-process.

import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Worker, type Job } from "bullmq";
import { AgentHarness } from "@harness/core";
import { buildRedisConnection, CancellationBus, RUN_QUEUE_NAME, type RunJobData } from "@harness/queue";

@Injectable()
export class RunConsumer implements OnModuleInit, OnModuleDestroy {
    private readonly log = new Logger(RunConsumer.name);
    private worker: Worker<RunJobData> | null = null;
    // Only runs *this worker* is actively executing right now — CancellationBus
    // fires for every cancelled runId across every worker, this map is what
    // filters "mine" from "someone else's".
    private readonly controllers = new Map<string, AbortController>();

    constructor(
        private readonly harness: AgentHarness,
        private readonly cancelBus: CancellationBus,
    ) {}

    onModuleInit(): void {
        this.cancelBus.onCancel((runId) => this.controllers.get(runId)?.abort());

        this.worker = new Worker<RunJobData>(RUN_QUEUE_NAME, (job) => this.process(job), {
            connection: buildRedisConnection(),
            concurrency: Number(process.env.WORKER_CONCURRENCY ?? 5),
            // A run can legitimately sit AWAITING_INPUT/AWAITING_APPROVAL for
            // days (AgentHarness.handleTerminal returns normally when that
            // happens — the job completes, the lock is released). This lock
            // only has to outlast one *active* step; 5 minutes comfortably
            // covers the slowest single model/tool call plus its retries.
            lockDuration: 5 * 60_000,
        });

        this.worker.on("failed", (job, err) => {
            this.log.error(`Job ${job?.id} (run ${job?.data.runId}) failed: ${err.message}`, err.stack);
        });
        this.log.log(`Listening on queue "${RUN_QUEUE_NAME}"`);
    }

    async onModuleDestroy(): Promise<void> {
        await this.worker?.close();
    }

    private async process(job: Job<RunJobData>): Promise<void> {
        const { data } = job;
        const controller = new AbortController();
        this.controllers.set(data.runId, controller);
        try {
            // AgentHarness.execute/resume never throw — handleTerminal always
            // resolves to a RunResult and persists the outcome (see its own
            // comment) — so a genuine throw here is an unexpected bug, and
            // letting BullMQ's own retry/failed-job handling see it is correct.
            const result =
                data.kind === "execute"
                    ? await this.harness.execute(data.runId, controller.signal)
                    : await this.harness.resume(data.runId, data.toolCallId, data.answer, controller.signal);
            this.log.log(`Run ${data.runId} finished: ${result.status}`);
        } finally {
            this.controllers.delete(data.runId);
        }
    }
}
