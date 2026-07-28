// §6.8 of the design.

import { Injectable } from "@nestjs/common";
import { BudgetExceededError } from "../domain/errors";
import type { RunContext } from "../ports/harness.interface";
import type { TokenBudget } from "../ports/memory.interface";

@Injectable()
export class BudgetGuard {
    assertWithinLimits(ctx: RunContext): void {
        const { limits } = ctx.agent;

        if (ctx.stepIndex >= limits.maxSteps) {
            throw new BudgetExceededError(
                "steps",
                `Step limit ${limits.maxSteps} reached`,
            );
        }
        if (ctx.costUsd >= limits.maxCostUsd) {
            throw new BudgetExceededError(
                "cost",
                `Cost $${ctx.costUsd.toFixed(4)} exceeded limit $${limits.maxCostUsd}`,
            );
        }
        // Time spent AWAITING_INPUT/AWAITING_APPROVAL doesn't count — a human
        // deciding how to answer isn't the agent burning its own wall-clock.
        const elapsed = Date.now() - ctx.startedAt - ctx.suspendedMs;
        if (elapsed >= limits.maxWallClockMs) {
            throw new BudgetExceededError(
                "time",
                `Wall clock ${elapsed}ms exceeded ${limits.maxWallClockMs}ms`,
            );
        }
    }

    tokenBudget(ctx: RunContext): TokenBudget {
        const { contextWindow, maxOutputTokens } = ctx.agent.model;
        return {
            contextWindow,
            reserveForOutput: maxOutputTokens,
            reserveForSystem: 2_000,
            get available() {
                return contextWindow - maxOutputTokens - 2_000;
            },
        };
    }
}
