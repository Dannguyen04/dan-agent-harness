import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { TOOL_REGISTRY } from "@harness/core";
import { ToolRegistry } from "./tool-registry.service";
import { SecretVault } from "./secret-vault";
import { CalculatorTool } from "./builtin/calculator.tool";
import { HttpRequestTool } from "./builtin/http-request.tool";
import { DelegateToAgentTool } from "./builtin/delegate-to-agent.tool";
import { AskUserTool } from "./builtin/ask-user.tool";
import { ListAgentsTool } from "./builtin/list-agents.tool";
import { VectorSearchTool } from "./builtin/vector-search.tool";

@Global()
@Module({
    imports: [DiscoveryModule],
    providers: [
        SecretVault,
        CalculatorTool,
        HttpRequestTool,
        DelegateToAgentTool,
        AskUserTool,
        ListAgentsTool,
        VectorSearchTool,
        { provide: TOOL_REGISTRY, useClass: ToolRegistry },
    ],
    exports: [TOOL_REGISTRY],
})
export class ToolsModule {}
