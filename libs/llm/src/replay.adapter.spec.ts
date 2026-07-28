import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmProvider, LlmRequest, LlmResponse } from "@harness/core";
import { ReplayAdapter } from "./replay.adapter";

function req(overrides: Partial<LlmRequest> = {}): LlmRequest {
    return {
        model: "test-model",
        system: "sys",
        messages: [],
        tools: [],
        maxTokens: 100,
        signal: new AbortController().signal,
        ...overrides,
    };
}

function res(text: string): LlmResponse {
    return {
        blocks: [{ type: "text", text }],
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        model: "test-model",
        latencyMs: 1,
    };
}

describe("ReplayAdapter", () => {
    let dir: string;
    afterEach(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("throws when no fixture exists and no recorder is configured", async () => {
        dir = mkdtempSync(join(tmpdir(), "replay-"));
        const adapter = new ReplayAdapter({ fixturesDir: dir });
        await expect(adapter.complete(req())).rejects.toThrow(/No recorded fixture/);
    });

    it("records a response on first call and replays it byte-identical afterwards", async () => {
        dir = mkdtempSync(join(tmpdir(), "replay-"));
        let calls = 0;
        const recorder: LlmProvider = {
            name: "recorder",
            async complete() {
                calls++;
                return res("recorded answer");
            },
            async *stream() {},
            async countTokens() {
                return 0;
            },
        };
        const adapter = new ReplayAdapter({ fixturesDir: dir, record: recorder });
        const request = req();

        const first = await adapter.complete(request);
        const second = await adapter.complete(request);

        expect(first).toEqual(second);
        expect(first.blocks[0]).toEqual({ type: "text", text: "recorded answer" });
        expect(calls).toBe(1); // the second call was served from disk, not the recorder
    });

    it("hashes by (model, system, messages, tools) — a different request misses the fixture", async () => {
        dir = mkdtempSync(join(tmpdir(), "replay-"));
        const recorder: LlmProvider = {
            name: "recorder",
            async complete(r) {
                return res(`answer for ${r.model}`);
            },
            async *stream() {},
            async countTokens() {
                return 0;
            },
        };
        const adapter = new ReplayAdapter({ fixturesDir: dir, record: recorder });

        await adapter.complete(req({ model: "model-a" }));
        const b = await adapter.complete(req({ model: "model-b" }));
        const a = await adapter.complete(req({ model: "model-a" }));

        expect(a.blocks[0]).toEqual({ type: "text", text: "answer for model-a" });
        expect(b.blocks[0]).toEqual({ type: "text", text: "answer for model-b" });
    });

    it("stream() yields the same content as complete() as start/stop events", async () => {
        dir = mkdtempSync(join(tmpdir(), "replay-"));
        const recorder: LlmProvider = {
            name: "recorder",
            async complete() {
                return res("streamed");
            },
            async *stream() {},
            async countTokens() {
                return 0;
            },
        };
        const adapter = new ReplayAdapter({ fixturesDir: dir, record: recorder });

        const events = [];
        for await (const event of adapter.stream(req())) events.push(event);

        expect(events[0]).toMatchObject({ type: "block_start", index: 0 });
        expect(events.at(-1)).toMatchObject({ type: "message_stop" });
    });
});
