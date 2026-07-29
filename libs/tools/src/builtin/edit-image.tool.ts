import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { ARTIFACT_STORE, type ArtifactStore, type ToolContext, type ToolDefinition, type ToolOutcome } from "@harness/core";
import { HarnessTool } from "../tool.decorator";
import { OpenAiImageClient } from "../openai-image-client";

const schema = z.object({
    sourceDataRef: z
        .string()
        .min(1)
        .describe("dataRef of an existing image artifact (from generate_image or load_image) to edit."),
    prompt: z.string().min(1).max(4000).describe("What to change. E.g. 'remove the background', 'extend the sky upward', 'add a hat'."),
    maskDataRef: z
        .string()
        .optional()
        .describe("dataRef of a mask image (transparent = editable area). Omit to let the model infer the edit region, or to expand canvas via `size`."),
    size: z.enum(["1024x1024", "1024x1536", "1536x1024", "auto"]).default("auto").describe("Output canvas size — use a larger canvas than the source for outpainting."),
    background: z
        .enum(["transparent", "opaque", "auto"])
        .default("auto")
        .describe("Set 'transparent' together with a background-removal prompt to cut the subject out."),
    credentialRef: z.string().min(1).optional(),
});

interface EditImageResult {
    dataRef: string;
    mediaType: string;
}

@Injectable()
@HarnessTool()
export class EditImageTool implements ToolDefinition<z.infer<typeof schema>, EditImageResult> {
    readonly key = "edit_image";
    readonly description =
        "Edit an existing image artifact: inpaint/outpaint a region, expand the canvas, or remove the " +
        "background (background: 'transparent' + a removal prompt). Not a pixel-upscaler — output is a " +
        "generative re-render, not enhanced detail of the original. Returns the edited image inline.";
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
        costHintUsd: 0.05,
    };

    constructor(
        private readonly images: OpenAiImageClient,
        @Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore,
    ) {}

    async execute(input: z.infer<typeof schema>, ctx: ToolContext): Promise<ToolOutcome<EditImageResult>> {
        let source: { data: Buffer; mediaType: string };
        try {
            source = await this.artifacts.getBinary(input.sourceDataRef);
        } catch {
            return {
                ok: false,
                error: {
                    code: "NOT_FOUND",
                    message: `No image artifact found for dataRef "${input.sourceDataRef}". It must come from a prior generate_image/edit_image/load_image call in this run.`,
                    retryable: false,
                },
            };
        }

        const mask = input.maskDataRef ? await this.artifacts.getBinary(input.maskDataRef).catch(() => undefined) : undefined;

        try {
            const edited = await this.images.edit({
                tenantId: ctx.principal.tenantId,
                prompt: input.prompt,
                size: input.size,
                background: input.background,
                credentialRef: input.credentialRef,
                image: source,
                mask,
            });

            const key = `images/${ctx.runId}/${randomUUID()}.png`;
            await this.artifacts.putBinary(key, edited.data, edited.mediaType);

            return {
                ok: true,
                value: { dataRef: key, mediaType: edited.mediaType },
                display: `Edited image "${input.sourceDataRef}": "${input.prompt}"`,
                artifacts: [{ id: key, key, mediaType: edited.mediaType, bytes: edited.data.length }],
            };
        } catch (err) {
            return {
                ok: false,
                error: { code: "UPSTREAM", message: `Image edit failed: ${(err as Error).message}`, retryable: true },
            };
        }
    }
}
