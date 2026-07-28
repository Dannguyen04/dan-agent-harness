// §6.1 of the design. Everything hinges on this distinction: which errors
// does the model see, and which abort the run?

import type { SerializedError } from "./run.types";

export abstract class HarnessError extends Error {
    abstract readonly code: string;
    abstract readonly terminal: boolean; // true ⇒ abort run, false ⇒ model can recover
    constructor(
        message: string,
        readonly context: Record<string, unknown> = {},
    ) {
        super(message);
        this.name = new.target.name;
        Error.captureStackTrace?.(this, new.target);
    }
}

/** Provider said no in a way retrying won't fix (auth, invalid model, content policy). */
export class ProviderFatalError extends HarnessError {
    readonly code = "PROVIDER_FATAL";
    readonly terminal = true;
}

/** Transient: 429, 500, 529, socket hang-up. Retried with backoff. */
export class ProviderTransientError extends HarnessError {
    readonly code = "PROVIDER_TRANSIENT";
    readonly terminal = false;
    constructor(
        msg: string,
        readonly retryAfterMs?: number,
        ctx: Record<string, unknown> = {},
    ) {
        super(msg, ctx);
    }
}

/** Prompt exceeded the window. Triggers forced compaction + one retry. */
export class ContextOverflowError extends HarnessError {
    readonly code = "CONTEXT_OVERFLOW";
    readonly terminal = false;
}

export class BudgetExceededError extends HarnessError {
    readonly code = "BUDGET_EXCEEDED";
    readonly terminal = true;
    constructor(
        readonly dimension: "cost" | "steps" | "time" | "tokens",
        msg: string,
    ) {
        super(msg);
    }
}

export class RunCancelledError extends HarnessError {
    readonly code = "RUN_CANCELLED";
    readonly terminal = true;
}

/** Not an error — a control-flow signal that suspends the run. */
export class ApprovalRequiredSignal extends HarnessError {
    readonly code = "APPROVAL_REQUIRED";
    readonly terminal = false;
    constructor(
        readonly toolCallId: string,
        readonly approvalId: string,
    ) {
        super(`Approval required for tool call ${toolCallId}`);
    }
}

/** Not an error — a control-flow signal that suspends the run to ask the user a question. */
export class ClarificationRequiredSignal extends HarnessError {
    readonly code = "CLARIFICATION_REQUIRED";
    readonly terminal = false;
    constructor(
        readonly toolCallId: string,
        readonly clarificationId: string,
    ) {
        super(`User input required for tool call ${toolCallId}`);
    }
}

export class LoopStalledError extends HarnessError {
    readonly code = "LOOP_STALLED";
    readonly terminal = true;
}

export function serializeError(err: unknown): SerializedError {
    if (err instanceof HarnessError) {
        return {
            name: err.name,
            code: err.code,
            message: err.message,
            context: err.context,
            stack: err.stack,
        };
    }
    if (err instanceof Error) {
        return { name: err.name, message: err.message, stack: err.stack };
    }
    return { name: "UnknownError", message: String(err) };
}
