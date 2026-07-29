import type { AgentDefinition } from "../domain/agent.types";
import type { AgentPolicy } from "../domain/agent-policy.interface";
import type { RunContext } from "./harness.interface";

export interface Clock {
    now(): number;
}

export interface PolicyResolver {
    resolve(agent: AgentDefinition): AgentPolicy;
}

export interface PendingToolCall {
    id: string;
    toolKey: string;
    args: unknown;
    stepIndex: number;
}

export type ApprovalDecision =
    | { state: "pending" }
    | { state: "approved" }
    | { state: "rejected"; reason?: string };

export interface ApprovalService {
    checkOrRequest(ctx: RunContext, call: PendingToolCall): Promise<ApprovalDecision>;
}

export interface PendingClarification {
    id: string;
    question: string;
    options: string[];
    allowFreeText: boolean;
}

export interface ClarificationService {
    request(
        ctx: RunContext,
        call: PendingToolCall,
        args: { question: string; options?: string[]; allowFreeText: boolean },
    ): Promise<PendingClarification>;
}

export interface ArtifactStore {
    put(key: string, content: string): Promise<string>;
    get(key: string): Promise<string>;
    putBinary(key: string, data: Buffer, mediaType: string): Promise<string>;
    getBinary(key: string): Promise<{ data: Buffer; mediaType: string }>;
}
