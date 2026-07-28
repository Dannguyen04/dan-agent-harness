"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { StatusBadge } from "@/components/status-badge";
import type { RunDetail } from "@/lib/types";
import { Transcript } from "./transcript";
import { ClarificationPrompt } from "./clarification-prompt";

const POLL_MS = 1500;
const IN_FLIGHT: readonly string[] = ["PENDING", "RUNNING", "AWAITING_APPROVAL", "AWAITING_INPUT"];

export default function RunDetailPage({ params }: { params: { id: string } }) {
    const [run, setRun] = useState<RunDetail | null>(null);
    const [notFound, setNotFound] = useState(false);

    useEffect(() => {
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout>;

        async function poll() {
            try {
                const data = await api.getRun(params.id);
                if (cancelled) return;
                setRun(data);
                if (IN_FLIGHT.includes(data.status)) {
                    timer = setTimeout(poll, POLL_MS);
                }
            } catch {
                if (!cancelled) setNotFound(true);
            }
        }
        poll();

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [params.id]);

    if (notFound) return <p className="text-red-400">Run not found.</p>;
    if (!run) return <p className="text-neutral-500">Loading…</p>;

    return (
        <div>
            <div className="mb-6">
                <div className="mb-1 flex items-center gap-3">
                    <h1 className="font-mono text-lg">{run.id}</h1>
                    <StatusBadge status={run.status} />
                    {IN_FLIGHT.includes(run.status) && <span className="text-xs text-neutral-500">polling…</span>}
                </div>
                <div className="flex gap-4 text-sm text-neutral-400">
                    <span>
                        agent:{" "}
                        <Link href={`/agents/${run.agentVersion.agent.key}`} className="text-blue-400 hover:underline">
                            {run.agentVersion.agent.key}
                        </Link>
                    </span>
                    <span>steps: {run.stepIndex}</span>
                    <span>cost: ${Number(run.totalCostUsd).toFixed(6)}</span>
                    {run.delegationDepth > 0 && (
                        <span>
                            delegated from{" "}
                            <Link href={`/runs/${run.delegatedFromRunId}`} className="text-blue-400 hover:underline">
                                {run.delegatedFromRunId?.slice(0, 8)}
                            </Link>{" "}
                            (depth {run.delegationDepth})
                        </span>
                    )}
                </div>
            </div>

            {run.status === "AWAITING_INPUT" && run.pendingClarification && (
                <ClarificationPrompt runId={run.id} clarification={run.pendingClarification} />
            )}

            {run.error && (
                <div className="mb-6 rounded border border-red-900 bg-red-950 px-4 py-3 text-sm text-red-300">
                    {run.error.message}
                </div>
            )}

            {run.output != null && (
                <div className="mb-6">
                    <h2 className="mb-2 text-sm font-semibold text-neutral-300">Output</h2>
                    <div className="whitespace-pre-wrap rounded border border-neutral-800 bg-neutral-900 p-4 text-sm">
                        {typeof run.output === "string" ? run.output : JSON.stringify(run.output, null, 2)}
                    </div>
                </div>
            )}

            {run.children.length > 0 && (
                <div className="mb-6">
                    <h2 className="mb-2 text-sm font-semibold text-neutral-300">Delegated runs</h2>
                    <div className="space-y-2">
                        {run.children.map((child) => (
                            <Link
                                key={child.id}
                                href={`/runs/${child.id}`}
                                className="flex items-center gap-3 rounded border border-neutral-800 px-3 py-2 text-sm hover:bg-neutral-900"
                            >
                                <StatusBadge status={child.status} />
                                <span>{child.agentVersion.agent.key}</span>
                                <span className="font-mono text-neutral-500">{child.id.slice(0, 8)}</span>
                            </Link>
                        ))}
                    </div>
                </div>
            )}

            <div>
                <h2 className="mb-2 text-sm font-semibold text-neutral-300">Transcript</h2>
                <Transcript messages={run.messages} />
            </div>
        </div>
    );
}
