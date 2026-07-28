// Lets an orchestrator (e.g. `team-lead`) discover its delegation targets at
// runtime instead of having the roster hardcoded into its system prompt —
// the prompt drifting out of sync with the actual registered agents was one
// of the concrete failure modes found analyzing team-lead (new/renamed/
// retired specialists otherwise require a manual prompt edit + redeploy).

import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { AGENT_REGISTRY, type AgentRegistry, type ToolContext, type ToolDefinition, type ToolOutcome } from "@harness/core";
import { HarnessTool } from "../tool.decorator";

const schema = z.object({});

interface ListAgentsResult {
    agents: Array<{ key: string; name: string; description: string | null; tools: string[] }>;
}

@Injectable()
@HarnessTool()
export class ListAgentsTool implements ToolDefinition<z.infer<typeof schema>, ListAgentsResult> {
    readonly key = "list_agents";
    readonly description =
        "List the other registered agents available in this tenant, with what each one is good for and which " +
        "tools it has. Call this before delegate_to_agent if you're unsure which agent key to use, or to check " +
        "which specialists currently exist rather than assuming from memory.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        requiresApproval: false,
        timeoutMs: 10_000,
        maxResultChars: 8_000,
        requiredScopes: [] as const,
        taintsContext: false,
    };

    constructor(@Inject(AGENT_REGISTRY) private readonly registry: AgentRegistry) {}

    async execute(_input: z.infer<typeof schema>, ctx: ToolContext): Promise<ToolOutcome<ListAgentsResult>> {
        const all = await this.registry.listAgents(ctx.principal.tenantId);
        // An agent delegating to itself just recurses until MAX_DELEGATION_DEPTH
        // trips — not useful to suggest, so leave it off the list it sees.
        const agents = all
            .filter((a) => a.key !== ctx.agentKey)
            .map((a) => ({ key: a.key, name: a.name, description: a.description, tools: [...a.toolKeys] }));

        return { ok: true, value: { agents } };
    }
}
