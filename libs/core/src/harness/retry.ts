// §6.6 of the design.

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const t = setTimeout(resolve, ms);
        signal.addEventListener(
            "abort",
            () => {
                clearTimeout(t);
                reject(signal.reason);
            },
            { once: true },
        );
    });
}

export interface RetryOptions<T> {
    maxAttempts: number;
    baseDelayMs: number;
    maxDelayMs: number;
    signal: AbortSignal;
    isRetryable: (err: unknown) => boolean;
    retryAfter?: (err: unknown) => number | undefined;
    onRetry?: (attempt: number, err: unknown) => void;
    /** Return a mutated input to retry with, or null to give up. */
    recover?: (err: unknown) => Promise<T | null>;
}

export async function withRetry<T, R>(
    fn: (input?: T) => Promise<R>,
    opts: RetryOptions<T>,
): Promise<R> {
    let input: T | undefined;
    let lastErr: unknown;

    for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
        opts.signal.throwIfAborted();
        try {
            return await fn(input);
        } catch (err) {
            lastErr = err;

            if (opts.recover) {
                const recovered = await opts.recover(err);
                if (recovered !== null) {
                    input = recovered;
                    continue;
                } // doesn't consume budget
            }
            if (!opts.isRetryable(err) || attempt === opts.maxAttempts)
                throw err;

            opts.onRetry?.(attempt, err);

            // Full jitter — decorrelated backoff. Critical when N workers hit the
            // same 429 simultaneously; naive exponential backoff re-synchronises them.
            const explicit = opts.retryAfter?.(err);
            const ceiling = Math.min(
                opts.maxDelayMs,
                opts.baseDelayMs * 2 ** (attempt - 1),
            );
            const delay = explicit ?? Math.random() * ceiling;

            await sleep(delay, opts.signal);
        }
    }
    throw lastErr;
}
