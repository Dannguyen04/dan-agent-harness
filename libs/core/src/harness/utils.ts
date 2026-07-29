import type { ContentBlock } from "../domain/message.types";
import { serializeError } from "../domain/errors";
import type { ToolOutcome } from "../ports/tool.interface";

const SECRET_KEY_PATTERN = /token|secret|password|api[_-]?key|authorization/i;

/** Redacts likely-sensitive argument fields before they're persisted in a span. */
export function redact(args: unknown): unknown {
    if (args === null || typeof args !== "object") return args;
    if (Array.isArray(args)) return args.map(redact);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
        out[k] = SECRET_KEY_PATTERN.test(k) ? "[redacted]" : redact(v);
    }
    return out;
}

export function mapErrorStatus(
    code: string,
): "FAILED" | "TIMED_OUT" | "REJECTED" {
    if (code === "TIMEOUT") return "TIMED_OUT";
    if (code === "PERMISSION" || code === "ABORTED") return "REJECTED";
    return "FAILED";
}

/** Never leak stack traces or internal details into model-visible text. */
export function sanitizeForModel(err: unknown): string {
    const serialized = serializeError(err);
    return serialized.message || "Unknown error";
}

export interface DispatchResult {
    toolCallId: string;
    toolKey: string;
    outcome: ToolOutcome;
    suspend?: { approvalId: string };
    awaitingInput?: { clarificationId: string };
}

export function toToolResultBlock(r: DispatchResult): ContentBlock {
    const content: ContentBlock[] = r.outcome.ok
        ? [{ type: "text", text: formatToolValue(r.outcome) }]
        : [{ type: "text", text: r.outcome.error.message }];

    if (r.outcome.ok) {
        for (const artifact of r.outcome.artifacts ?? []) {
            if (artifact.mediaType?.startsWith("image/")) {
                content.push({ type: "image", mediaType: artifact.mediaType, dataRef: artifact.key });
            }
        }
    }

    return {
        type: "tool_result",
        toolUseId: r.toolCallId,
        isError: !r.outcome.ok,
        content,
    };
}

function formatToolValue(outcome: Extract<ToolOutcome, { ok: true }>): string {
    if (outcome.display) return outcome.display;
    if (typeof outcome.value === "string") return outcome.value;
    return JSON.stringify(outcome.value);
}

/**
 * Cheap chars/4 heuristic, shared by every layer that needs a tokenCount
 * before persisting a message (memory writes, run launches) without pulling
 * in a real tokenizer. Good enough to drive eviction decisions in the
 * context compiler; a real tokenizer is a Phase 4 accuracy concern.
 */
export function estimateBlocksTokens(blocks: readonly ContentBlock[]): number {
    return Math.ceil(JSON.stringify(blocks).length / 4);
}
