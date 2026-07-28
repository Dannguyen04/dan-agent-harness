import { Controller, Get, Inject } from "@nestjs/common";
import { TOOL_REGISTRY, type ToolRegistryPort } from "@harness/core";

@Controller("v1/tools")
export class ToolsController {
    constructor(@Inject(TOOL_REGISTRY) private readonly registry: ToolRegistryPort) {}

    @Get()
    list() {
        return { success: true, data: this.registry.listAll() };
    }
}
