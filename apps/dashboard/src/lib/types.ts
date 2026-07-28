// Dashboard-local response shapes, matching what apps/api's controllers
// actually return (see apps/api/src/{runs,agents,credentials,tools}).
// RunStatus/ContentBlock are pulled from @harness/core as type-only imports
// — erased at build time, so none of that package's NestJS runtime code
// ends up in the browser bundle.
import type { ContentBlock, RunStatus } from "@harness/core";

export interface AgentVersionSummary {
    id: string;
    version: number;
    systemPrompt: string;
    modelConfig: { provider: string; model: string; temperature?: number; maxOutputTokens?: number; contextWindow?: number };
    toolKeys: string[];
    credentialRef: string | null;
    limits: Record<string, number>;
    memoryPolicy: Record<string, unknown>;
    createdAt: string;
}

export interface Agent {
    id: string;
    key: string;
    name: string;
    description: string | null;
    archived: boolean;
    createdAt: string;
    versions: AgentVersionSummary[];
}

export interface CredentialSummary {
    ref: string;
    provider: string;
    baseUrl: string | null;
    maskedKey: string;
    updatedAt: string;
}

export interface ToolSpec {
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
}

export interface MessageRow {
    id: string;
    seq: number;
    role: string;
    blocks: ContentBlock[];
    createdAt: string;
}

export interface ToolCallRow {
    id: string;
    toolKey: string;
    args: unknown;
    status: string;
    result: unknown;
    error: unknown;
    durationMs: number | null;
}

export interface RunSummary {
    id: string;
    status: RunStatus;
    totalCostUsd: string;
    stepIndex: number;
    createdAt: string;
    agentVersion: { agent: { key: string; name: string } };
}

export interface PendingClarification {
    id: string;
    question: string;
    options: string[];
    allowFreeText: boolean;
}

export interface SpanRow {
    id: string;
    parentId: string | null;
    name: string;
    kind: string;
    status: string;
    attributes: Record<string, unknown>;
    startedAt: string;
    endedAt: string | null;
    durationMs: number | null;
}

export interface UsageEventRow {
    id: string;
    spanId: string | null;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    costUsd: string;
    createdAt: string;
}

export interface RunTrace {
    runId: string;
    spans: SpanRow[];
    usageEvents: UsageEventRow[];
    summary: {
        totalCostUsd: number;
        totalDurationMs: number | null;
        byKind: Array<{ kind: string; count: number; durationMs: number }>;
        byModel: Array<{ model: string; count: number; costUsd: number; inputTokens: number; outputTokens: number }>;
    };
}

export interface RunDetail extends RunSummary {
    input: { text: string };
    output: unknown;
    error: { message: string; code?: string } | null;
    messages: MessageRow[];
    toolCalls: ToolCallRow[];
    children: RunSummary[];
    delegatedFromRunId: string | null;
    delegationDepth: number;
    followUpFromRunId: string | null;
    pendingClarification: PendingClarification | null;
}
