import { BadRequestException, Body, Controller, Delete, Get, Param, Post } from "@nestjs/common";
import { upsertCredentialSchema } from "./dto";
import { CredentialsService } from "./credentials.service";

@Controller("v1/credentials")
export class CredentialsController {
    constructor(private readonly service: CredentialsService) {}

    @Post()
    async upsert(@Body() body: unknown) {
        const parsed = upsertCredentialSchema.safeParse(body);
        if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
        return { success: true, data: await this.service.upsert(parsed.data) };
    }

    @Get()
    async list() {
        return { success: true, data: await this.service.list() };
    }

    @Delete(":ref")
    async remove(@Param("ref") ref: string) {
        await this.service.remove(ref);
        return { success: true, data: null };
    }
}
