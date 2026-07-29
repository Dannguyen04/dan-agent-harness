import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TOOL_REGISTRY } from "@harness/core";
import { ToolRegistry } from "./tool-registry.service";
import { SecretVault } from "./secret-vault";
import { OpenAiImageClient } from "./openai-image-client";
import { CalculatorTool } from "./builtin/calculator.tool";
import { HttpRequestTool } from "./builtin/http-request.tool";
import { DelegateToAgentTool } from "./builtin/delegate-to-agent.tool";
import { AskUserTool } from "./builtin/ask-user.tool";
import { ListAgentsTool } from "./builtin/list-agents.tool";
import { VectorSearchTool } from "./builtin/vector-search.tool";
import { GenerateImageTool } from "./builtin/generate-image.tool";
import { EditImageTool } from "./builtin/edit-image.tool";
import { LoadImageTool } from "./builtin/load-image.tool";

@Global()
@Module({
    imports: [DiscoveryModule],
    providers: [
        SecretVault,
        OpenAiImageClient,
        CalculatorTool,
        HttpRequestTool,
        DelegateToAgentTool,
        AskUserTool,
        ListAgentsTool,
        VectorSearchTool,
        GenerateImageTool,
        EditImageTool,
        LoadImageTool,
        { provide: TOOL_REGISTRY, useClass: ToolRegistry },
    ],
    exports: [TOOL_REGISTRY],
})
export class ToolsModule {}
