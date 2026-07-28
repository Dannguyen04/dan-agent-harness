"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api-client";
import { StatusBadge } from "@/components/status-badge";
import { formatCost, formatRelativeTime, statusLabel } from "@/lib/format";
import type { Agent, RunSummary } from "@/lib/types";

const STATUSES = [
    "PENDING",
    "RUNNING",
    "AWAITING_APPROVAL",
    "AWAITING_INPUT",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
    "BUDGET_EXCEEDED",
    "STALLED",
];

export default function RunsPage() {
    return (
        <Suspense fallback={<p className="text-neutral-500">Loading…</p>}>
            <RunsPageInner />
        </Suspense>
    );
}

function RunsPageInner() {
    const router = useRouter();
    const searchParams = useSearchParams();

    const status = searchParams.get("status") ?? "";
    const agentKey = searchParams.get("agentKey") ?? "";
    const q = searchParams.get("q") ?? "";

    const [runs, setRuns] = useState<RunSummary[] | null>(null);
    const [agents, setAgents] = useState<Agent[]>([]);
    const [search, setSearch] = useState(q);

    useEffect(() => {
        api.listAgents().then(setAgents);
    }, []);

    useEffect(() => {
        setRuns(null);
        api.listRuns({ status: status || undefined, agentKey: agentKey || undefined }).then(setRuns);
    }, [status, agentKey]);

    // Keep the search box in sync when navigation changes `q` externally (e.g. back/forward).
    useEffect(() => setSearch(q), [q]);

    function setParam(key: string, value: string) {
        const params = new URLSearchParams(searchParams.toString());
        if (value) params.set(key, value);
        else params.delete(key);
        router.replace(`/runs${params.toString() ? `?${params.toString()}` : ""}`);
    }

    const filtered = useMemo(() => {
        if (!runs) return null;
        const needle = search.trim().toLowerCase();
        if (!needle) return runs;
        return runs.filter(
            (r) => r.id.toLowerCase().includes(needle) || r.agentVersion.agent.key.toLowerCase().includes(needle),
        );
    }, [runs, search]);

    const hasFilters = status || agentKey || search;

    return (
        <div>
            <div className="mb-6 flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-semibold">Runs</h1>
                    {filtered && (
                        <p className="mt-0.5 text-xs text-neutral-500">
                            {filtered.length} run{hasFilters ? " khớp bộ lọc" : ""}
                        </p>
                    )}
                </div>
                <Link href="/runs/new" className="rounded bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 hover:bg-white">
                    + Run mới
                </Link>
            </div>

            <div className="mb-4 flex flex-wrap items-center gap-2">
                <input
                    value={search}
                    onChange={(e) => {
                        setSearch(e.target.value);
                        setParam("q", e.target.value);
                    }}
                    placeholder="Tìm theo mã run hoặc agent…"
                    className="input max-w-xs"
                />
                <select value={status} onChange={(e) => setParam("status", e.target.value)} className="input w-auto">
                    <option value="">Mọi trạng thái</option>
                    {STATUSES.map((s) => (
                        <option key={s} value={s}>
                            {statusLabel(s)}
                        </option>
                    ))}
                </select>
                <select value={agentKey} onChange={(e) => setParam("agentKey", e.target.value)} className="input w-auto">
                    <option value="">Mọi agent</option>
                    {agents.map((a) => (
                        <option key={a.key} value={a.key}>
                            {a.key}
                        </option>
                    ))}
                </select>
                {hasFilters && (
                    <button
                        onClick={() => {
                            setSearch("");
                            router.replace("/runs");
                        }}
                        className="text-xs text-neutral-400 hover:text-neutral-200 hover:underline"
                    >
                        Xoá bộ lọc
                    </button>
                )}
            </div>

            {filtered === null ? (
                <p className="text-neutral-500">Đang tải…</p>
            ) : filtered.length === 0 ? (
                <p className="rounded border border-dashed border-neutral-800 px-4 py-8 text-center text-neutral-500">
                    {hasFilters ? "Không có run nào khớp bộ lọc." : "Chưa có run nào."}
                </p>
            ) : (
                <div className="overflow-hidden rounded border border-neutral-800">
                    <table className="w-full text-left text-sm">
                        <thead className="bg-neutral-900 text-neutral-400">
                            <tr>
                                <th className="px-4 py-2 font-medium">Run</th>
                                <th className="px-4 py-2 font-medium">Agent</th>
                                <th className="px-4 py-2 font-medium">Trạng thái</th>
                                <th className="px-4 py-2 font-medium">Bước · Chi phí</th>
                                <th className="px-4 py-2 font-medium">Tạo lúc</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-800">
                            {filtered.map((run) => (
                                <tr key={run.id} className="hover:bg-neutral-900/50">
                                    <td className="px-4 py-2">
                                        <Link href={`/runs/${run.id}`} className="font-mono text-blue-400 hover:underline">
                                            {run.id.slice(0, 8)}
                                        </Link>
                                    </td>
                                    <td className="px-4 py-2 text-neutral-300">{run.agentVersion.agent.key}</td>
                                    <td className="px-4 py-2">
                                        <StatusBadge status={run.status} />
                                    </td>
                                    <td className="px-4 py-2 text-neutral-400">
                                        {run.stepIndex} bước · {formatCost(run.totalCostUsd)}
                                    </td>
                                    <td className="px-4 py-2 text-neutral-500" title={new Date(run.createdAt).toLocaleString()}>
                                        {formatRelativeTime(run.createdAt)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
