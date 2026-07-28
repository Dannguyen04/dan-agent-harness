import { describe, expect, it } from "vitest";
import { LoopStalledError } from "../domain/errors";
import type { ToolUseBlock } from "../domain/message.types";
import { InMemoryHarnessStore, buildAgentDefinition, buildRunContext } from "../testing/fixtures";
import { LoopDetector } from "./loop-detector";

function use(id: string, name: string, input: unknown): ToolUseBlock {
    return { type: "tool_use", id, name, input };
}

describe("LoopDetector", () => {
    it("allows up to two identical calls but trips on the third", () => {
        const detector = new LoopDetector(new InMemoryHarnessStore());
        const ctx = buildRunContext();

        expect(() => detector.assertProgress(ctx, [use("1", "search", { q: "a" })])).not.toThrow();
        expect(() => detector.assertProgress(ctx, [use("2", "search", { q: "a" })])).not.toThrow();
        expect(() => detector.assertProgress(ctx, [use("3", "search", { q: "a" })])).toThrow(LoopStalledError);
    });

    it("does not count calls with different arguments as repeats", () => {
        const detector = new LoopDetector(new InMemoryHarnessStore());
        const ctx = buildRunContext();

        expect(() => detector.assertProgress(ctx, [use("1", "search", { q: "a" })])).not.toThrow();
        expect(() => detector.assertProgress(ctx, [use("2", "search", { q: "b" })])).not.toThrow();
        expect(() => detector.assertProgress(ctx, [use("3", "search", { q: "a" })])).not.toThrow();
    });

    it("forgets calls once they slide out of the 6-call window", () => {
        const detector = new LoopDetector(new InMemoryHarnessStore());
        const ctx = buildRunContext();

        detector.assertProgress(ctx, [use("1", "search", { q: "a" })]);
        detector.assertProgress(ctx, [use("2", "search", { q: "a" })]); // 2 occurrences — still fine
        detector.assertProgress(ctx, [use("3", "search", { q: "b" })]);
        detector.assertProgress(ctx, [use("4", "search", { q: "c" })]);
        detector.assertProgress(ctx, [use("5", "search", { q: "d" })]);
        detector.assertProgress(ctx, [use("6", "search", { q: "e" })]); // window now full (6)
        detector.assertProgress(ctx, [use("7", "search", { q: "f" })]); // evicts the oldest "a"

        // Only one "a" occurrence remains in the window — a second shouldn't trip yet.
        expect(() => detector.assertProgress(ctx, [use("8", "search", { q: "a" })])).not.toThrow();
    });

    it("hydrateFingerprints rebuilds the window from the persisted transcript on resume", async () => {
        const store = new InMemoryHarnessStore();
        const agent = buildAgentDefinition();
        store.seedRun({ id: "run-1", agent });
        store.seedMessage("run-1", "assistant", [use("1", "search", { q: "a" })]);
        store.seedMessage("run-1", "assistant", [use("2", "search", { q: "b" })]);
        const detector = new LoopDetector(store);

        const fingerprints = await detector.hydrateFingerprints("run-1");

        expect(fingerprints).toHaveLength(2);
        expect(fingerprints[0]).not.toBe(fingerprints[1]);
    });
});
