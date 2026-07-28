export type RunStatus =
    | "PENDING"
    | "RUNNING"
    | "AWAITING_APPROVAL"
    | "AWAITING_INPUT"
    | "COMPLETED"
    | "FAILED"
    | "CANCELLED"
    | "BUDGET_EXCEEDED"
    | "STALLED";

export interface Principal {
    readonly id: string;
    readonly tenantId: string;
    readonly scopes: readonly string[];
}

export interface SerializedError {
    readonly name: string;
    readonly code?: string;
    readonly message: string;
    readonly context?: Record<string, unknown>;
    readonly stack?: string;
}

export interface RunResult {
    status: RunStatus;
    output: unknown | null;
    steps: number;
    costUsd: number;
    error?: SerializedError;
}
