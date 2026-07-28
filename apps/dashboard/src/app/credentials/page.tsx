"use client";

import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api-client";
import type { CredentialSummary } from "@/lib/types";
import { useToast } from "@/components/toast";
import { ConfirmDialog } from "@/components/confirm-dialog";

const PROVIDERS = ["anthropic", "openai", "google", "groq", "deepseek", "openrouter", "ollama"];

export default function CredentialsPage() {
    const { showToast } = useToast();
    const [credentials, setCredentials] = useState<CredentialSummary[] | null>(null);
    const [ref, setRef] = useState("");
    const [provider, setProvider] = useState(PROVIDERS[0]);
    const [apiKey, setApiKey] = useState("");
    const [baseUrl, setBaseUrl] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [pendingDelete, setPendingDelete] = useState<string | null>(null);

    async function refresh() {
        setCredentials(await api.listCredentials());
    }

    useEffect(() => {
        refresh();
    }, []);

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        setError(null);
        setSubmitting(true);
        try {
            await api.upsertCredential({ ref, provider, apiKey, baseUrl: baseUrl || undefined });
            showToast(`Credential "${ref}" saved.`, "success");
            setRef("");
            setApiKey("");
            setBaseUrl("");
            await refresh();
        } catch (err) {
            const message = err instanceof ApiError ? err.message : "Failed to save credential.";
            setError(message);
            showToast(message, "error");
        } finally {
            setSubmitting(false);
        }
    }

    async function confirmDelete() {
        if (!pendingDelete) return;
        const ref = pendingDelete;
        setPendingDelete(null);
        try {
            await api.deleteCredential(ref);
            showToast(`Credential "${ref}" deleted.`, "success");
            await refresh();
        } catch (err) {
            showToast(err instanceof ApiError ? err.message : "Failed to delete credential.", "error");
        }
    }

    return (
        <div>
            <h1 className="mb-6 text-xl font-semibold">Credentials</h1>

            <div className="mb-8 overflow-hidden rounded border border-neutral-800">
                <table className="w-full text-left text-sm">
                    <thead className="bg-neutral-900 text-neutral-400">
                        <tr>
                            <th className="px-4 py-2 font-medium">Ref</th>
                            <th className="px-4 py-2 font-medium">Provider</th>
                            <th className="px-4 py-2 font-medium">Key</th>
                            <th className="px-4 py-2 font-medium">Base URL</th>
                            <th className="px-4 py-2" />
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-800">
                        {credentials === null ? (
                            <tr>
                                <td className="px-4 py-3 text-neutral-500" colSpan={5}>
                                    Loading…
                                </td>
                            </tr>
                        ) : credentials.length === 0 ? (
                            <tr>
                                <td className="px-4 py-3 text-neutral-500" colSpan={5}>
                                    No credentials yet — agents fall back to provider-wide env vars until you add one.
                                </td>
                            </tr>
                        ) : (
                            credentials.map((c) => (
                                <tr key={c.ref}>
                                    <td className="px-4 py-2 font-mono">{c.ref}</td>
                                    <td className="px-4 py-2 text-neutral-400">{c.provider}</td>
                                    <td className="px-4 py-2 font-mono text-neutral-400">{c.maskedKey}</td>
                                    <td className="px-4 py-2 text-neutral-500">{c.baseUrl ?? "—"}</td>
                                    <td className="px-4 py-2 text-right">
                                        <button onClick={() => setPendingDelete(c.ref)} className="text-xs text-red-400 hover:underline">
                                            Delete
                                        </button>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            <h2 className="mb-3 text-sm font-semibold text-neutral-300">Add credential</h2>
            <form onSubmit={onSubmit} className="space-y-4">
                {error && <p className="rounded bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>}
                <div className="grid grid-cols-2 gap-4">
                    <label className="block">
                        <span className="mb-1 block text-sm font-medium text-neutral-300">Ref</span>
                        <input
                            required
                            value={ref}
                            onChange={(e) => setRef(e.target.value)}
                            placeholder="e.g. researcher-openai"
                            className="input"
                        />
                    </label>
                    <label className="block">
                        <span className="mb-1 block text-sm font-medium text-neutral-300">Provider</span>
                        <select value={provider} onChange={(e) => setProvider(e.target.value)} className="input">
                            {PROVIDERS.map((p) => (
                                <option key={p} value={p}>
                                    {p}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                <div className="grid grid-cols-2 gap-4">
                    <label className="block">
                        <span className="mb-1 block text-sm font-medium text-neutral-300">API key</span>
                        <input
                            required
                            type="password"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            className="input"
                        />
                    </label>
                    <label className="block">
                        <span className="mb-1 block text-sm font-medium text-neutral-300">Base URL (optional)</span>
                        <input
                            value={baseUrl}
                            onChange={(e) => setBaseUrl(e.target.value)}
                            placeholder="for OpenAI-compatible backends"
                            className="input"
                        />
                    </label>
                </div>
                <button
                    type="submit"
                    disabled={submitting}
                    className="rounded bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-white disabled:opacity-50"
                >
                    {submitting ? "Saving…" : "Save credential"}
                </button>
            </form>

            <ConfirmDialog
                open={pendingDelete !== null}
                title="Delete credential"
                message={`Delete credential "${pendingDelete}"? Any agent using it will fall back to the provider-wide env var.`}
                confirmLabel="Delete"
                danger
                onConfirm={confirmDelete}
                onCancel={() => setPendingDelete(null)}
            />
        </div>
    );
}
