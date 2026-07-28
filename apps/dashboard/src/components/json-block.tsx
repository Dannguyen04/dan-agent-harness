"use client";

import { useState } from "react";

// Lightweight JSON syntax highlighting without a dependency — matches
// quoted strings (keys vs. values, by whether a colon follows), numbers,
// and true/false/null, and colors each differently.
const TOKEN_PATTERN =
    /"(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(\s*:)?|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

export function highlightJson(json: string): React.ReactNode[] {
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    let key = 0;
    TOKEN_PATTERN.lastIndex = 0;
    while ((match = TOKEN_PATTERN.exec(json))) {
        if (match.index > lastIndex) parts.push(json.slice(lastIndex, match.index));
        const token = match[0];
        let className = "text-amber-300"; // number
        if (token === "true" || token === "false" || token === "null") {
            className = "text-purple-300";
        } else if (token.startsWith('"')) {
            className = /:\s*$/.test(token) ? "text-sky-300" : "text-emerald-300";
        }
        parts.push(
            <span key={key++} className={className}>
                {token}
            </span>,
        );
        lastIndex = TOKEN_PATTERN.lastIndex;
    }
    if (lastIndex < json.length) parts.push(json.slice(lastIndex));
    return parts;
}

export function JsonBlock({
    label,
    summary,
    value,
    initialOpen = false,
    resetKey,
}: {
    label: string;
    /** Rich summary line shown instead of `label`, e.g. a tool name + arg preview. */
    summary?: React.ReactNode;
    value: unknown;
    initialOpen?: boolean;
    resetKey?: number;
}) {
    // `open` is local state seeded from `initialOpen`, not bound to the prop
    // on every render — the run detail page polls and re-renders this tree
    // every 1.5s, and a controlled `open` prop would slam a manually
    // expanded block shut on the next poll tick. `resetKey` opts back into
    // the prop by forcing a remount (see Transcript's Expand/Collapse all).
    const [open, setOpen] = useState(initialOpen);

    return (
        <details
            key={resetKey}
            open={open}
            onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
            className="rounded border border-neutral-800 bg-neutral-900"
        >
            <summary className="cursor-pointer select-none px-3 py-1.5 text-xs font-medium text-neutral-400 hover:text-neutral-200">
                {summary ?? label}
            </summary>
            <pre className="overflow-x-auto whitespace-pre-wrap px-3 pb-3 text-xs text-neutral-300">
                {highlightJson(JSON.stringify(value, null, 2))}
            </pre>
        </details>
    );
}
