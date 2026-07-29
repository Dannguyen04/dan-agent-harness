import type { Agent, CredentialSummary, RunDetail, RunSummary, RunTrace, ToolSpec } from "./types";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3000";

class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${API_URL}${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", ...init?.headers },
        cache: "no-store",
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
        const message =
            body?.message?.formErrors?.join(", ") ??
            (typeof body?.message === "string" ? body.message : null) ??
            `Request failed: ${res.status}`;
        throw new ApiError(message, res.status);
    }
    return body.data as T;
}

export function artifactUrl(dataRef: string): string {
    return `${API_URL}/v1/artifacts/${dataRef.split("/").map(encodeURIComponent).join("/")}`;
}

export const api = {
    // Agents
    listAgents: () => request<Agent[]>("/v1/agents"),
    getAgent: (key: string) => request<Agent>(`/v1/agents/${encodeURIComponent(key)}`),
    createAgent: (dto: unknown) => request<{ agent: Agent; version: number }>("/v1/agents", { method: "POST", body: JSON.stringify(dto) }),
    createAgentVersion: (key: string, dto: unknown) =>
        request<{ version: number; created: boolean }>(`/v1/agents/${encodeURIComponent(key)}/versions`, {
            method: "POST",
            body: JSON.stringify(dto),
        }),

    // Tools
    listTools: () => request<ToolSpec[]>("/v1/tools"),

    // Credentials
    listCredentials: () => request<CredentialSummary[]>("/v1/credentials"),
    upsertCredential: (dto: { ref: string; provider: string; apiKey: string; baseUrl?: string }) =>
        request<CredentialSummary>("/v1/credentials", { method: "POST", body: JSON.stringify(dto) }),
    deleteCredential: (ref: string) => request<null>(`/v1/credentials/${encodeURIComponent(ref)}`, { method: "DELETE" }),

    // Runs
    listRuns: (filter?: { agentKey?: string; status?: string }) => {
        const params = new URLSearchParams();
        if (filter?.agentKey) params.set("agentKey", filter.agentKey);
        if (filter?.status) params.set("status", filter.status);
        const qs = params.toString();
        return request<RunSummary[]>(`/v1/runs${qs ? `?${qs}` : ""}`);
    },
    createRun: (dto: { agentKey: string; input: string; followUpFromRunId?: string }) =>
        request<{ runId: string; status: string }>("/v1/runs", { method: "POST", body: JSON.stringify(dto) }),
    getRun: (id: string) => request<RunDetail>(`/v1/runs/${encodeURIComponent(id)}`),
    getRunTrace: (id: string) => request<RunTrace>(`/v1/runs/${encodeURIComponent(id)}/trace`),
    answerRun: (id: string, answer: string) =>
        request<{ runId: string; status: string }>(`/v1/runs/${encodeURIComponent(id)}/answer`, {
            method: "POST",
            body: JSON.stringify({ answer }),
        }),
    cancelRun: (id: string) =>
        request<{ runId: string; status: string }>(`/v1/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
};

export { ApiError };
