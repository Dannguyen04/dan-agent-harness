"use client";

import { useMemo, useState } from "react";
import type { ContentBlock } from "@harness/core";
import { JsonBlock } from "@/components/json-block";
import { Markdown } from "@/components/markdown";
import { artifactUrl } from "@/lib/api-client";
import type { MessageRow } from "@/lib/types";

const ROLE_LABEL: Record<string, string> = {
    user: "Người dùng",
    assistant: "Trợ lý",
    tool: "Công cụ",
    system: "Hệ thống",
};

const ROLE_STYLE: Record<string, { border: string; dot: string }> = {
    user: { border: "border-l-blue-600", dot: "bg-blue-500" },
    assistant: { border: "border-l-emerald-600", dot: "bg-emerald-500" },
    tool: { border: "border-l-purple-600", dot: "bg-purple-500" },
    system: { border: "border-l-neutral-600", dot: "bg-neutral-500" },
};

function truncate(s: string, n: number): string {
    const clean = s.replace(/\s+/g, " ").trim();
    return clean.length > n ? `${clean.slice(0, n)}…` : clean;
}

// Short "key: value, key: value, …" preview of a tool call's arguments, so
// the collapsed summary line says something useful without opening the JSON.
function previewArgs(input: unknown): string {
    if (input == null) return "";
    if (typeof input === "string") return truncate(input, 80);
    if (typeof input !== "object") return truncate(String(input), 80);
    const entries = Object.entries(input as Record<string, unknown>);
    if (entries.length === 0) return "";
    const shown = entries
        .slice(0, 2)
        .map(([k, v]) => `${k}: ${truncate(typeof v === "string" ? v : JSON.stringify(v), 40)}`);
    return shown.join(", ") + (entries.length > 2 ? ", …" : "");
}

function previewResultText(content: ContentBlock[]): string {
    const textBlock = content.find((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text");
    if (textBlock) return truncate(textBlock.text, 100);
    if (content.length === 0) return "(trống)";
    return `(${content.length} khối dữ liệu)`;
}

export function Transcript({ messages }: { messages: MessageRow[] }) {
    // `null` = no explicit choice yet, fall back to each block's own default
    // (e.g. errors start expanded). Toggling Expand/Collapse all sets this
    // and bumps `resetSignal` so every JsonBlock remounts and re-seeds from it.
    const [expandAllTo, setExpandAllTo] = useState<boolean | null>(null);
    const [resetSignal, setResetSignal] = useState(0);

    // tool_result blocks only carry a toolUseId — look the human-readable
    // tool name up from the tool_use block that requested it.
    const toolNames = useMemo(() => {
        const map = new Map<string, string>();
        for (const m of messages) {
            for (const b of m.blocks) {
                if (b.type === "tool_use") map.set(b.id, b.name);
            }
        }
        return map;
    }, [messages]);

    function setAll(open: boolean) {
        setExpandAllTo(open);
        setResetSignal((s) => s + 1);
    }

    if (messages.length === 0) return <p className="text-sm text-neutral-500">Chưa có bước nào.</p>;

    return (
        <div>
            <div className="mb-3 flex justify-end gap-3 text-xs">
                <button onClick={() => setAll(true)} className="text-neutral-400 hover:text-neutral-200 hover:underline">
                    Mở rộng tất cả
                </button>
                <button onClick={() => setAll(false)} className="text-neutral-400 hover:text-neutral-200 hover:underline">
                    Thu gọn tất cả
                </button>
            </div>
            <div className="space-y-3">
                {messages.map((m, i) => {
                    const style = ROLE_STYLE[m.role] ?? ROLE_STYLE.system;
                    return (
                        <div key={m.id} className={`rounded border border-l-4 border-neutral-800 p-3 ${style.border}`}>
                            <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
                                <span className={`inline-block h-1.5 w-1.5 rounded-full ${style.dot}`} />
                                {ROLE_LABEL[m.role] ?? m.role} · Bước {i + 1}
                            </div>
                            <div className="space-y-1.5">
                                {m.blocks.map((block, j) => (
                                    <Block
                                        key={j}
                                        block={block}
                                        toolNames={toolNames}
                                        expandAllTo={expandAllTo}
                                        resetSignal={resetSignal}
                                    />
                                ))}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function Block({
    block,
    toolNames,
    expandAllTo,
    resetSignal,
}: {
    block: ContentBlock;
    toolNames: Map<string, string>;
    expandAllTo: boolean | null;
    resetSignal: number;
}) {
    switch (block.type) {
        case "text":
            return <Markdown text={block.text} />;
        case "tool_use": {
            if (block.name === "ask_user") {
                const input = block.input as { question?: string; options?: string[] };
                return (
                    <div className="rounded border border-neutral-800 bg-neutral-900/50 p-2 text-sm text-neutral-200">
                        <span className="text-xs font-medium uppercase tracking-wide text-neutral-500">Hỏi người dùng</span>
                        <p className="mt-1">{input.question}</p>
                        {input.options && input.options.length > 0 && (
                            <p className="mt-1 text-xs text-neutral-500">Lựa chọn: {input.options.join(", ")}</p>
                        )}
                    </div>
                );
            }
            const args = previewArgs(block.input);
            return (
                <JsonBlock
                    label={`tool_use: ${block.name}`}
                    summary={
                        <span>
                            <span className="text-neutral-300">Gọi </span>
                            <span className="font-mono text-neutral-200">{block.name}</span>
                            {args && <span className="text-neutral-500"> — {args}</span>}
                        </span>
                    }
                    value={block.input}
                    initialOpen={expandAllTo ?? false}
                    resetKey={resetSignal}
                />
            );
        }
        case "tool_result": {
            const toolName = toolNames.get(block.toolUseId);
            const preview = previewResultText(block.content);
            return (
                <JsonBlock
                    label={block.isError ? "tool_result (error)" : "tool_result"}
                    summary={
                        <span>
                            <span className={block.isError ? "text-red-400" : "text-neutral-300"}>
                                {block.isError ? "Lỗi" : "Kết quả"}
                            </span>
                            {toolName && <span className="text-neutral-500"> · {toolName}</span>}
                            {preview && <span className="text-neutral-500"> — {preview}</span>}
                        </span>
                    }
                    value={block.content}
                    initialOpen={expandAllTo ?? block.isError ?? false}
                    resetKey={resetSignal}
                />
            );
        }
        case "thinking":
            return <ThinkingBlock text={block.text} expandAllTo={expandAllTo} resetKey={resetSignal} />;
        case "image":
            return (
                // eslint-disable-next-line @next/next/no-img-element -- served from the API's artifact store, not Next's image pipeline
                <img
                    src={artifactUrl(block.dataRef)}
                    alt=""
                    className="max-w-sm rounded border border-neutral-800"
                />
            );
        default:
            return null;
    }
}

// Thinking traces are often long and rarely what the user came to read —
// collapse to a one-line preview by default, same expand affordance as
// tool_use/tool_result so all technical detail behaves consistently.
function ThinkingBlock({
    text,
    expandAllTo,
    resetKey,
}: {
    text: string;
    expandAllTo: boolean | null;
    resetKey: number;
}) {
    const [open, setOpen] = useState(expandAllTo ?? false);
    return (
        <details
            key={resetKey}
            open={open}
            onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
            className="rounded border border-neutral-800 bg-neutral-900"
        >
            <summary className="cursor-pointer select-none px-3 py-1.5 text-xs font-medium text-neutral-500 hover:text-neutral-300">
                Suy nghĩ — {truncate(text, 90)}
            </summary>
            <div className="px-3 pb-3 text-neutral-400">
                <Markdown text={text} />
            </div>
        </details>
    );
}
