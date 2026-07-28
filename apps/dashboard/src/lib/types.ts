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

export interface RunDetail extends RunSummary {
    input: { text: string };
    output: unknown;
    error: { message: string; code?: string } | null;
    messages: MessageRow[];
    toolCalls: ToolCallRow[];
    children: RunSummary[];
    delegatedFromRunId: string | null;
    delegationDepth: number;
    pendingClarification: PendingClarification | null;
}
