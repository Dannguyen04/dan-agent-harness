import { z } from "zod";

export const upsertCredentialSchema = z.object({
    ref: z
        .string()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z0-9_-]+$/, "ref may only contain letters, numbers, - and _"),
    provider: z.string().min(1),
    apiKey: z.string().min(1),
    baseUrl: z.string().url().optional(),
});

export type UpsertCredentialDto = z.infer<typeof upsertCredentialSchema>;
