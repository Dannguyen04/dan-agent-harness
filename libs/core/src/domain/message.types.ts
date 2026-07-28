// Provider-agnostic message model. §3.1 of the design.
//
// Anthropic, OpenAI, and Gemini all encode tool calls differently.
// Normalising at the boundary means the loop, the memory layer, the trace
// viewer, and the eval graders each need exactly one implementation.
// Adapters translate on the way in and out.

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface ArtifactRef {
    readonly id: string;
    readonly key: string;
    readonly mediaType?: string;
    readonly bytes?: number;
}

export type ContentBlock =
    | { type: "text"; text: string }
    | { type: "thinking"; text: string; signature?: string }
    | { type: "image"; mediaType: string; dataRef: string }
    | {
          type: "tool_use";
          id: string;
          name: string;
          input: unknown;
          // Opaque, provider-specific and provider-required round-trip data
          // attached to a tool call — e.g. Gemini's thoughtSignature, which
          // MUST be echoed back unchanged on the next turn or the API
          // rejects the request. Anthropic/OpenAI leave this unset.
          signature?: string;
      }
    | {
          type: "tool_result";
          toolUseId: string;
          content: ContentBlock[];
          isError: boolean;
          truncated?: { originalBytes: number; artifactId: string };
      };

export interface AgentMessage {
    readonly id: string;
    readonly runId: string;
    readonly seq: number; // monotonic per run — the resumption cursor
    readonly role: MessageRole;
    readonly blocks: readonly ContentBlock[];
    readonly tokenCount: number | null; // cached; counting is not free
    readonly createdAt: Date;
    readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface DraftMessage {
    readonly role: MessageRole;
    readonly blocks: readonly ContentBlock[];
    readonly metadata?: Readonly<Record<string, unknown>>;
}

export type ToolUseBlock = Extract<ContentBlock, { type: "tool_use" }>;

export function isToolUse(
    block: ContentBlock,
): block is Extract<ContentBlock, { type: "tool_use" }> {
    return block.type === "tool_use";
}

export function isToolResult(
    block: ContentBlock,
): block is Extract<ContentBlock, { type: "tool_result" }> {
    return block.type === "tool_result";
}

export function isText(
    block: ContentBlock,
): block is Extract<ContentBlock, { type: "text" }> {
    return block.type === "text";
}
