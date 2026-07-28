// §6.5 (context compiler) of the design. "Where correctness usually breaks."
//
// Turn boundaries, not message boundaries. A tool_use block whose matching
// tool_result was evicted makes the request structurally invalid — the
// provider rejects it outright. Group first, then evict whole groups.
//
// That groupIntoAtomicTurns method is the single most bug-prone piece of any
// harness. Naive sliding-window truncation will eventually slice between a
// tool_use and its tool_result, the provider returns a 400, and it only
// reproduces on long runs. Write a property test for it.

import { Injectable } from "@nestjs/common";
import type { AgentMessage, ContentBlock } from "../domain/message.types";
import type { MemoryHit } from "../ports/memory.interface";
import type { CompiledContext, TokenBudget } from "../ports/memory.interface";

export interface PinnedFact {
    content: string;
}

export interface SummaryRow {
    content: string;
}

export interface CompileInput {
    systemPrompt: string;
    pinned: PinnedFact[];
    recalled: MemoryHit[];
    summary: SummaryRow | null;
    messages: AgentMessage[];
    budget: TokenBudget;
    workingWindowTurns: number;
}

interface AtomicTurn {
    messages: AgentMessage[];
    messageIds: string[];
    tokens: number;
    isFirstUserTurn: boolean;
}

/** Rough fallback for text that isn't a persisted, pre-counted message (e.g. the system prompt). */
function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
}

@Injectable()
export class ContextCompiler {
    compile(input: CompileInput): CompiledContext {
        const system = this.buildSystem(input);
        const reserve = input.budget.reserveForOutput + estimateTokens(system);
        const available = input.budget.contextWindow - reserve;

        const dropped: string[] = [];
        const groups = this.groupIntoAtomicTurns(input.messages);

        let used = groups.reduce((n, g) => n + g.tokens, 0);
        let head = 0;

        // Always keep: the first user turn (the task) + the most recent N turns.
        const protectedTail = Math.max(2, input.workingWindowTurns);
        while (used > available && head < groups.length - protectedTail) {
            if (groups[head].isFirstUserTurn) {
                head++;
                continue;
            }
            used -= groups[head].tokens;
            dropped.push(...groups[head].messageIds);
            head++;
        }

        let kept = groups.slice(head).flatMap((g) => g.messages);

        // Last resort: hard-truncate oversized individual blocks in place.
        if (used > available) {
            kept = this.truncateOversizedBlocks(kept, available);
        }

        return {
            system,
            messages: kept,
            estimatedTokens: reserve + used,
            droppedMessageIds: dropped,
            summaryApplied: Boolean(input.summary),
        };
    }

    private buildSystem(input: CompileInput): string {
        const parts = [input.systemPrompt];

        if (input.pinned.length) {
            parts.push(
                "## Known facts\n" + input.pinned.map((f) => `- ${f.content}`).join("\n"),
            );
        }
        if (input.recalled.length) {
            parts.push(
                "## Possibly relevant memories (retrieved, may be stale)\n" +
                    input.recalled.map((m) => `- [${m.score.toFixed(2)}] ${m.content}`).join("\n"),
            );
        }
        if (input.summary) {
            parts.push("## Summary of earlier conversation\n" + input.summary.content);
        }
        // Ordering is deliberate: stable content first so prompt caching hits.
        return parts.join("\n\n");
    }

    private groupIntoAtomicTurns(messages: AgentMessage[]): AtomicTurn[] {
        const groups: AtomicTurn[] = [];
        let current: AgentMessage[] = [];
        const pendingToolUseIds = new Set<string>();

        for (const msg of messages) {
            current.push(msg);
            for (const b of msg.blocks) {
                if (b.type === "tool_use") pendingToolUseIds.add(b.id);
                if (b.type === "tool_result") pendingToolUseIds.delete(b.toolUseId);
            }
            // Close the group only when every tool_use has its tool_result.
            if (pendingToolUseIds.size === 0) {
                groups.push(this.toTurn(current, groups.length === 0));
                current = [];
            }
        }
        if (current.length) groups.push(this.toTurn(current, groups.length === 0));
        return groups;
    }

    private toTurn(messages: AgentMessage[], isFirst: boolean): AtomicTurn {
        return {
            messages,
            messageIds: messages.map((m) => m.id),
            tokens: messages.reduce(
                (n, m) => n + (m.tokenCount ?? estimateTokens(JSON.stringify(m.blocks))),
                0,
            ),
            isFirstUserTurn: isFirst && messages[0]?.role === "user",
        };
    }

    /**
     * Trims the largest text/tool_result blocks (oldest-first among the
     * survivors) until the transcript fits. Never touches tool_use blocks —
     * truncating those would desync the provider's function-call ids.
     */
    private truncateOversizedBlocks(
        messages: AgentMessage[],
        available: number,
    ): AgentMessage[] {
        const result = messages.map((m) => ({ ...m, blocks: [...m.blocks] as ContentBlock[] }));

        const totalTokens = () =>
            result.reduce(
                (n, m) => n + (m.tokenCount ?? estimateTokens(JSON.stringify(m.blocks))),
                0,
            );

        const MIN_CHARS = 200;
        for (const msg of result) {
            if (totalTokens() <= available) break;
            for (let i = 0; i < msg.blocks.length; i++) {
                if (totalTokens() <= available) break;
                const block = msg.blocks[i];
                if (block.type === "text" && block.text.length > MIN_CHARS) {
                    const keep = Math.max(MIN_CHARS, Math.floor(block.text.length * 0.5));
                    msg.blocks[i] = {
                        ...block,
                        text: block.text.slice(0, keep) + "\n[...truncated to fit context window...]",
                    };
                    (msg as { tokenCount: number | null }).tokenCount = null;
                }
            }
        }
        return result;
    }
}
