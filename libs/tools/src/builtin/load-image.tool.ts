import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { ARTIFACT_STORE, type ArtifactStore, type ToolContext, type ToolDefinition, type ToolOutcome } from "@harness/core";
import { HarnessTool } from "../tool.decorator";

const schema = z.object({
    url: z.string().url().describe("A public http(s) URL pointing directly at an image file."),
});

interface LoadImageResult {
    dataRef: string;
    mediaType: string;
}

const MAX_IMAGE_BYTES = 20_000_000;

@Injectable()
@HarnessTool()
export class LoadImageTool implements ToolDefinition<z.infer<typeof schema>, LoadImageResult> {
    readonly key = "load_image";
    readonly description =
        "Fetch an image from a public URL and bring it into this run as an artifact you can see, describe, " +
        "or pass to edit_image. Use this before answering questions about an image the user linked to.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        requiresApproval: false,
        timeoutMs: 15_000,
        maxResultChars: 1_000,
        requiredScopes: ["net:http"] as const,
        taintsContext: true,
        costHintUsd: 0,
    };

    constructor(@Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore) {}

    async execute(input: z.infer<typeof schema>, ctx: ToolContext): Promise<ToolOutcome<LoadImageResult>> {
        let url: URL;
        try {
            url = new URL(input.url);
        } catch {
            return { ok: false, error: { code: "VALIDATION", message: `"${input.url}" is not a valid URL.`, retryable: true } };
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return {
                ok: false,
                error: { code: "VALIDATION", message: `Only http/https URLs are allowed, got "${url.protocol}".`, retryable: false },
            };
        }

        try {
            const res = await fetch(url, { signal: ctx.signal });
            if (!res.ok) {
                return {
                    ok: false,
                    error: { code: "UPSTREAM", message: `${url} returned ${res.status} ${res.statusText}`, retryable: true },
                };
            }
            const mediaType = res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
            if (!mediaType.startsWith("image/")) {
                return {
                    ok: false,
                    error: { code: "VALIDATION", message: `${url} is not an image (content-type: ${mediaType}).`, retryable: false },
                };
            }
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > MAX_IMAGE_BYTES) {
                return {
                    ok: false,
                    error: { code: "VALIDATION", message: `Image at ${url} is ${buf.length} bytes, over the ${MAX_IMAGE_BYTES}-byte limit.`, retryable: false },
                };
            }

            const key = `images/${ctx.runId}/${randomUUID()}`;
            await this.artifacts.putBinary(key, buf, mediaType);

            return {
                ok: true,
                value: { dataRef: key, mediaType },
                display: `Loaded image from ${url} (${buf.length} bytes)`,
                artifacts: [{ id: key, key, mediaType, bytes: buf.length }],
            };
        } catch (err) {
            if (ctx.signal.aborted) throw err;
            return { ok: false, error: { code: "UPSTREAM", message: `Failed to fetch ${url}: ${(err as Error).message}`, retryable: true } };
        }
    }
}
