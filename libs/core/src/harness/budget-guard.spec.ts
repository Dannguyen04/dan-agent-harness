import { describe, expect, it } from "vitest";
import { BudgetExceededError } from "../domain/errors";
import { buildAgentDefinition, buildRunContext } from "../testing/fixtures";
import { BudgetGuard } from "./budget-guard";

describe("BudgetGuard", () => {
    const guard = new BudgetGuard();

    it("passes when every dimension is within limits", () => {
        const ctx = buildRunContext({ stepIndex: 0, costUsd: 0, startedAt: Date.now() });
        expect(() => guard.assertWithinLimits(ctx)).not.toThrow();
    });

    it("trips on step count", () => {
        const agent = buildAgentDefinition({ limits: { maxSteps: 3 } });
        const ctx = buildRunContext({ agent, stepIndex: 3 });
        expect(() => guard.assertWithinLimits(ctx)).toThrow(BudgetExceededError);
    });

    it("trips on cost, reporting the 'cost' dimension", () => {
        const agent = buildAgentDefinition({ limits: { maxCostUsd: 1 } });
        const ctx = buildRunContext({ agent, costUsd: 1.5 });
        expect.assertions(2);
        try {
            guard.assertWithinLimits(ctx);
        } catch (err) {
            expect(err).toBeInstanceOf(BudgetExceededError);
            expect((err as BudgetExceededError).dimension).toBe("cost");
        }
    });

    it("trips on wall clock, but excludes time spent suspended (e.g. AWAITING_INPUT)", () => {
        const agent = buildAgentDefinition({ limits: { maxWallClockMs: 1_000 } });
        const longAgo = Date.now() - 5_000;

        const trippedCtx = buildRunContext({ agent, startedAt: longAgo, suspendedMs: 0 });
        expect(() => guard.assertWithinLimits(trippedCtx)).toThrow(BudgetExceededError);

        // Same elapsed wall-clock, but most of it was spent suspended — a
        // human deciding how to answer shouldn't burn the agent's own budget.
        const forgivenCtx = buildRunContext({ agent, startedAt: longAgo, suspendedMs: 4_500 });
        expect(() => guard.assertWithinLimits(forgivenCtx)).not.toThrow();
    });

    it("tokenBudget reserves space for output and system prompt", () => {
        const agent = buildAgentDefinition({ model: { contextWindow: 10_000, maxOutputTokens: 1_000 } });
        const ctx = buildRunContext({ agent });
        const budget = guard.tokenBudget(ctx);
        expect(budget.available).toBe(10_000 - 1_000 - 2_000);
    });
});
