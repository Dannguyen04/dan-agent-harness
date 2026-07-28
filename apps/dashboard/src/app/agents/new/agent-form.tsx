"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api-client";
import type { CredentialSummary, ToolSpec } from "@/lib/types";

const PROVIDERS = ["anthropic", "openai", "google", "groq", "deepseek", "openrouter", "ollama"];

export function AgentForm({ tools, credentials }: { tools: ToolSpec[]; credentials: CredentialSummary[] }) {
    const router = useRouter();
    const [key, setKey] = useState("");
    const [name, setName] = useState("");
    const [systemPrompt, setSystemPrompt] = useState("");
    const [provider, setProvider] = useState(PROVIDERS[0]);
    const [model, setModel] = useState("");
    const [credentialRef, setCredentialRef] = useState("");
    const [toolKeys, setToolKeys] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    function toggleTool(name: string) {
        setToolKeys((prev) => (prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]));
    }

    async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        setError(null);
        setSubmitting(true);
        try {
            await api.createAgent({
                key,
                name,
                systemPrompt,
                model: { provider, model },
                toolKeys,
                credentialRef: credentialRef || undefined,
            });
            router.push(`/agents/${key}`);
        } catch (err) {
            setError(err instanceof ApiError ? err.message : "Failed to create agent.");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <form onSubmit={onSubmit} className="space-y-5">
            {error && <p className="rounded bg-red-950 px-3 py-2 text-sm text-red-300">{error}</p>}

            <div className="grid grid-cols-2 gap-4">
                <Field label="Key" hint="lowercase, unique, e.g. research-assistant">
                    <input
                        required
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                        pattern="^[a-z][a-z0-9_-]*$"
                        className="input"
                    />
                </Field>
                <Field label="Name">
                    <input required value={name} onChange={(e) => setName(e.target.value)} className="input" />
                </Field>
            </div>

            <Field label="System prompt">
                <textarea
                    required
                    rows={4}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    className="input"
                />
            </Field>

            <div className="grid grid-cols-3 gap-4">
                <Field label="Provider">
                    <select value={provider} onChange={(e) => setProvider(e.target.value)} className="input">
                        {PROVIDERS.map((p) => (
                            <option key={p} value={p}>
                                {p}
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label="Model" hint="e.g. gemini-flash-lite-latest">
                    <input required value={model} onChange={(e) => setModel(e.target.value)} className="input" />
                </Field>
                <Field label="Credential" hint="uses the provider's default if unset">
                    <select value={credentialRef} onChange={(e) => setCredentialRef(e.target.value)} className="input">
                        <option value="">(default)</option>
                        {credentials.map((c) => (
                            <option key={c.ref} value={c.ref}>
                                {c.ref} ({c.provider})
                            </option>
                        ))}
                    </select>
                </Field>
            </div>

            <Field label="Tools">
                <div className="flex flex-wrap gap-2">
                    {tools.map((tool) => (
                        <label
                            key={tool.name}
                            className={`cursor-pointer rounded border px-3 py-1.5 text-sm ${
                                toolKeys.includes(tool.name)
                                    ? "border-blue-500 bg-blue-950 text-blue-200"
                                    : "border-neutral-700 text-neutral-300"
                            }`}
                            title={tool.description}
                        >
                            <input
                                type="checkbox"
                                className="mr-1.5"
                                checked={toolKeys.includes(tool.name)}
                                onChange={() => toggleTool(tool.name)}
                            />
                            {tool.name}
                        </label>
                    ))}
                </div>
            </Field>

            <button
                type="submit"
                disabled={submitting}
                className="rounded bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 hover:bg-white disabled:opacity-50"
            >
                {submitting ? "Creating…" : "Create agent"}
            </button>
        </form>
    );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    return (
        <label className="block">
            <span className="mb-1 block text-sm font-medium text-neutral-300">{label}</span>
            {children}
            {hint && <span className="mt-1 block text-xs text-neutral-500">{hint}</span>}
        </label>
    );
}
