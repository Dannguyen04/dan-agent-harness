import { randomUUID } from "node:crypto";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { RUN_LAUNCHER, type Principal, type RunLauncher, type RunStatus } from "@harness/core";
import { DEMO_TENANT_ID, PrismaService } from "@harness/persistence";
import type { CreateRunDto } from "./dto";
import { extractInputText } from "./dto";

@Injectable()
export class RunsService {
    constructor(
        private readonly prisma: PrismaService,
        @Inject(RUN_LAUNCHER) private readonly launcher: RunLauncher,
    ) {}

    /**
     * Fire-and-forget (see RunLauncher.launchAsync): returns as soon as the
     * Run row exists. The caller (dashboard) polls `get()` for status
     * instead of blocking on the full run — which can take minutes with
     * delegation. Delegates to RunLauncher (libs/persistence) — the same
     * seam the `delegate_to_agent` tool uses to spawn sub-runs, so a
     * top-level request and a team hand-off create identical Run rows.
     */
    async create(dto: CreateRunDto): Promise<{ runId: string }> {
        const principal: Principal = {
            id: `user-${randomUUID()}`,
            tenantId: DEMO_TENANT_ID,
            scopes: dto.scopes ?? ["net:http"],
        };

        return this.launcher.launchAsync({
            tenantId: DEMO_TENANT_ID,
            agentKey: dto.agentKey,
            version: dto.version,
            input: extractInputText(dto.input),
            principal,
        });
    }

    async list(filter: { agentKey?: string; status?: RunStatus }) {
        return this.prisma.run.findMany({
            where: {
                tenantId: DEMO_TENANT_ID,
                status: filter.status,
                agentVersion: filter.agentKey ? { agent: { key: filter.agentKey } } : undefined,
            },
            include: { agentVersion: { include: { agent: true } } },
            orderBy: { createdAt: "desc" },
            take: 100,
        });
    }

    async get(runId: string) {
        const run = await this.prisma.run.findUnique({
            where: { id: runId },
            include: {
                messages: { orderBy: { seq: "asc" } },
                toolCalls: true,
                agentVersion: { include: { agent: true } },
                clarifications: { where: { status: "PENDING" }, orderBy: { createdAt: "desc" }, take: 1 },
            },
        });
        if (!run) throw new NotFoundException(`No run "${runId}"`);

        // One level of delegation children — the dashboard fetches a
        // child's own children when you navigate into it, so no need for a
        // deep recursive tree query here.
        const children = await this.prisma.run.findMany({
            where: { delegatedFromRunId: runId },
            include: { agentVersion: { include: { agent: true } } },
            orderBy: { createdAt: "asc" },
        });

        const { clarifications, ...rest } = run;
        return { ...rest, children, pendingClarification: clarifications[0] ?? null };
    }

    /** Answers a pending `ask_user` question and resumes the run (see RunLauncher.resume). */
    async answer(runId: string, answer: string): Promise<void> {
        const run = await this.prisma.run.findUniqueOrThrow({ where: { id: runId } });
        if (run.status !== "AWAITING_INPUT") {
            throw new BadRequestException(`Run ${runId} is not awaiting input (status: ${run.status}).`);
        }
        const meta = run.metadata as { clarificationId?: string; toolCallId?: string } | null;
        if (!meta?.clarificationId || !meta.toolCallId) {
            throw new BadRequestException(`Run ${runId} has no pending clarification.`);
        }
        const clarification = await this.prisma.clarification.findUniqueOrThrow({
            where: { id: meta.clarificationId },
        });
        if (clarification.options.length > 0 && !clarification.allowFreeText && !clarification.options.includes(answer)) {
            throw new BadRequestException(`Answer must be one of: ${clarification.options.join(", ")}`);
        }
        await this.prisma.clarification.update({
            where: { id: meta.clarificationId },
            data: { answer, status: "ANSWERED", answeredAt: new Date() },
        });
        await this.launcher.resume(runId, meta.toolCallId, answer);
    }
}
