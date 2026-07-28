"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api-client";
import { formatCost } from "@/lib/format";
import type { RunTrace } from "@/lib/types";

const KIND_LABEL: Record<string, string> = {
    run: "run",
    step: "bước",
    llm_call: "gọi model",
    tool_call: "gọi tool",
    memory: "bộ nhớ",
};

const KIND_COLOR: Record<string, string> = {
    run: "bg-neutral-600",
    step: "bg-neutral-500",
    llm_call: "bg-blue-600",
    tool_call: "bg-emerald-600",
    memory: "bg-purple-600",
};

function formatMs(ms: number | null): string {
    if (ms == null) return "—";
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(2)}s`;
}

/** Lazily fetches and renders the persisted Span/UsageEvent breakdown for a
 * run (see PrismaTraceRecorder + GET /v1/runs/:id/trace) — answers "why did
 * this cost $X / take Yms" without reading server logs. */
export function TracePanel({ runId, refreshKey }: { runId: string; refreshKey: string }) {
    const [open, setOpen] = useState(false);
    const [trace, setTrace] = useState<RunTrace | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        api
            .getRunTrace(runId)
            .then((data) => {
                if (!cancelled) setTrace(data);
            })
            .catch((err) => {
                if (!cancelled) setError(err instanceof ApiError ? err.message : "Không tải được trace.");
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
        // refreshKey changes (e.g. run status flips to a terminal state) re-fetch
        // while the panel is open, so late-arriving spans show up without a manual toggle.
    }, [open, runId, refreshKey]);

    const maxDurationMs = trace ? Math.max(1, ...trace.spans.map((s) => s.durationMs ?? 0)) : 1;

    return (
        <div className="mb-6">
            <button
                onClick={() => setOpen(!open)}
                className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-neutral-300 hover:text-neutral-100"
            >
                <span className={`inline-block transition-transform ${open ? "rotate-90" : ""}`}>›</span>
                Trace &amp; chi phí
            </button>

            {open && (
                <div className="rounded border border-neutral-800 bg-neutral-900 p-4">
                    {loading && <p className="text-sm text-neutral-500">Đang tải…</p>}
                    {error && <p className="text-sm text-red-400">{error}</p>}

                    {trace && !loading && (
                        <>
                            <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm text-neutral-400">
                                <span>
                                    Tổng chi phí: <span className="text-neutral-200">{formatCost(trace.summary.totalCostUsd)}</span>
                                </span>
                                <span>
                                    Tổng thời gian: <span className="text-neutral-200">{formatMs(trace.summary.totalDurationMs)}</span>
                                </span>
                            </div>

                            {trace.summary.byModel.length > 0 && (
                                <div className="mb-4 overflow-x-auto">
                                    <table className="w-full text-left text-sm">
                                        <thead>
                                            <tr className="text-xs uppercase tracking-wide text-neutral-500">
                                                <th className="pb-1 pr-4">Model</th>
                                                <th className="pb-1 pr-4">Số lần gọi</th>
                                                <th className="pb-1 pr-4">Token vào/ra</th>
                                                <th className="pb-1">Chi phí</th>
                                            </tr>
                                        </thead>
                                        <tbody className="text-neutral-300">
                                            {trace.summary.byModel.map((m) => (
                                                <tr key={m.model} className="border-t border-neutral-800">
                                                    <td className="py-1 pr-4 font-mono text-xs">{m.model}</td>
                                                    <td className="py-1 pr-4">{m.count}</td>
                                                    <td className="py-1 pr-4">
                                                        {m.inputTokens} / {m.outputTokens}
                                                    </td>
                                                    <td className="py-1">{formatCost(m.costUsd)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            {trace.spans.length === 0 ? (
                                <p className="text-sm text-neutral-500">Chưa có span nào được ghi nhận.</p>
                            ) : (
                                <ul className="space-y-1.5">
                                    {trace.spans.map((s) => (
                                        <li key={s.id} className="flex items-center gap-2 text-sm">
                                            <span
                                                className={`w-16 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] uppercase text-white ${KIND_COLOR[s.kind] ?? "bg-neutral-600"}`}
                                            >
                                                {KIND_LABEL[s.kind] ?? s.kind}
                                            </span>
                                            <span className="w-40 shrink-0 truncate font-mono text-xs text-neutral-300" title={s.name}>
                                                {s.name}
                                            </span>
                                            <span className="h-2 flex-1 overflow-hidden rounded bg-neutral-800">
                                                <span
                                                    className={`block h-full ${s.status === "error" ? "bg-red-600" : (KIND_COLOR[s.kind] ?? "bg-neutral-600")}`}
                                                    style={{ width: `${Math.max(2, ((s.durationMs ?? 0) / maxDurationMs) * 100)}%` }}
                                                />
                                            </span>
                                            <span className="w-16 shrink-0 text-right text-xs text-neutral-500">{formatMs(s.durationMs)}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </>
                    )}
                </div>
            )}
        </div>
    );
}
