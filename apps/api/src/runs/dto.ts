import { z } from "zod";

export const createRunSchema = z.object({
    agentKey: z.string().min(1),
    version: z.number().int().positive().optional(),
    input: z.union([z.string(), z.record(z.unknown())]),
    scopes: z.array(z.string()).optional(),
    /** Set when this run is a "hỏi thêm" follow-up on another run's result. */
    followUpFromRunId: z.string().uuid().optional(),
});

export type CreateRunDto = z.infer<typeof createRunSchema>;

export function extractInputText(input: CreateRunDto["input"]): string {
    return typeof input === "string" ? input : JSON.stringify(input);
}

export const answerRunSchema = z.object({
    answer: z.string().min(1).max(2000),
});

export type AnswerRunDto = z.infer<typeof answerRunSchema>;
