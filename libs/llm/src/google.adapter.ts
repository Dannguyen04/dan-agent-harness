// Gemini via the unified @google/genai SDK.
//
// Gemini's function-calling protocol has no call-id concept the way
// Anthropic/OpenAI do — a functionResponse part is matched to its
// functionCall by `name`, not by an opaque id. We still mint a UUID for
// each tool_use block (ToolDispatcher/ToolCall rows need one), but on the
// way back out we resolve toolUseId -> tool name ourselves by scanning the
// transcript, since that's what Gemini actually needs to see.

import { randomUUID } from "node:crypto";
import { GoogleGenAI, type Content, type Part } from "@google/genai";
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

function buildToolNameIndex(messages: AgentMessage[]): Map<string, string> {
    const index = new Map<string, string>();
    for (const m of messages) {
        for (const b of m.blocks) {
            if (b.type === "tool_use") index.set(b.id, b.name);
        }
    }
    return index;
}

async function toGeminiImagePart(
    b: Extract<ContentBlock, { type: "image" }>,
    artifacts: ArtifactStore,
): Promise<Part> {
    const { data, mediaType } = await artifacts.getBinary(b.dataRef);
    return { inlineData: { mimeType: mediaType || b.mediaType, data: data.toString("base64") } };
}

async function toGeminiContents(messages: AgentMessage[], artifacts: ArtifactStore): Promise<Content[]> {
    const toolNameByCallId = buildToolNameIndex(messages);
    const contents: Content[] = [];

    for (const m of messages) {
        if (m.role !== "user" && m.role !== "assistant") continue;
        const role = m.role === "assistant" ? "model" : "user";
        const parts: Part[] = [];

        for (const b of m.blocks) {
            if (b.type === "text") parts.push({ text: b.text });
            else if (b.type === "image") parts.push(await toGeminiImagePart(b, artifacts));
            else if (b.type === "tool_use")
                // thoughtSignature MUST be echoed back verbatim on function
                // call parts sent in a later turn, or Gemini rejects the
                // request outright (400 INVALID_ARGUMENT). Absent for
                // function calls that didn't originate from Gemini (e.g. a
                // replayed fixture) — omitting it there is fine, Gemini only
                // requires it for calls it itself produced.
                parts.push({
                    functionCall: { name: b.name, args: (b.input as Record<string, unknown>) ?? {} },
                    thoughtSignature: b.signature,
                });
            else if (b.type === "tool_result") {
                parts.push({
                    functionResponse: {
                        name: toolNameByCallId.get(b.toolUseId) ?? "unknown_tool",
                        response: {
                            result: b.content
                                .map((c) => (c.type === "text" ? c.text : c.type === "image" ? "[image below]" : JSON.stringify(c)))
                                .join("\n"),
                        },
                    },
                });
                for (const c of b.content) {
                    if (c.type === "image") parts.push(await toGeminiImagePart(c, artifacts));
                }
            }
        }
        if (parts.length) contents.push({ role, parts });
    }
    return contents;
}

function fromGeminiParts(parts: Part[]): ContentBlock[] {
    const blocks: ContentBlock[] = [];
    for (const p of parts) {
        if (p.text) blocks.push({ type: "text", text: p.text });
        else if (p.functionCall) {
            blocks.push({
                type: "tool_use",
                id: randomUUID(),
                name: p.functionCall.name ?? "unknown_tool",
                input: p.functionCall.args ?? {},
                signature: p.thoughtSignature,
            });
        }
    }
    return blocks;
}

function mapFinishReason(reason: string | undefined): StopReason {
    switch (reason) {
        case "MAX_TOKENS":
            return "max_tokens";
        case "SAFETY":
        case "RECITATION":
        case "PROHIBITED_CONTENT":
            return "refusal";
        case "STOP":
        default:
            return "end_turn";
    }
}

export class GoogleAdapter implements LlmProvider {
    readonly name = "google";
    private readonly client: GoogleGenAI;

    constructor(
        credential: { apiKey: string },
        private readonly artifacts: ArtifactStore,
    ) {
        this.client = new GoogleGenAI({ apiKey: credential.apiKey });
    }

    async complete(req: LlmRequest): Promise<LlmResponse> {
        const started = Date.now();
        try {
            const response = await this.client.models.generateContent({
                model: req.model,
                contents: await toGeminiContents(req.messages, this.artifacts),
                config: {
                    systemInstruction: systemText(req.system),
                    tools: req.tools.length
                        ? [
                              {
                                  functionDeclarations: req.tools.map((t) => ({
                                      name: t.name,
                                      description: t.description,
                                      parameters: t.input_schema as Record<string, unknown>,
                                  })),
                              },
                          ]
                        : undefined,
                    maxOutputTokens: req.maxTokens,
                    temperature: req.temperature,
                    stopSequences: req.stopSequences,
                    abortSignal: req.signal,
                },
            });

            const candidate = response.candidates?.[0];
            const blocks = fromGeminiParts(candidate?.content?.parts ?? []);
            const usage = response.usageMetadata;

            return {
                blocks,
                stopReason: blocks.some((b) => b.type === "tool_use")
                    ? "tool_use"
                    : mapFinishReason(candidate?.finishReason),
                usage: {
                    inputTokens: usage?.promptTokenCount ?? 0,
                    outputTokens: usage?.candidatesTokenCount ?? 0,
                    cacheReadTokens: usage?.cachedContentTokenCount ?? 0,
                    cacheWriteTokens: 0,
                },
                model: req.model,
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
        try {
            const res = await this.client.models.countTokens({
                model: req.model,
                contents: await toGeminiContents(req.messages, this.artifacts),
            });
            return res.totalTokens ?? 0;
        } catch {
            return Math.ceil(JSON.stringify(req.messages).length / 4);
        }
    }

    private classify(err: unknown): Error {
        const status = extractStatus(err);
        const message = err instanceof Error ? err.message : String(err);

        if (status === 400 && /context length|token limit|too long/i.test(message)) {
            return new ContextOverflowError(message);
        }
        if (status === 429) return new ProviderTransientError(message, undefined, { status });
        if (status && status >= 500) return new ProviderTransientError(message, undefined, { status });
        if (status === 401 || status === 403 || status === 400) {
            return new ProviderFatalError(message, { status });
        }
        // Unknown shape: fail fast rather than burn retry budget on
        // something that's likely a misconfiguration, not a blip.
        return new ProviderFatalError(message, { status });
    }
}

function extractStatus(err: unknown): number | undefined {
    if (typeof err !== "object" || err === null) return undefined;
    const withStatus = err as { status?: unknown; code?: unknown };
    if (typeof withStatus.status === "number") return withStatus.status;
    if (typeof withStatus.code === "number") return withStatus.code;
    return undefined;
}
