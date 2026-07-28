"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import { useToast } from "@/components/toast";

export function FollowUpForm({
    runId,
    agentKey,
    previousInput,
    previousOutput,
}: {
    runId: string;
    agentKey: string;
    previousInput: string;
    previousOutput: unknown;
}) {
    const router = useRouter();
    const { showToast } = useToast();
    const [message, setMessage] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (!message.trim() || submitting) return;
        setSubmitting(true);
        setError(null);

        // The backend has no notion of a conversation thread across runs
        // (each Run is its own message log) — so a follow-up is a brand new
        // run, with the prior exchange folded into its input text so the
        // agent has the context to act on "làm rõ"/"sửa lại" style replies.
        const outputText =
            previousOutput == null
                ? "(không có)"
                : typeof previousOutput === "string"
                  ? previousOutput
                  : JSON.stringify(previousOutput);
        const composed = [
            `Yêu cầu trước đó: ${previousInput}`,
            `Kết quả trước đó: ${outputText}`,
            `Yêu cầu bổ sung / làm rõ: ${message}`,
        ].join("\n\n");

        try {
            const { runId: newRunId } = await api.createRun({
                agentKey,
                input: composed,
                followUpFromRunId: runId,
            });
            showToast("Đã tạo run hỏi thêm.", "success");
            router.push(`/runs/${newRunId}`);
        } catch (err) {
            const msg = err instanceof ApiError ? err.message : "Không thể tạo run hỏi thêm.";
            setError(msg);
            showToast(msg, "error");
            setSubmitting(false);
        }
    }

    return (
        <div className="mb-6 rounded border border-neutral-800 bg-neutral-900/50 p-4">
            <h2 className="mb-1 text-sm font-semibold text-neutral-300">Chưa đúng ý bạn?</h2>
            <p className="mb-3 text-xs text-neutral-500">
                Hỏi thêm để agent làm rõ hoặc sửa lại kết quả — hệ thống sẽ tạo một run mới kèm bối cảnh của run này.
            </p>
            <form onSubmit={onSubmit} className="flex gap-2">
                <textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    disabled={submitting}
                    rows={2}
                    placeholder="Ví dụ: kết quả chưa đúng ý, hãy…"
                    className="input flex-1"
                />
                <button
                    type="submit"
                    disabled={submitting || !message.trim()}
                    className="self-start rounded border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800 disabled:opacity-50"
                >
                    {submitting ? "Đang gửi…" : "Hỏi thêm"}
                </button>
            </form>
            {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
        </div>
    );
}
