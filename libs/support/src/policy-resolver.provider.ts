import { Injectable } from "@nestjs/common";
import { DefaultAgentPolicy, type AgentDefinition, type AgentPolicy, type PolicyResolver } from "@harness/core";

/**
 * Phase 1: every agent gets the zero-hook default policy (§3.3 — 95% of
 * agents supply zero hooks). A registry keyed by AgentVersion.policyKey
 * lands once an agent actually needs buildSystemPrompt/onToolResult/etc.
 */
@Injectable()
export class DefaultPolicyResolver implements PolicyResolver {
    resolve(agent: AgentDefinition): AgentPolicy {
        return new DefaultAgentPolicy(agent.key);
    }
}
