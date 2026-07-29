import { describe, expect, it } from "vitest";
import { toToolResultBlock } from "./utils";

describe("toToolResultBlock", () => {
    it("emits an image content block for an image/* artifact", () => {
        const block = toToolResultBlock({
            toolCallId: "call-1",
            toolKey: "generate_image",
            outcome: {
                ok: true,
                value: { dataRef: "images/run-1/abc.png" },
                display: "Generated image",
                artifacts: [{ id: "images/run-1/abc.png", key: "images/run-1/abc.png", mediaType: "image/png", bytes: 42 }],
            },
        });

        expect(block.type).toBe("tool_result");
        if (block.type !== "tool_result") throw new Error("unreachable");
        expect(block.content).toContainEqual({ type: "text", text: "Generated image" });
        expect(block.content).toContainEqual({ type: "image", mediaType: "image/png", dataRef: "images/run-1/abc.png" });
    });

    it("ignores non-image artifacts", () => {
        const block = toToolResultBlock({
            toolCallId: "call-2",
            toolKey: "http_request",
            outcome: {
                ok: true,
                value: { ok: true },
                artifacts: [{ id: "a", key: "tool-results/a.json", mediaType: "application/json", bytes: 10 }],
            },
        });

        if (block.type !== "tool_result") throw new Error("unreachable");
        expect(block.content.some((c) => c.type === "image")).toBe(false);
    });

    it("does not attach images for a failed outcome", () => {
        const block = toToolResultBlock({
            toolCallId: "call-3",
            toolKey: "generate_image",
            outcome: { ok: false, error: { code: "UPSTREAM", message: "boom", retryable: true } },
        });

        if (block.type !== "tool_result") throw new Error("unreachable");
        expect(block.isError).toBe(true);
        expect(block.content).toEqual([{ type: "text", text: "boom" }]);
    });
});
