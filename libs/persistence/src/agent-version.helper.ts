// Shared by prisma/seed.ts and apps/api's AgentsService so both create
// AgentVersion rows the same way — AgentVersions are immutable by design
// (§3.2 of the design doc), so "update" always means "bump to a new
// version if the config actually changed, no-op otherwise."

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export interface UpsertAgentInput {
    tenantId: string;
    key: string;
    name: string;
    description?: string;
    systemPrompt: string;
    modelConfig: Record<string, unknown>;
    toolKeys: string[];
    credentialRef?: string;
    limits: Record<string, unknown>;
    memoryPolicy: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
}

export interface UpsertAgentResult {
    agentId: string;
    version: number;
    created: boolean;
}

/** Works with both a raw PrismaClient (seed.ts) and PrismaService (extends
 * PrismaClient) — only the `agent`/`agentVersion` delegates are used. */
export async function upsertAgentVersion(
    prisma: Pick<PrismaClient, "agent" | "agentVersion">,
    input: UpsertAgentInput,
): Promise<UpsertAgentResult> {
    const agent = await prisma.agent.upsert({
        where: { tenantId_key: { tenantId: input.tenantId, key: input.key } },
        // description (unlike name) is kept in sync on every upsert — it's a
        // capability blurb for list_agents/delegate_to_agent to read, not an
        // identity field, so there's no reason to freeze it after creation.
        update: { description: input.description },
        create: {
            id: randomUUID(),
            tenantId: input.tenantId,
            key: input.key,
            name: input.name,
            description: input.description,
        },
    });

    const latest = await prisma.agentVersion.findFirst({
        where: { agentId: agent.id },
        orderBy: { version: "desc" },
    });
    const unchanged =
        latest !== null &&
        latest.systemPrompt === input.systemPrompt &&
        JSON.stringify(latest.modelConfig) === JSON.stringify(input.modelConfig) &&
        JSON.stringify(latest.toolKeys) === JSON.stringify(input.toolKeys) &&
        latest.credentialRef === (input.credentialRef ?? null) &&
        JSON.stringify(latest.limits) === JSON.stringify(input.limits) &&
        JSON.stringify(latest.memoryPolicy) === JSON.stringify(input.memoryPolicy);

    const version = unchanged ? latest.version : (latest?.version ?? 0) + 1;
    if (!unchanged) {
        await prisma.agentVersion.create({
            data: {
                id: randomUUID(),
                agentId: agent.id,
                version,
                systemPrompt: input.systemPrompt,
                modelConfig: input.modelConfig as object,
                toolKeys: input.toolKeys,
                credentialRef: input.credentialRef,
                limits: input.limits as object,
                memoryPolicy: input.memoryPolicy as object,
                outputSchema: input.outputSchema as object | undefined,
            },
        });
    }

    return { agentId: agent.id, version, created: !unchanged };
}
