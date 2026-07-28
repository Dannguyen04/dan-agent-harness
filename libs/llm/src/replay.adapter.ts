// §4 / §11 of the design: "Record real provider responses into
// test/fixtures/llm/ and add a ReplayAdapter implementing LlmProvider that
// serves them by request hash. The entire loop then becomes deterministically
// testable — error recovery, budget enforcement, compaction, loop detection —
// with no network and no cost. This is the highest-ROI test infrastructure in
// the whole project; build it in Phase 1 while the surface is small."

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from "@harness/core";

function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys
        .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
        .join(",")}}`;
}

export interface ReplayAdapterOptions {
    fixturesDir: string;
    /** If set and a fixture is missing, this provider is called and the response is recorded to disk. */
    record?: LlmProvider;
}

/**
 * Deterministic "VCR" adapter. Hashes the (model, system, messages, tools)
 * tuple of a request and serves a recorded response for that hash — no
 * network, no cost, byte-identical across runs.
 */
export class ReplayAdapter implements LlmProvider {
    readonly name = "replay";

    constructor(private readonly opts: ReplayAdapterOptions) {}

    async complete(req: LlmRequest): Promise<LlmResponse> {
        const key = this.hash(req);
        const file = join(this.opts.fixturesDir, `${key}.json`);

        if (existsSync(file)) {
            return JSON.parse(readFileSync(file, "utf8")) as LlmResponse;
        }
        if (!this.opts.record) {
            throw new Error(
                `No recorded fixture for request hash "${key}" in ${this.opts.fixturesDir}. ` +
                    `Construct a ReplayAdapter with { record: <a real provider> } once to capture it.`,
            );
        }

        const response = await this.opts.record.complete(req);
        mkdirSync(this.opts.fixturesDir, { recursive: true });
        writeFileSync(file, JSON.stringify(response, null, 2));
        return response;
    }

    async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
        const response = await this.complete(req);
        for (const [index, block] of response.blocks.entries()) {
            yield { type: "block_start", index, block };
            yield { type: "block_stop", index };
        }
        yield { type: "message_stop", response };
    }

    async countTokens(req: Pick<LlmRequest, "model" | "system" | "messages" | "tools">): Promise<number> {
        return Math.ceil(JSON.stringify(req.messages).length / 4);
    }

    private hash(req: LlmRequest): string {
        const normalized = {
            model: req.model,
            system: req.system,
            messages: req.messages.map((m) => ({ role: m.role, blocks: m.blocks })),
            tools: req.tools,
        };
        return createHash("sha256").update(stableStringify(normalized)).digest("hex").slice(0, 16);
    }
}
