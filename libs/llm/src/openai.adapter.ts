// Covers "openai" and every OpenAI-compatible backend (Groq, DeepSeek,
// OpenRouter, Ollama, ...) — they all speak the same Chat Completions
// shape, so one adapter parameterized by { apiKey, baseUrl } does for all
// of them. ProviderFactory picks the default baseUrl per provider name;
// a credential's own baseUrl (if set) always wins.

import OpenAI from "openai";
import type {
    ChatCompletionContentPartImage,
    ChatCompletionMessageParam,
    ChatCompletionTool,
} from "openai/resources/chat/completions";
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

function systemText(system: string | SystemBlock[]): string {
    return typeof system === "string" ? system : system.map((s) => s.text).join("\n\n");
}

async function toImagePart(
    b: Extract<ContentBlock, { type: "image" }>,
    artifacts: ArtifactStore,
): Promise<ChatCompletionContentPartImage> {
    const { data, mediaType } = await artifacts.getBinary(b.dataRef);
    return { type: "image_url", image_url: { url: `data:${mediaType || b.mediaType};base64,${data.toString("base64")}` } };
}

/** Expands our neutral messages into OpenAI's flatter shape — each
 * tool_result becomes its own {role:'tool'} message (OpenAI has no concept
 * of bundling several tool results under one user turn the way our
 * internal transcript does). OpenAI's tool-role messages cannot carry image
 * parts (text-only per the Chat Completions schema), so any image inside a
 * tool_result is surfaced via a synthetic {role:'user'} message immediately
 * after the tool message — the model still sees it in the same turn. */
async function toOpenAiMessages(
    system: string | SystemBlock[],
    messages: AgentMessage[],
    artifacts: ArtifactStore,
): Promise<ChatCompletionMessageParam[]> {
    const out: ChatCompletionMessageParam[] = [{ role: "system", content: systemText(system) }];

    for (const m of messages) {
        if (m.role !== "user" && m.role !== "assistant") continue;

        const text = m.blocks
            .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
            .map((b) => b.text)
            .join("\n");
        const toolUses = m.blocks.filter((b): b is Extract<ContentBlock, { type: "tool_use" }> => b.type === "tool_use");
        const toolResults = m.blocks.filter(
            (b): b is Extract<ContentBlock, { type: "tool_result" }> => b.type === "tool_result",
        );
        const directImages = m.blocks.filter((b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image");

        if (m.role === "assistant") {
            out.push({
                role: "assistant",
                content: text || null,
                tool_calls: toolUses.length
                    ? toolUses.map((t) => ({
                          id: t.id,
                          type: "function" as const,
                          function: { name: t.name, arguments: JSON.stringify(t.input ?? {}) },
                      }))
                    : undefined,
            });
            continue;
        }

        // role === "user"
        if (directImages.length) {
            const imageParts = await Promise.all(directImages.map((b) => toImagePart(b, artifacts)));
            out.push({ role: "user", content: [...(text ? [{ type: "text" as const, text }] : []), ...imageParts] });
        } else if (text) {
            out.push({ role: "user", content: text });
        }

        for (const tr of toolResults) {
            out.push({
                role: "tool",
                tool_call_id: tr.toolUseId,
                content: tr.content.map((c) => (c.type === "text" ? c.text : c.type === "image" ? "[image below]" : JSON.stringify(c))).join("\n"),
            });

            const images = tr.content.filter((c): c is Extract<ContentBlock, { type: "image" }> => c.type === "image");
            if (images.length) {
                const imageParts = await Promise.all(images.map((b) => toImagePart(b, artifacts)));
                out.push({ role: "user", content: imageParts });
            }
        }
    }
    return out;
}

function fromOpenAiMessage(message: OpenAI.Chat.Completions.ChatCompletionMessage): ContentBlock[] {
    const blocks: ContentBlock[] = [];
    if (message.content) blocks.push({ type: "text", text: message.content });
    for (const call of message.tool_calls ?? []) {
        if (call.type !== "function") continue;
        let input: unknown;
        try {
            input = JSON.parse(call.function.arguments || "{}");
        } catch {
            // Malformed JSON from the model — pass the raw string through.
            // ToolDispatcher's zod validation will reject it with an
            // actionable message instead of us throwing here.
            input = { _raw: call.function.arguments };
        }
        blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input });
    }
    return blocks;
}

function mapFinishReason(reason: string | null): StopReason {
    switch (reason) {
        case "tool_calls":
        case "function_call":
            return "tool_use";
        case "length":
            return "max_tokens";
        case "content_filter":
            return "refusal";
        case "stop":
        default:
            return "end_turn";
    }
}

export class OpenAIAdapter implements LlmProvider {
    readonly name: string;
    private readonly client: OpenAI;

    constructor(
        credential: { apiKey: string; baseUrl?: string },
        private readonly artifacts: ArtifactStore,
        providerName = "openai",
    ) {
        this.name = providerName;
        this.client = new OpenAI({ apiKey: credential.apiKey, baseURL: credential.baseUrl });
    }

    async complete(req: LlmRequest): Promise<LlmResponse> {
        const started = Date.now();
        try {
            const response = await this.client.chat.completions.create(
                {
                    model: req.model,
                    messages: await toOpenAiMessages(req.system, req.messages, this.artifacts),
                    tools: req.tools.length
                        ? req.tools.map(
                              (t): ChatCompletionTool => ({
                                  type: "function",
                                  function: {
                                      name: t.name,
                                      description: t.description,
                                      parameters: t.input_schema,
                                  },
                              }),
                          )
                        : undefined,
                    max_tokens: req.maxTokens,
                    temperature: req.temperature,
                    stop: req.stopSequences,
                },
                { signal: req.signal },
            );

            const choice = response.choices[0];
            return {
                blocks: fromOpenAiMessage(choice.message),
                stopReason: mapFinishReason(choice.finish_reason),
                usage: {
                    inputTokens: response.usage?.prompt_tokens ?? 0,
                    outputTokens: response.usage?.completion_tokens ?? 0,
                    cacheReadTokens: response.usage?.prompt_tokens_details?.cached_tokens ?? 0,
                    // OpenAI's prompt caching is automatic server-side — no
                    // separate write-token count is exposed.
                    cacheWriteTokens: 0,
                },
                model: response.model,
                providerRequestId: response.id,
                latencyMs: Date.now() - started,
            };
        } catch (err) {
            throw this.classify(err);
        }
    }

    async *stream(req: LlmRequest): AsyncIterable<LlmStreamEvent> {
        const response = await this.complete(req);
        for (const [index, block] of response.blocks.entries()) {
            yield { type: "block_start", index, block };
            yield { type: "block_stop", index };
        }
        yield { type: "message_stop", response };
    }

    async countTokens(req: Pick<LlmRequest, "model" | "system" | "messages" | "tools">): Promise<number> {
        // No public token-count endpoint on Chat Completions — estimate.
        return Math.ceil(JSON.stringify(req.messages).length / 4);
    }

    private classify(err: unknown): Error {
        if (err instanceof OpenAI.APIError) {
            const status = err.status;
            const message = err.message ?? "OpenAI-compatible API error";

            if (status === 400 && /context length|maximum context|too many tokens/i.test(message)) {
                return new ContextOverflowError(message);
            }
            if (status === 401 || status === 403 || status === 400) {
                return new ProviderFatalError(message, { status, provider: this.name });
            }
            if (status === 429) {
                return new ProviderTransientError(message, undefined, { status, provider: this.name });
            }
            if (status && status >= 500) {
                return new ProviderTransientError(message, undefined, { status, provider: this.name });
            }
            return new ProviderFatalError(message, { status, provider: this.name });
        }
        if (err instanceof Error && err.name === "AbortError") throw err;
        return new ProviderTransientError(err instanceof Error ? err.message : String(err));
    }
}
