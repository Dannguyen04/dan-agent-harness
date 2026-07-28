import IORedis from "ioredis";

/**
 * BullMQ requires `maxRetriesPerRequest: null` on the underlying ioredis
 * connection — it manages its own retry/blocking-command semantics and
 * throws at startup otherwise. One fresh connection per Queue/Worker
 * instance, per BullMQ's own recommendation (no shared singleton).
 */
export function buildRedisConnection(): IORedis {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    return new IORedis(url, { maxRetriesPerRequest: null });
}
