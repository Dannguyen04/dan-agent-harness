// Shared by generate-image.tool.ts and edit-image.tool.ts. Resolves the same
// OpenAI credential LLM calls use (CREDENTIAL_RESOLVER, provider "openai")
// instead of a separate secret-config path — one OpenAI key covers both the
// agent's chat model and its image tools unless a distinct credentialRef is
// passed for cost isolation.

import { Inject, Injectable } from "@nestjs/common";
import OpenAI, { toFile } from "openai";
import { CREDENTIAL_RESOLVER, type CredentialResolver } from "@harness/llm";

export type ImageSize = "1024x1024" | "1024x1536" | "1536x1024" | "auto";
export type ImageBackground = "transparent" | "opaque" | "auto";

export interface RawImage {
    data: Buffer;
    mediaType: string;
}

export interface GenerateImageParams {
    tenantId: string;
    prompt: string;
    size?: ImageSize;
    background?: ImageBackground;
    credentialRef?: string;
}

export interface EditImageParams extends GenerateImageParams {
    image: RawImage;
    mask?: RawImage;
}

@Injectable()
export class OpenAiImageClient {
    constructor(@Inject(CREDENTIAL_RESOLVER) private readonly credentials: CredentialResolver) {}

    async generate(params: GenerateImageParams): Promise<RawImage> {
        const client = await this.client(params.tenantId, params.credentialRef);
        const response = await client.images.generate({
            model: "gpt-image-1",
            prompt: params.prompt,
            size: params.size ?? "auto",
            background: params.background ?? "auto",
        });
        return firstImage(response);
    }

    async edit(params: EditImageParams): Promise<RawImage> {
        const client = await this.client(params.tenantId, params.credentialRef);
        const image = await toFile(params.image.data, "source", { type: params.image.mediaType });
        const mask = params.mask ? await toFile(params.mask.data, "mask", { type: params.mask.mediaType }) : undefined;
        const response = await client.images.edit({
            model: "gpt-image-1",
            image,
            mask,
            prompt: params.prompt,
            size: params.size ?? "auto",
            background: params.background ?? "auto",
        });
        return firstImage(response);
    }

    private async client(tenantId: string, credentialRef?: string): Promise<OpenAI> {
        const credential = await this.credentials.resolve(tenantId, "openai", credentialRef);
        return new OpenAI({ apiKey: credential.apiKey, baseURL: credential.baseUrl });
    }
}

function firstImage(response: OpenAI.Images.ImagesResponse): RawImage {
    const b64 = response.data?.[0]?.b64_json;
    if (!b64) throw new Error("OpenAI image response contained no image data (expected b64_json)");
    return { data: Buffer.from(b64, "base64"), mediaType: "image/png" };
}
