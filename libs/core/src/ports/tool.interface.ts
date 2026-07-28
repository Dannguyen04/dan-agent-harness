// §3.4 of the design.
//
// Why ToolOutcome instead of throwing? In an agent loop, a 404 from a search
// tool is not an error condition — it's information the model needs in order
// to try a different query. Modelling it as a return value forces you to
// design the message the model will read. Modelling it as an exception means
// it gets stringified by accident at some catch site, and the model receives
// "[object Object]".

import type { z } from "zod";
import type { ArtifactRef } from "../domain/message.types";
import type { Principal } from "../domain/run.types";

export interface ToolAnnotations {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean; // safe to re-run after a crash without checking
    requiresApproval: boolean; // suspends the run for human sign-off
    pausesForInput?: boolean; // suspends the run to ask the end user a question (see ask_user)
    timeoutMs: number;
    maxResultChars: number; // overflow → object store + pointer
    requiredScopes: readonly string[];
    taintsContext: boolean; // output is untrusted external text
    costHintUsd?: number;
}

export interface ToolProgressEvent {
    readonly message: string;
    readonly data?: Record<string, unknown>;
}

export interface SecretResolver {
    get(name: string): Promise<string | undefined>;
}

export interface ToolContext {
    readonly runId: string;
    readonly stepIndex: number;
    readonly toolCallId: string;
    readonly principal: Principal;
    readonly signal: AbortSignal;
    readonly logger: { log(msg: string): void; warn(msg: string): void; error(msg: string): void };
    readonly secrets: SecretResolver;
    emit(event: ToolProgressEvent): void;
}

export type ToolErrorCode =
    | "VALIDATION"
    | "PERMISSION"
    | "TIMEOUT"
    | "RATE_LIMIT"
    | "NOT_FOUND"
    | "UPSTREAM"
    | "INTERNAL"
    | "ABORTED";

export interface ToolError {
    code: ToolErrorCode;
    message: string; // goes to the model — must be actionable
    retryable: boolean;
    details?: unknown; // logged only
}

export type ToolOutcome<O = unknown> =
    | { ok: true; value: O; display?: string; artifacts?: ArtifactRef[] }
    | { ok: false; error: ToolError };

export interface ToolDefinition<I = unknown, O = unknown> {
    readonly key: string;
    readonly description: string; // this IS prompt engineering — treat it as such
    // Input param deliberately loosened to `any`: zod schemas with
    // `.default()` fields have a wider _input type (undefined allowed) than
    // their parsed output type `I`, which ToolDefinition only cares about.
    readonly schema: z.ZodType<I, z.ZodTypeDef, any>;
    readonly annotations: ToolAnnotations;
    execute(input: I, ctx: ToolContext): Promise<ToolOutcome<O>>;
}

export interface ToolSpecOut {
    name: string;
    description: string;
    input_schema: Record<string, unknown>;
}

export interface ToolRegistryPort {
    tryGet(key: string): ToolDefinition | undefined;
    jsonSchemaFor(key: string): Record<string, unknown>;
    describeForModel(allowedKeys: readonly string[]): ToolSpecOut[];
    secretsFor(tenantId: string, toolKey: string): SecretResolver;
    /** Full catalogue, ignoring any agent's allowlist — for UI/tooling that
     * needs to show every registered tool (e.g. the agent-creation form's
     * tool picker), as opposed to describeForModel's deny-by-default view. */
    listAll(): ToolSpecOut[];
}
