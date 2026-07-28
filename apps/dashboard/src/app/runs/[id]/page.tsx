"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import { StatusBadge } from "@/components/status-badge";
import { useToast } from "@/components/toast";
import { formatCost } from "@/lib/format";
import type { RunDetail } from "@/lib/types";
import { Transcript } from "./transcript";
import { ClarificationPrompt } from "./clarification-prompt";
import { FollowUpForm } from "./follow-up-form";
import { ResultOutput } from "./result-output";
import { TracePanel } from "./trace-panel";

const POLL_MS = 1500;
const IN_FLIGHT: readonly string[] = ["PENDING", "RUNNING", "AWAITING_APPROVAL", "AWAITING_INPUT"];
const RETRYABLE: readonly string[] = ["FAILED", "CANCELLED", "BUDGET_EXCEEDED", "STALLED"];

export default function RunDetailPage({ params }: { params: { id: string } }) {
    const router = useRouter();
    const { showToast } = useToast();
    const [run, setRun] = useState<RunDetail | null>(null);
    const [notFound, setNotFound] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    // null = follow the computed default (open while running / no output yet,
    // collapsed once there's a result); a user click pins it explicitly so
    // polling doesn't snap the section shut/open under them.
    const [transcriptOpen, setTranscriptOpen] = useState<boolean | null>(null);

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

    if (notFound) return <p className="text-red-400">Không tìm thấy run này.</p>;
    if (!run) return <p className="text-neutral-500">Đang tải…</p>;

    async function onCancel() {
        setCancelling(true);
        try {
            await api.cancelRun(run!.id);
            showToast("Đã gửi yêu cầu huỷ.", "success");
        } catch (err) {
            showToast(err instanceof ApiError ? err.message : "Không thể huỷ run.", "error");
        } finally {
            setCancelling(false);
        }
    }

    function onRetry() {
        const qs = new URLSearchParams({
            agentKey: run!.agentVersion.agent.key,
            input: run!.input.text,
        });
        router.push(`/runs/new?${qs.toString()}`);
    }

    const inFlight = IN_FLIGHT.includes(run.status);
    // Once there's a result, the step-by-step log is secondary detail —
    // collapse it by default. While still running (or if it failed before
    // producing any output) keep it open since that log IS the useful signal.
    const transcriptDefaultOpen = inFlight || run.output == null;
    const showTranscript = transcriptOpen ?? transcriptDefaultOpen;

    return (
        <div>
            <div className="mb-6">
                <div className="mb-1 flex items-center gap-3">
                    <h1 className="font-mono text-lg" title={run.id}>
                        {run.id.slice(0, 8)}
                    </h1>
                    <StatusBadge status={run.status} />
                    {inFlight && <span className="text-xs text-neutral-500">đang cập nhật…</span>}
                    <div className="ml-auto flex gap-2">
                        {inFlight && (
                            <button
                                onClick={onCancel}
                                disabled={cancelling}
                                className="rounded border border-red-800 px-3 py-1.5 text-xs text-red-300 hover:bg-red-950 disabled:opacity-50"
                            >
                                {cancelling ? "Đang huỷ…" : "Huỷ run"}
                            </button>
                        )}
                        {RETRYABLE.includes(run.status) && (
                            <button
                                onClick={onRetry}
                                className="rounded border border-neutral-700 px-3 py-1.5 text-xs text-neutral-200 hover:bg-neutral-800"
                            >
                                Thử lại
                            </button>
                        )}
                    </div>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-neutral-400">
                    <Link href={`/agents/${run.agentVersion.agent.key}`} className="text-blue-400 hover:underline">
                        {run.agentVersion.agent.key}
                    </Link>
                    <span>{run.stepIndex} bước</span>
                    <span>{formatCost(run.totalCostUsd)}</span>
                    {run.delegationDepth > 0 && (
                        <span>
                            uỷ quyền từ{" "}
                            <Link href={`/runs/${run.delegatedFromRunId}`} className="text-blue-400 hover:underline">
                                {run.delegatedFromRunId?.slice(0, 8)}
                            </Link>{" "}
                            (cấp {run.delegationDepth})
                        </span>
                    )}
                    {run.followUpFromRunId && (
                        <span>
                            hỏi thêm từ{" "}
                            <Link href={`/runs/${run.followUpFromRunId}`} className="text-blue-400 hover:underline">
                                {run.followUpFromRunId.slice(0, 8)}
                            </Link>
                        </span>
                    )}
                </div>
            </div>

            {run.status === "AWAITING_INPUT" && run.pendingClarification && (
                <ClarificationPrompt runId={run.id} clarification={run.pendingClarification} />
            )}

            {run.error && (
                <div className="mb-6 rounded border border-red-900 bg-red-950 px-4 py-3 text-sm text-red-300">
                    <p className="mb-1 text-xs font-medium uppercase tracking-wide text-red-400">Lỗi</p>
                    {run.error.message}
                </div>
            )}

            {run.output != null ? (
                <div className="mb-6 rounded border border-neutral-800 bg-neutral-900 p-4">
                    <h2 className="mb-2 text-sm font-semibold text-neutral-300">Kết quả</h2>
                    {typeof run.output === "string" ? (
                        <ResultOutput text={run.output} />
                    ) : (
                        <pre className="overflow-x-auto whitespace-pre-wrap text-sm text-neutral-100">
                            {JSON.stringify(run.output, null, 2)}
                        </pre>
                    )}
                </div>
            ) : (
                inFlight && (
                    <div className="mb-6 rounded border border-dashed border-neutral-800 px-4 py-6 text-center text-sm text-neutral-500">
                        Agent đang xử lý, chưa có kết quả…
                    </div>
                )
            )}

            {!inFlight && (
                <FollowUpForm
                    runId={run.id}
                    agentKey={run.agentVersion.agent.key}
                    previousInput={run.input.text}
                    previousOutput={run.output}
                />
            )}

            <TracePanel runId={run.id} refreshKey={run.status} />

            {run.children.length > 0 && (
                <div className="mb-6">
                    <h2 className="mb-2 text-sm font-semibold text-neutral-300">Run con</h2>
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
                <button
                    onClick={() => setTranscriptOpen(!showTranscript)}
                    className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-neutral-300 hover:text-neutral-100"
                >
                    <span className={`inline-block transition-transform ${showTranscript ? "rotate-90" : ""}`}>›</span>
                    Nhật ký chi tiết ({run.messages.length} bước)
                </button>
                {showTranscript && <Transcript messages={run.messages} />}
            </div>
        </div>
    );
}
