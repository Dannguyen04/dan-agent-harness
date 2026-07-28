import { BadRequestException, Body, Controller, Get, Param, Post } from "@nestjs/common";
import { createAgentSchema, upsertAgentVersionSchema } from "./dto";
import { AgentsService } from "./agents.service";

@Controller("v1/agents")
export class AgentsController {
    constructor(private readonly service: AgentsService) {}

    @Get()
    async list() {
        return { success: true, data: await this.service.list() };
    }

    @Get(":key")
    async get(@Param("key") key: string) {
        return { success: true, data: await this.service.get(key) };
    }

    @Post()
    async create(@Body() body: unknown) {
        const parsed = createAgentSchema.safeParse(body);
        if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
        return { success: true, data: await this.service.create(parsed.data.key, parsed.data) };
    }

    @Post(":key/versions")
    async createVersion(@Param("key") key: string, @Body() body: unknown) {
        const parsed = upsertAgentVersionSchema.safeParse(body);
        if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
        return { success: true, data: await this.service.createVersion(key, parsed.data) };
    }
}
