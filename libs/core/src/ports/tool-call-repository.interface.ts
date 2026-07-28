export interface CreateToolCallInput {
    id: string;
    runId: string;
    messageId: string;
    stepIndex: number;
    toolKey: string;
    args: unknown;
}

export type ToolCallStatus =
    | "PENDING"
    | "RUNNING"
    | "SUCCEEDED"
    | "FAILED"
    | "REJECTED"
    | "TIMED_OUT";

export interface CompleteToolCallInput {
    status: ToolCallStatus;
    result: unknown;
    error: unknown;
    durationMs: number;
    artifactRef?: string;
}

export interface ToolCallRepository {
    createMany(calls: CreateToolCallInput[]): Promise<void>;
    markRunning(runId: string, id: string, startedAtMs: number): Promise<void>;
    complete(runId: string, id: string, data: CompleteToolCallInput): Promise<void>;
}
