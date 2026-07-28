import { afterEach, describe, expect, it, vi } from "vitest";
import { withRetry } from "./retry";

describe("withRetry", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("returns the result on first success without retrying", async () => {
        const fn = vi.fn().mockResolvedValue("ok");
        const result = await withRetry(fn, {
            maxAttempts: 3,
            baseDelayMs: 10,
            maxDelayMs: 100,
            signal: new AbortController().signal,
            isRetryable: () => true,
        });
        expect(result).toBe("ok");
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("does not retry a non-retryable error", async () => {
        const err = new Error("fatal");
        const fn = vi.fn().mockRejectedValue(err);
        await expect(
            withRetry(fn, {
                maxAttempts: 3,
                baseDelayMs: 1,
                maxDelayMs: 10,
                signal: new AbortController().signal,
                isRetryable: () => false,
            }),
        ).rejects.toBe(err);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("retries a retryable error up to maxAttempts then throws the last error", async () => {
        const err = new Error("transient");
        const fn = vi.fn().mockRejectedValue(err);
        const onRetry = vi.fn();
        await expect(
            withRetry(fn, {
                maxAttempts: 3,
                baseDelayMs: 1,
                maxDelayMs: 5,
                signal: new AbortController().signal,
                isRetryable: () => true,
                onRetry,
            }),
        ).rejects.toBe(err);
        expect(fn).toHaveBeenCalledTimes(3);
        expect(onRetry).toHaveBeenCalledTimes(2);
    });

    it("succeeds after a retryable failure", async () => {
        const fn = vi.fn().mockRejectedValueOnce(new Error("transient")).mockResolvedValueOnce("ok");
        const result = await withRetry(fn, {
            maxAttempts: 3,
            baseDelayMs: 1,
            maxDelayMs: 5,
            signal: new AbortController().signal,
            isRetryable: () => true,
        });
        expect(result).toBe("ok");
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it("honors an explicit retryAfter delay instead of jittered backoff", async () => {
        vi.useFakeTimers();
        const fn = vi.fn().mockRejectedValueOnce(new Error("rate limited")).mockResolvedValueOnce("ok");
        const promise = withRetry(fn, {
            maxAttempts: 2,
            baseDelayMs: 1_000,
            maxDelayMs: 5_000,
            signal: new AbortController().signal,
            isRetryable: () => true,
            retryAfter: () => 250,
        });
        await vi.advanceTimersByTimeAsync(250);
        await expect(promise).resolves.toBe("ok");
    });

    it("rejects immediately without calling fn if the signal is already aborted", async () => {
        const controller = new AbortController();
        controller.abort(new Error("cancelled"));
        const fn = vi.fn();
        await expect(
            withRetry(fn, {
                maxAttempts: 3,
                baseDelayMs: 1,
                maxDelayMs: 5,
                signal: controller.signal,
                isRetryable: () => true,
            }),
        ).rejects.toThrow();
        expect(fn).not.toHaveBeenCalled();
    });

    it("aborts mid-backoff when the signal fires during the wait", async () => {
        vi.useFakeTimers();
        const controller = new AbortController();
        const fn = vi.fn().mockRejectedValue(new Error("transient"));
        const promise = withRetry(fn, {
            maxAttempts: 3,
            baseDelayMs: 10_000,
            maxDelayMs: 10_000,
            signal: controller.signal,
            isRetryable: () => true,
        });
        promise.catch(() => {}); // observed below; suppress the unhandled-rejection warning in between
        await vi.advanceTimersByTimeAsync(0); // let the failed attempt register its setTimeout
        controller.abort(new Error("cancelled mid-wait"));
        await expect(promise).rejects.toThrow("cancelled mid-wait");
    });

    it("lets recover() supply a fresh input and bypass the isRetryable check", async () => {
        const overflow = new Error("overflow");
        const fn = vi
            .fn()
            .mockImplementationOnce(async () => {
                throw overflow;
            })
            .mockImplementationOnce(async (input?: string) => `handled:${input}`);
        const result = await withRetry(fn, {
            maxAttempts: 2,
            baseDelayMs: 1,
            maxDelayMs: 5,
            signal: new AbortController().signal,
            isRetryable: () => false, // recover() must bypass this, or the error would be thrown immediately
            recover: async (err) => (err === overflow ? "shrunk" : null),
        });
        expect(result).toBe("handled:shrunk");
        expect(fn).toHaveBeenCalledTimes(2);
    });
});
