// One provider adapter, per Phase 1 scope. §3.6 / §4 (libs/llm/anthropic.adapter.ts).
//
// Anthropic, OpenAI, and Gemini all encode tool calls differently.
// Normalising at the boundary (here) means the loop, memory layer, trace
// viewer, and eval graders each need exactly one implementation.

import { Logger } from "@nestjs/common";
import Anthropic from "@anthropic-ai/sdk";
import {
    ContextOverflowError,
    ProviderFatalError,
    ProviderTransientError,
    type AgentMessage,
    type ArtifactStore,
    type ContentBlock,
    type LlmProvider,
    type LlmRequest,
    type LlmResponse,
    type LlmStreamEvent,
    type StopReason,
    type SystemBlock,
} from "@harness/core";

type AnthropicImageParam = { type: "image"; source: { type: "base64"; media_type: string; data: string } };

type AnthropicContentParam =
    | { type: "text"; text: string; cache_control?: { type: "ephemeral" } }
    | { type: "tool_use"; id: string; name: string; input: unknown }
    | { type: "tool_result"; tool_use_id: string; content: (AnthropicContentParam & { type: "text" | "image" })[]; is_error: boolean }
    | AnthropicImageParam;

async function toAnthropicImageParam(
    b: Extract<ContentBlock, { type: "image" }>,
    artifacts: ArtifactStore,
): Promise<AnthropicImageParam> {
    const { data, mediaType } = await artifacts.getBinary(b.dataRef);
    return { type: "image", source: { type: "base64", media_type: mediaType || b.mediaType, data: data.toString("base64") } };
}

async function toAnthropicToolResultContent(
    blocks: readonly ContentBlock[],
    artifacts: ArtifactStore,
): Promise<(AnthropicContentParam & { type: "text" | "image" })[]> {
    return Promise.all(
        blocks.map(async (c): Promise<AnthropicContentParam & { type: "text" | "image" }> => {
            if (c.type === "text") return { type: "text", text: c.text };
            if (c.type === "image") return toAnthropicImageParam(c, artifacts);
            return { type: "text", text: JSON.stringify(c) };
        }),
    );
}

async function toAnthropicContent(blocks: readonly ContentBlock[], artifacts: ArtifactStore): Promise<AnthropicContentParam[]> {
    return Promise.all(
        blocks.map((b): Promise<AnthropicContentParam> | AnthropicContentParam => {
            switch (b.type) {
                case "text":
                    return { type: "text", text: b.text };
                case "tool_use":
                    return { type: "tool_use", id: b.id, name: b.name, input: b.input };
                case "tool_result":
                    return toAnthropicToolResultContent(b.content, artifacts).then((content) => ({
                        type: "tool_result" as const,
                        tool_use_id: b.toolUseId,
                        is_error: b.isError,
                        content,
                    }));
                case "image":
                    return toAnthropicImageParam(b, artifacts);
                case "thinking":
                    return { type: "text", text: b.text };
            }
        }),
    );
}

async function toAnthropicMessages(messages: AgentMessage[], artifacts: ArtifactStore): Promise<Anthropic.MessageParam[]> {
    return Promise.all(
        messages
            .filter((m) => m.role === "user" || m.role === "assistant")
            .map(async (m) => ({
                role: m.role as "user" | "assistant",
                content: (await toAnthropicContent(m.blocks, artifacts)) as unknown as Anthropic.MessageParam["content"],
            })),
    );
}

function fromAnthropicContent(blocks: Anthropic.ContentBlock[]): ContentBlock[] {
    return blocks.map((b): ContentBlock => {
        if (b.type === "text") return { type: "text", text: b.text };
        if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input };
        // Extended-thinking blocks, if enabled later, fall through here.
        return { type: "text", text: JSON.stringify(b) };
    });
}

function mapStopReason(reason: Anthropic.Message["stop_reason"]): StopReason {
    switch (reason) {
        case "tool_use":
            return "tool_use";
        case "max_tokens":
            return "max_tokens";
        case "stop_sequence":
            return "stop_sequence";
        case "end_turn":
        default:
            return "end_turn";
    }
}

// Not @Injectable(): ProviderFactory constructs one instance per resolved
// credential (`new AnthropicAdapter(...)`), not one NestJS-managed
// singleton — two agents on "anthropic" can hold different API keys.
export class AnthropicAdapter implements LlmProvider {
    readonly name = "anthropic";
    private readonly log = new Logger(AnthropicAdapter.name);
    private readonly client: Anthropic;

    constructor(
        credential: { apiKey: string },
        private readonly artifacts: ArtifactStore,
    ) {
        this.client = new Anthropic({ apiKey: credential.apiKey });
    }

    async complete(req: LlmRequest): Promise<LlmResponse> {
        const started = Date.now();
        try {
            const response = await this.client.messages.create(
                {
                    model: req.model,
                    system: toSystemParam(req.system),
                    messages: await toAnthropicMessages(req.messages, this.artifacts),
                    tools: req.tools.map((t) => ({
                        name: t.name,
                        description: t.description,
                        input_schema: t.input_schema as Anthropic.Tool.InputSchema,
                    })),
                    max_tokens: req.maxTokens,
                    temperature: req.temperature,
                    stop_sequences: req.stopSequences,
                },
                { signal: req.signal },
            );

            return {
                blocks: fromAnthropicContent(response.content),
                stopReason: mapStopReason(response.stop_reason),
                usage: {
                    inputTokens: response.usage.input_tokens,
                    outputTokens: response.usage.output_tokens,
                    cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
                    cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
                },
                model: response.model,
                providerRequestId: response._request_id ?? undefined,
                latencyMs: Date.now() - started,
            };
        } catch (err) {
            throw this.classify(err);
        }
    }

    async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
        // Not exercised by the synchronous Phase 1 loop; kept minimal and
        // correct rather than fully-featured (no incremental JSON parsing
        // of partial tool_use input yet).
        const response = await this.complete(req);
        for (const [index, block] of response.blocks.entries()) {
            yield { type: "block_start", index, block };
            yield { type: "block_stop", index };
        }
        yield { type: "message_stop", response };
    }

    async countTokens(
        req: Pick<LlmRequest, "model" | "system" | "messages" | "tools">,
    ): Promise<number> {
        try {
            const res = await this.client.messages.countTokens({
                model: req.model,
                system: toSystemParam(req.system),
                messages: await toAnthropicMessages(req.messages, this.artifacts),
                tools: req.tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: t.input_schema as Anthropic.Tool.InputSchema,
                })),
            });
            return res.input_tokens;
        } catch (err) {
            this.log.warn(`countTokens failed, falling back to estimate: ${(err as Error).message}`);
            return Math.ceil(JSON.stringify(req.messages).length / 4);
        }
    }

    private classify(err: unknown): Error {
        if (err instanceof Anthropic.APIError) {
            const status = err.status;
            const message = err.message ?? "Anthropic API error";

            if (status === 400 && /prompt is too long|maximum context length/i.test(message)) {
                return new ContextOverflowError(message);
            }
            if (status === 401 || status === 403 || status === 400) {
                return new ProviderFatalError(message, { status });
            }
            if (status === 429) {
                const retryAfterHeader = err.headers?.["retry-after"];
                const retryAfterMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 : undefined;
                return new ProviderTransientError(message, retryAfterMs, { status });
            }
            if (status && status >= 500) {
                return new ProviderTransientError(message, undefined, { status });
            }
            return new ProviderFatalError(message, { status });
        }
        if (err instanceof Error && err.name === "AbortError") {
            throw err; // let the run-cancellation path handle it upstream
        }
        return new ProviderTransientError(err instanceof Error ? err.message : String(err));
    }
}

function toSystemParam(system: string | SystemBlock[]): string | Anthropic.TextBlockParam[] {
    if (typeof system === "string") return system;
    return system.map((s) => ({
        type: "text",
        text: s.text,
        cache_control: s.cacheControl,
    }));
}
