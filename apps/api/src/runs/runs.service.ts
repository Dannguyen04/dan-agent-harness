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
            followUpFromRunId: dto.followUpFromRunId,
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

    /**
     * Phase 3 observability: spans + usage events persisted by
     * PrismaTraceRecorder, plus a server-computed breakdown so "why did this
     * run cost $X" doesn't require the dashboard to reduce raw rows itself.
     */
    async getTrace(runId: string) {
        const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { id: true } });
        if (!run) throw new NotFoundException(`No run "${runId}"`);

        const [spans, usageEvents] = await Promise.all([
            this.prisma.span.findMany({ where: { runId }, orderBy: { startedAt: "asc" } }),
            this.prisma.usageEvent.findMany({ where: { runId }, orderBy: { createdAt: "asc" } }),
        ]);

        const totalCostUsd = usageEvents.reduce((sum, u) => sum + Number(u.costUsd), 0);
        const totalDurationMs = spans.find((s) => s.kind === "run")?.durationMs ?? null;

        const byKind = new Map<string, { count: number; durationMs: number }>();
        for (const s of spans) {
            const entry = byKind.get(s.kind) ?? { count: 0, durationMs: 0 };
            entry.count += 1;
            entry.durationMs += s.durationMs ?? 0;
            byKind.set(s.kind, entry);
        }

        const byModel = new Map<string, { count: number; costUsd: number; inputTokens: number; outputTokens: number }>();
        for (const u of usageEvents) {
            const entry = byModel.get(u.model) ?? { count: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 };
            entry.count += 1;
            entry.costUsd += Number(u.costUsd);
            entry.inputTokens += u.inputTokens;
            entry.outputTokens += u.outputTokens;
            byModel.set(u.model, entry);
        }

        return {
            runId,
            spans,
            usageEvents,
            summary: {
                totalCostUsd,
                totalDurationMs,
                byKind: [...byKind.entries()].map(([kind, v]) => ({ kind, ...v })),
                byModel: [...byModel.entries()].map(([model, v]) => ({ model, ...v })),
            },
        };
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

    /** Aborts an in-flight run. Terminal runs can't be cancelled — nothing left to abort. */
    async cancel(runId: string): Promise<void> {
        const run = await this.prisma.run.findUniqueOrThrow({ where: { id: runId } });
        const IN_FLIGHT: RunStatus[] = ["PENDING", "RUNNING", "AWAITING_APPROVAL", "AWAITING_INPUT"];
        if (!IN_FLIGHT.includes(run.status)) {
            throw new BadRequestException(`Run ${runId} is not in flight (status: ${run.status}).`);
        }
        const cancelled = await this.launcher.cancel(runId);
        if (!cancelled) {
            throw new BadRequestException(`Run ${runId} isn't executing in this process and can't be cancelled.`);
        }
    }
}
