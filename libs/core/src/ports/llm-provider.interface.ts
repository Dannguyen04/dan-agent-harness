// §3.6 of the design.

import type { AgentMessage, ContentBlock } from "../domain/message.types";

export interface SystemBlock {
    type: "text";
    text: string;
    cacheControl?: { type: "ephemeral" };
}

export interface ToolSpec {
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
}

export interface LlmRequest {
    model: string;
    system: string | SystemBlock[]; // array enables cache breakpoints
    messages: AgentMessage[];
    tools: ToolSpec[];
    maxTokens: number;
    temperature?: number;
    stopSequences?: string[];
    signal: AbortSignal;
}

export type StopReason =
    | "end_turn"
    | "tool_use"
    | "max_tokens"
    | "stop_sequence"
    | "refusal";

export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
}

export interface LlmResponse {
    blocks: ContentBlock[];
    stopReason: StopReason;
    usage: TokenUsage;
    model: string;
    providerRequestId?: string; // for support escalations
    latencyMs: number;
}

export type LlmStreamEvent =
    | { type: "block_start"; index: number; block: Partial<ContentBlock> }
    | { type: "block_delta"; index: number; delta: string }
    | { type: "block_stop"; index: number }
    | { type: "message_stop"; response: LlmResponse };

export interface LlmProvider {
    readonly name: string;
    complete(req: LlmRequest): Promise<LlmResponse>;
    stream(req: LlmRequest): AsyncIterable<LlmStreamEvent>;
    countTokens(
        req: Pick<LlmRequest, "model" | "system" | "messages" | "tools">,
    ): Promise<number>;
}

export interface LlmProviderFactory {
    /**
     * Resolves a ready-to-call LlmProvider for one agent's (provider,
     * credentialRef) pair, scoped to tenantId. Async because real credential
     * resolution (a vault, a secrets table) is I/O; the Phase 1 env-based
     * resolver just doesn't need to await anything.
     */
    for(provider: string, tenantId: string, credentialRef?: string): Promise<LlmProvider>;
}
