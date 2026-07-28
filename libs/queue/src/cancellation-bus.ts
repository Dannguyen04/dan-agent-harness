// Cross-process cancellation. Once run execution moves out of apps/api and
// into apps/worker (this Phase 2 change), the process that receives
// `POST /v1/runs/:id/cancel` almost never holds the AbortController driving
// that run's loop anymore — the worker does. A Redis pub/sub channel closes
// that gap: apps/api publishes a runId, whichever worker is actually
// executing it aborts its local controller.
//
// Deliberately NOT built on the `runs` BullMQ queue itself — a queued job
// message is consumed once and removed, but a cancel needs to reach a
// worker that already dequeued and is mid-execution, which is exactly what
// pub/sub (fire to every currently-connected subscriber) is for.

import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import type { Redis } from "ioredis";
import { buildRedisConnection } from "./connection";

const CANCEL_CHANNEL = "run-cancel";

@Injectable()
export class CancellationBus implements OnModuleDestroy {
    private readonly log = new Logger(CancellationBus.name);
    private readonly publisher: Redis = buildRedisConnection();
    private subscriber: Redis | null = null;
    private readonly handlers = new Set<(runId: string) => void>();

    /** Publish-side — called from wherever `RunLauncher.cancel()` runs (apps/api). */
    async publishCancel(runId: string): Promise<void> {
        await this.publisher.publish(CANCEL_CHANNEL, runId);
    }

    /**
     * Subscribe-side — called once by apps/worker at startup. Every
     * registered handler fires for every published runId; the worker's own
     * in-memory controller map (it's the only thing that knows which runs
     * *this* worker owns) decides whether to actually act on it.
     */
    onCancel(handler: (runId: string) => void): void {
        this.handlers.add(handler);
        if (this.subscriber) return;

        this.subscriber = buildRedisConnection();
        this.subscriber.on("message", (_channel: string, runId: string) => {
            for (const h of this.handlers) h(runId);
        });
        this.subscriber
            .subscribe(CANCEL_CHANNEL)
            .catch((err) => this.log.error(`Failed to subscribe to "${CANCEL_CHANNEL}": ${(err as Error).message}`));
    }

    async onModuleDestroy(): Promise<void> {
        await this.publisher.quit().catch(() => {});
        await this.subscriber?.quit().catch(() => {});
    }
}
