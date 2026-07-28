import { Global, Injectable, Module, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import { CancellationBus } from "./cancellation-bus";
import { buildRedisConnection } from "./connection";
import { RUN_QUEUE_NAME } from "./run-job.types";
import { RUN_QUEUE } from "./tokens";

/** Owns the BullMQ Queue's lifecycle (a plain `useFactory` result has no
 * onModuleDestroy hook of its own — Queue.close() needs to be called from
 * somewhere Nest actually manages). */
@Injectable()
class RunQueueHolder implements OnModuleDestroy {
    readonly instance = new Queue(RUN_QUEUE_NAME, { connection: buildRedisConnection() });

    async onModuleDestroy(): Promise<void> {
        await this.instance.close();
    }
}

/**
 * Producer-side only: binds RUN_QUEUE so PrismaRunLauncher can enqueue jobs.
 * apps/worker additionally runs its own BullMQ `Worker` (not provided here —
 * see apps/worker/src/run.consumer.ts) to actually consume them.
 */
@Global()
@Module({
    providers: [
        RunQueueHolder,
        CancellationBus,
        { provide: RUN_QUEUE, useFactory: (h: RunQueueHolder) => h.instance, inject: [RunQueueHolder] },
    ],
    exports: [RUN_QUEUE, CancellationBus],
})
export class QueueModule {}
