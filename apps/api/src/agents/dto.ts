import { z } from "zod";

const modelConfigSchema = z.object({
    provider: z.string().min(1),
    model: z.string().min(1),
    temperature: z.number().min(0).max(2).default(0.2),
    maxOutputTokens: z.number().int().positive().default(2048),
    contextWindow: z.number().int().positive().default(128_000),
    enablePromptCaching: z.boolean().optional(),
});

const limitsSchema = z
    .object({
        maxSteps: z.number().int().positive().default(20),
        maxToolCallsPerStep: z.number().int().positive().default(4),
        maxCostUsd: z.number().positive().default(1.0),
        maxWallClockMs: z
            .number()
            .int()
            .positive()
            .default(5 * 60_000),
        maxConsecutiveToolErrors: z.number().int().positive().default(3),
        maxRepairAttemptsPerCall: z.number().int().positive().default(2),
    })
    .default({});

// Only `workingWindowTurns` is exposed here — summarization/semanticRecall
// stay hardcoded null in AgentsService.DEFAULT_MEMORY_POLICY until Phase 4
// (pgvector recall + summarization) actually implements them; a UI control
// for a policy the harness silently no-ops on would be actively misleading.
const memoryPolicySchema = z
    .object({
        workingWindowTurns: z.number().int().positive().default(20),
    })
    .default({});

export const upsertAgentVersionSchema = z.object({
    name: z.string().min(1).optional(), // only required on first creation
    // Shown to OTHER agents via list_agents when deciding whether to
    // delegate here — kept in sync on every version push, unlike `name`.
    description: z.string().max(500).optional(),
    systemPrompt: z.string().min(1),
    model: modelConfigSchema,
    toolKeys: z.array(z.string()).default([]),
    credentialRef: z.string().min(1).optional(),
    limits: limitsSchema,
    memory: memoryPolicySchema,
});

export const createAgentSchema = upsertAgentVersionSchema.extend({
    key: z
        .string()
        .min(1)
        .max(64)
        .regex(/^[a-z][a-z0-9_-]*$/, "key must be lowercase, starting with a letter"),
    name: z.string().min(1),
});

export type CreateAgentDto = z.infer<typeof createAgentSchema>;
export type UpsertAgentVersionDto = z.infer<typeof upsertAgentVersionSchema>;
