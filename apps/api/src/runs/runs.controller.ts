import { BadRequestException, Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import type { RunStatus } from "@harness/core";
import { answerRunSchema, createRunSchema } from "./dto";
import { RunsService } from "./runs.service";

@Controller("v1/runs")
export class RunsController {
    constructor(private readonly service: RunsService) {}

    @Post()
    async create(@Body() body: unknown) {
        const parsed = createRunSchema.safeParse(body);
        if (!parsed.success) {
            throw new BadRequestException(parsed.error.flatten());
        }
        const { runId } = await this.service.create(parsed.data);
        return { success: true, data: { runId, status: "PENDING" } };
    }

    @Get()
    async list(@Query("agentKey") agentKey?: string, @Query("status") status?: string) {
        const runs = await this.service.list({ agentKey, status: status as RunStatus | undefined });
        return { success: true, data: runs };
    }

    @Get(":id")
    async get(@Param("id") id: string) {
        const run = await this.service.get(id);
        return { success: true, data: run };
    }

    @Get(":id/trace")
    async trace(@Param("id") id: string) {
        const trace = await this.service.getTrace(id);
        return { success: true, data: trace };
    }

    @Post(":id/answer")
    async answer(@Param("id") id: string, @Body() body: unknown) {
        const parsed = answerRunSchema.safeParse(body);
        if (!parsed.success) {
            throw new BadRequestException(parsed.error.flatten());
        }
        await this.service.answer(id, parsed.data.answer);
        return { success: true, data: { runId: id, status: "RUNNING" } };
    }

    @Post(":id/cancel")
    async cancel(@Param("id") id: string) {
        await this.service.cancel(id);
        return { success: true, data: { runId: id, status: "CANCELLED" } };
    }
}
