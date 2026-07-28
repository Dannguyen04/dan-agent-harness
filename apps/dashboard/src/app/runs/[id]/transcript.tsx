"use client";

import type { ContentBlock } from "@harness/core";
import { JsonBlock } from "@/components/json-block";
import type { MessageRow } from "@/lib/types";

const ROLE_LABEL: Record<string, string> = {
    user: "User",
    assistant: "Assistant",
    tool: "Tool",
    system: "System",
};

export function Transcript({ messages }: { messages: MessageRow[] }) {
    if (messages.length === 0) return <p className="text-sm text-neutral-500">No messages yet.</p>;

    return (
        <div className="space-y-4">
            {messages.map((m) => (
                <div key={m.id} className="rounded border border-neutral-800 p-3">
                    <div className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
                        {ROLE_LABEL[m.role] ?? m.role} · seq {m.seq}
                    </div>
                    <div className="space-y-2">
                        {m.blocks.map((block, i) => (
                            <Block key={i} block={block} />
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

function Block({ block }: { block: ContentBlock }) {
    switch (block.type) {
        case "text":
            return <p className="whitespace-pre-wrap text-sm text-neutral-200">{block.text}</p>;
        case "tool_use":
            if (block.name === "ask_user") {
                const input = block.input as { question?: string; options?: string[] };
                return (
                    <div className="text-sm text-neutral-200">
                        <span className="text-xs font-medium uppercase tracking-wide text-neutral-500">ask_user</span>
                        <p className="mt-1">{input.question}</p>
                        {input.options && input.options.length > 0 && (
                            <p className="mt-1 text-xs text-neutral-500">Options: {input.options.join(", ")}</p>
                        )}
                    </div>
                );
            }
            return <JsonBlock label={`tool_use: ${block.name}`} value={block.input} />;
        case "tool_result":
            return (
                <JsonBlock
                    label={block.isError ? "tool_result (error)" : "tool_result"}
                    value={block.content}
                />
            );
        case "thinking":
            return <p className="whitespace-pre-wrap text-sm italic text-neutral-500">{block.text}</p>;
        case "image":
            return <p className="text-xs text-neutral-500">[image: {block.dataRef}]</p>;
        default:
            return null;
    }
}
