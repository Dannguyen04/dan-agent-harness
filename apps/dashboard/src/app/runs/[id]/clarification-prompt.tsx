"use client";

import { useState } from "react";
import { api } from "@/lib/api-client";
import type { PendingClarification } from "@/lib/types";
import { useToast } from "@/components/toast";

export function ClarificationPrompt({
    runId,
    clarification,
}: {
    runId: string;
    clarification: PendingClarification;
}) {
    const { showToast } = useToast();
    const [freeText, setFreeText] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit(answer: string) {
        if (!answer.trim() || submitting) return;
        setSubmitting(true);
        setError(null);
        try {
            await api.answerRun(runId, answer);
            showToast("Answer submitted.", "success");
        } catch (err) {
            const message = err instanceof Error ? err.message : "Failed to submit answer.";
            setError(message);
            showToast(message, "error");
            setSubmitting(false);
        }
    }

    const hasOptions = clarification.options.length > 0;

    return (
        <div className="mb-6 rounded border border-amber-800 bg-amber-950/40 p-4">
            <p className="mb-3 text-sm text-amber-100">{clarification.question}</p>

            {hasOptions && (
                <div className="mb-3 flex flex-wrap gap-2">
                    {clarification.options.map((option) => (
                        <button
                            key={option}
                            disabled={submitting}
                            onClick={() => submit(option)}
                            className="rounded border border-amber-700 bg-amber-900 px-3 py-1.5 text-sm text-amber-100 hover:bg-amber-800 disabled:opacity-50"
                        >
                            {option}
                        </button>
                    ))}
                </div>
            )}

            {(!hasOptions || clarification.allowFreeText) && (
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit(freeText);
                    }}
                    className="flex gap-2"
                >
                    <input
                        type="text"
                        value={freeText}
                        onChange={(e) => setFreeText(e.target.value)}
                        disabled={submitting}
                        placeholder="Type an answer…"
                        className="flex-1 rounded border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm text-neutral-200 disabled:opacity-50"
                    />
                    <button
                        type="submit"
                        disabled={submitting}
                        className="rounded border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800 disabled:opacity-50"
                    >
                        Submit
                    </button>
                </form>
            )}

            {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
        </div>
    );
}
