// One of the two Phase 1 builtin tools (§4 project structure lists
// builtin/http-request.tool.ts, sql-query.tool.ts, vector-search.tool.ts,
// code-exec.tool.ts — this fills the same slot with zero external
// dependencies, so a fresh checkout can demo a multi-step tool-using run
// without provisioning a warehouse).

import { Injectable } from "@nestjs/common";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolOutcome } from "@harness/core";
import { HarnessTool } from "../tool.decorator";

const schema = z.object({
    expression: z
        .string()
        .min(1)
        .max(200)
        .describe(
            'An arithmetic expression using +, -, *, /, %, ^, parentheses, and decimal numbers. E.g. "(4.5 + 2) * 3 / 7".',
        ),
});

class ExpressionError extends Error {}

/** Recursive-descent parser/evaluator — deliberately not `eval`/`Function`. */
function evaluate(expr: string): number {
    let i = 0;

    function peek(): string {
        return expr[i];
    }
    function skipWs(): void {
        while (i < expr.length && /\s/.test(expr[i])) i++;
    }
    function parseNumber(): number {
        skipWs();
        const start = i;
        if (peek() === "-") i++;
        while (i < expr.length && /[0-9.]/.test(expr[i])) i++;
        const text = expr.slice(start, i);
        if (!text || text === "-") throw new ExpressionError(`Expected a number at position ${start}`);
        const n = Number(text);
        if (Number.isNaN(n)) throw new ExpressionError(`Invalid number "${text}"`);
        return n;
    }
    function parseAtom(): number {
        skipWs();
        if (peek() === "(") {
            i++;
            const v = parseExpr();
            skipWs();
            if (peek() !== ")") throw new ExpressionError("Missing closing parenthesis");
            i++;
            return v;
        }
        return parseNumber();
    }
    function parsePow(): number {
        const base = parseAtom();
        skipWs();
        if (peek() === "^") {
            i++;
            return Math.pow(base, parsePow());
        }
        return base;
    }
    function parseTerm(): number {
        let v = parsePow();
        for (;;) {
            skipWs();
            const op = peek();
            if (op === "*" || op === "/" || op === "%") {
                i++;
                const rhs = parsePow();
                if (op === "*") v *= rhs;
                else if (op === "/") {
                    if (rhs === 0) throw new ExpressionError("Division by zero");
                    v /= rhs;
                } else v %= rhs;
            } else break;
        }
        return v;
    }
    function parseExpr(): number {
        let v = parseTerm();
        for (;;) {
            skipWs();
            const op = peek();
            if (op === "+" || op === "-") {
                i++;
                const rhs = parseTerm();
                v = op === "+" ? v + rhs : v - rhs;
            } else break;
        }
        return v;
    }

    const result = parseExpr();
    skipWs();
    if (i !== expr.length) throw new ExpressionError(`Unexpected character at position ${i}: "${expr[i]}"`);
    return result;
}

@Injectable()
@HarnessTool()
export class CalculatorTool implements ToolDefinition<z.infer<typeof schema>, { result: number }> {
    readonly key = "calculator";
    readonly description =
        "Evaluate an arithmetic expression and return the numeric result. Supports " +
        "+, -, *, /, %, ^, parentheses, and decimals. Use this for any arithmetic " +
        "instead of computing it yourself — the model is unreliable at multi-digit math.";
    readonly schema = schema;
    readonly annotations = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        requiresApproval: false,
        timeoutMs: 1_000,
        maxResultChars: 200,
        requiredScopes: [] as const,
        taintsContext: false,
        costHintUsd: 0,
    };

    async execute(
        input: z.infer<typeof schema>,
        _ctx: ToolContext,
    ): Promise<ToolOutcome<{ result: number }>> {
        try {
            const result = evaluate(input.expression);
            if (!Number.isFinite(result)) {
                return {
                    ok: false,
                    error: { code: "VALIDATION", message: "Expression did not evaluate to a finite number.", retryable: true },
                };
            }
            return { ok: true, value: { result }, display: String(result) };
        } catch (err) {
            return {
                ok: false,
                error: {
                    code: "VALIDATION",
                    message: `Could not evaluate expression: ${(err as Error).message}. Rewrite it using only +, -, *, /, %, ^, parentheses, and numbers.`,
                    retryable: true,
                },
            };
        }
    }
}
