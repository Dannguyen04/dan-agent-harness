import { Injectable, NotFoundException } from "@nestjs/common";
import { DEMO_TENANT_ID, PrismaService, upsertAgentVersion } from "@harness/persistence";
import type { CreateAgentDto, UpsertAgentVersionDto } from "./dto";

// Matches prisma/seed.ts's BASE_MEMORY — no UI for memory policy yet
// (summarization/recall are Phase 4), so every agent created here gets the
// same sane default.
const DEFAULT_MEMORY_POLICY = { workingWindowTurns: 20, summarization: null, semanticRecall: null };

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
            systemPrompt: dto.systemPrompt,
            modelConfig: dto.model,
            toolKeys: dto.toolKeys,
            credentialRef: dto.credentialRef,
            limits: dto.limits,
            memoryPolicy: DEFAULT_MEMORY_POLICY,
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
            systemPrompt: dto.systemPrompt,
            modelConfig: dto.model,
            toolKeys: dto.toolKeys,
            credentialRef: dto.credentialRef,
            limits: dto.limits,
            memoryPolicy: DEFAULT_MEMORY_POLICY,
        });
        return { version, created };
    }
}
