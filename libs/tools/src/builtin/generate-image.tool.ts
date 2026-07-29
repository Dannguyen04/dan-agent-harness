import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { ARTIFACT_STORE, type ArtifactStore, type ToolContext, type ToolDefinition, type ToolOutcome } from "@harness/core";
import { HarnessTool } from "../tool.decorator";
import { OpenAiImageClient } from "../openai-image-client";

const schema = z.object({
    prompt: z.string().min(1).max(4000).describe("What to generate. Be specific about subject, style, composition, lighting."),
    size: z
        .enum(["1024x1024", "1024x1536", "1536x1024", "auto"])
        .default("auto")
        .describe("Square, portrait, landscape, or let the model choose."),
    background: z
        .enum(["transparent", "opaque", "auto"])
        .default("auto")
        .describe("Use 'transparent' for logos/stickers/cutouts meant to be composited elsewhere."),
    credentialRef: z.string().min(1).optional().describe("Override which stored OpenAI credential to bill this call to."),
});

interface GenerateImageResult {
    dataRef: string;
    mediaType: string;
}

@Injectable()
@HarnessTool()
export class GenerateImageTool implements ToolDefinition<z.infer<typeof schema>, GenerateImageResult> {
    readonly key = "generate_image";
    readonly description =
        "Generate a new image from a text prompt using OpenAI's image model. Returns the image inline in the " +
        "result so you can see and describe what was made. Use edit_image afterwards to refine, expand, or " +
        "remove the background of an image this tool produced.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        requiresApproval: false,
        timeoutMs: 60_000,
        maxResultChars: 2_000,
        requiredScopes: ["image:generate"] as const,
        taintsContext: false,
        costHintUsd: 0.04,
    };

    constructor(
        private readonly images: OpenAiImageClient,
        @Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore,
    ) {}

    async execute(input: z.infer<typeof schema>, ctx: ToolContext): Promise<ToolOutcome<GenerateImageResult>> {
        try {
            const image = await this.images.generate({
                tenantId: ctx.principal.tenantId,
                prompt: input.prompt,
                size: input.size,
                background: input.background,
                credentialRef: input.credentialRef,
            });

            const key = `images/${ctx.runId}/${randomUUID()}.png`;
            await this.artifacts.putBinary(key, image.data, image.mediaType);

            return {
                ok: true,
                value: { dataRef: key, mediaType: image.mediaType },
                display: `Generated image for: "${input.prompt}"`,
                artifacts: [{ id: key, key, mediaType: image.mediaType, bytes: image.data.length }],
            };
        } catch (err) {
            return {
                ok: false,
                error: { code: "UPSTREAM", message: `Image generation failed: ${(err as Error).message}`, retryable: true },
            };
        }
    }
}
