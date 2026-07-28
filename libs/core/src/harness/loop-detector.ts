// §6.7 of the design.
//
// A softer variant worth considering: on the second repeat, inject a nudge
// as the tool result ("You have already called this with identical
// arguments and received the same answer. Change your approach.") and only
// abort on the third. Cheaper than a failed run, and models usually
// recover. (Left as a follow-up — Phase 1 aborts on threshold.)

import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { LoopStalledError } from "../domain/errors";
import { isToolUse } from "../domain/message.types";
import type { ToolUseBlock } from "../domain/message.types";
import type { RunContext } from "../ports/harness.interface";
import { RUN_REPOSITORY } from "../ports/tokens";
import type { RunRepository } from "../ports/run-repository.interface";

function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys
        .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
        .join(",")}}`;
}

@Injectable()
export class LoopDetector {
    private static readonly WINDOW = 6;
    private static readonly THRESHOLD = 3;

    constructor(@Inject(RUN_REPOSITORY) private readonly runs: RunRepository) {}

    assertProgress(ctx: RunContext, toolUses: ToolUseBlock[]): void {
        for (const use of toolUses) {
            const fp = LoopDetector.fingerprint(use.name, use.input);

            ctx.recentCallFingerprints.push(fp);
            if (ctx.recentCallFingerprints.length > LoopDetector.WINDOW) {
                ctx.recentCallFingerprints.shift();
            }

            const repeats = ctx.recentCallFingerprints.filter((f) => f === fp).length;
            if (repeats >= LoopDetector.THRESHOLD) {
                throw new LoopStalledError(
                    `Tool "${use.name}" called ${repeats} times with identical arguments — no progress`,
                    { runId: ctx.runId, toolName: use.name },
                );
            }
        }
    }

    /**
     * Reconstructs the sliding window from the persisted transcript on
     * resume. Without this, a worker restart silently zeroes the repetition
     * counter — the exact same escape hatch that hits `consecutiveToolErrors`
     * if that field isn't rehydrated either. Both must survive a crash for
     * the guard to mean anything.
     */
    async hydrateFingerprints(runId: string): Promise<string[]> {
        const blocks = await this.runs.recentToolUseBlocks(runId, LoopDetector.WINDOW);
        return blocks
            .filter(isToolUse)
            .slice(-LoopDetector.WINDOW)
            .map((u) => LoopDetector.fingerprint(u.name, u.input));
    }

    private static fingerprint(name: string, input: unknown): string {
        return createHash("sha256")
            .update(name)
            .update(stableStringify(input))
            .digest("hex")
            .slice(0, 16);
    }
}
