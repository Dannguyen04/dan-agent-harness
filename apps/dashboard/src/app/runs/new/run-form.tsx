"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import type { Agent } from "@/lib/types";

export function RunForm({
    agents,
    initialAgentKey,
    initialInput,
}: {
    agents: Agent[];
    initialAgentKey?: string;
    initialInput?: string;
}) {
    const router = useRouter();
    const [agentKey, setAgentKey] = useState(initialAgentKey ?? agents[0]?.key ?? "");
    const [input, setInput] = useState(initialInput ?? "");
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        setError(null);
        setSubmitting(true);
        try {
            const { runId } = await api.createRun({ agentKey, input });
            router.push(`/runs/${runId}`);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "Failed to start run.");
            setSubmitting(false);
        }
    }

    if (agents.length === 0) {
        return <p className="text-neutral-400">No agents yet — create one first.</p>;
    }

    return (
        <form onSubmit={onSubmit} className="space-y-5">
            {error && <p className="rounded bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>}

            <label className="block">
                <span className="mb-1 block text-sm font-medium text-neutral-300">Agent</span>
                <select value={agentKey} onChange={(e) => setAgentKey(e.target.value)} className="input">
                    {agents.map((a) => (
                        <option key={a.key} value={a.key}>
                            {a.key} — {a.versions[0]?.modelConfig.provider}/{a.versions[0]?.modelConfig.model}
                        </option>
                    ))}
                </select>
            </label>

            <label className="block">
                <span className="mb-1 block text-sm font-medium text-neutral-300">Input</span>
                <textarea
                    required
                    rows={5}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="What should this agent do?"
                    className="input"
                />
            </label>

            <button
                type="submit"
                disabled={submitting}
                className="rounded bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-white disabled:opacity-50"
            >
                {submitting ? "Starting…" : "Start run"}
            </button>
        </form>
    );
}
