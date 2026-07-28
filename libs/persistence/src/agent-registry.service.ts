import { Injectable } from "@nestjs/common";
import type { AgentRegistry, AgentSummary } from "@harness/core";
import { PrismaService } from "./prisma.service";

@Injectable()
export class PrismaAgentRegistry implements AgentRegistry {
    constructor(private readonly prisma: PrismaService) {}

    async listAgents(tenantId: string): Promise<AgentSummary[]> {
        const agents = await this.prisma.agent.findMany({
            where: { tenantId, archived: false },
            include: { versions: { orderBy: { version: "desc" }, take: 1 } },
            orderBy: { key: "asc" },
        });

        return agents
            .filter((a) => a.versions[0])
            .map((a) => ({
                key: a.key,
                name: a.name,
                description: a.description,
                toolKeys: a.versions[0].toolKeys,
            }));
    }
}
