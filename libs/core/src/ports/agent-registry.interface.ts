// Read-only catalogue of an agent's teammates. Backs `list_agents` (lets an
// orchestrator like `team-lead` discover delegation targets instead of
// having them hardcoded into its system prompt) and delegate_to_agent's
// NOT_FOUND message (so a hallucinated/typo'd agentKey gets the real list
// back, the same way an unknown tool name does).

export interface AgentSummary {
    readonly key: string;
    readonly name: string;
    readonly description: string | null;
    readonly toolKeys: readonly string[];
}

export interface AgentRegistry {
    /** Active (non-archived) agents for a tenant, latest version's toolKeys. */
    listAgents(tenantId: string): Promise<AgentSummary[]>;
}
