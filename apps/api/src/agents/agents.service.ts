import { Injectable, NotFoundException } from "@nestjs/common";
import { DEMO_TENANT_ID, PrismaService, upsertAgentVersion } from "@harness/persistence";
import type { CreateAgentDto, UpsertAgentVersionDto } from "./dto";

// summarization/semanticRecall stay null — Phase 4 (pgvector recall +
// summarization) hasn't implemented them yet (see PostgresMemoryManager),
// so there's nothing for a UI control to turn on. workingWindowTurns is the
// one field the harness actually consumes today (ContextCompiler), so it's
// the one exposed via the create/version DTOs — see dto.ts's memoryPolicySchema.
function toMemoryPolicy(workingWindowTurns: number) {
    return { workingWindowTurns, summarization: null, semanticRecall: null };
}

@Injectable()
export class AgentsService {
    constructor(private readonly prisma: PrismaService) {}

    async list() {
        return this.prisma.agent.findMany({
            where: { tenantId: DEMO_TENANT_ID },
            include: { versions: { orderBy: { version: "desc" }, take: 1 } },
            orderBy: { key: "asc" },
        });
    }

    async get(key: string) {
        const agent = await this.prisma.agent.findUnique({
            where: { tenantId_key: { tenantId: DEMO_TENANT_ID, key } },
            include: { versions: { orderBy: { version: "desc" } } },
        });
        if (!agent) throw new NotFoundException(`No agent "${key}"`);
        return agent;
    }

    async create(key: string, dto: CreateAgentDto) {
        const { version } = await upsertAgentVersion(this.prisma, {
            tenantId: DEMO_TENANT_ID,
            key,
            name: dto.name,
            description: dto.description,
            systemPrompt: dto.systemPrompt,
            modelConfig: dto.model,
            toolKeys: dto.toolKeys,
            credentialRef: dto.credentialRef,
            limits: dto.limits,
            memoryPolicy: toMemoryPolicy(dto.memory.workingWindowTurns),
        });
        const agent = await this.get(key);
        return { agent, version };
    }

    async createVersion(key: string, dto: UpsertAgentVersionDto) {
        const existing = await this.prisma.agent.findUnique({
            where: { tenantId_key: { tenantId: DEMO_TENANT_ID, key } },
        });
        if (!existing) throw new NotFoundException(`No agent "${key}" — create it first via POST /v1/agents`);

        const { version, created } = await upsertAgentVersion(this.prisma, {
            tenantId: DEMO_TENANT_ID,
            key,
            name: existing.name,
            description: dto.description ?? existing.description ?? undefined,
            systemPrompt: dto.systemPrompt,
            modelConfig: dto.model,
            toolKeys: dto.toolKeys,
            credentialRef: dto.credentialRef,
            limits: dto.limits,
            memoryPolicy: toMemoryPolicy(dto.memory.workingWindowTurns),
        });
        return { version, created };
    }
}
