"use client";

export function JsonBlock({ label, value }: { label: string; value: unknown }) {
    return (
        <details className="rounded border border-neutral-800 bg-neutral-900">
            <summary className="cursor-pointer px-3 py-1.5 text-xs font-medium text-neutral-400">{label}</summary>
            <pre className="overflow-x-auto whitespace-pre-wrap px-3 pb-3 text-xs text-neutral-300">
                {JSON.stringify(value, null, 2)}
            </pre>
        </details>
    );
}
