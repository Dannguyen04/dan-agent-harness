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

export const upsertAgentVersionSchema = z.object({
    name: z.string().min(1).optional(), // only required on first creation
    systemPrompt: z.string().min(1),
    model: modelConfigSchema,
    toolKeys: z.array(z.string()).default([]),
    credentialRef: z.string().min(1).optional(),
    limits: limitsSchema,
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
