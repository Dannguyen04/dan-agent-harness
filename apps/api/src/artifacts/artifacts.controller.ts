import { Controller, Get, Inject, NotFoundException, Param, Res } from "@nestjs/common";
import type { Response } from "express";
import { ARTIFACT_STORE, type ArtifactStore } from "@harness/core";

@Controller("v1/artifacts")
export class ArtifactsController {
    constructor(@Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore) {}

    @Get(":key(*)")
    async get(@Param("key") key: string, @Res() res: Response) {
        try {
            const { data, mediaType } = await this.artifacts.getBinary(key);
            res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
            res.type(mediaType).send(data);
        } catch {
            throw new NotFoundException(`No artifact "${key}"`);
        }
    }
}
