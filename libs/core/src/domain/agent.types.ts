// §3.2 of the design. An agent is a versioned, immutable row — not a class.

export interface ModelConfig {
    // A logical provider key resolved by LlmProviderFactory — "anthropic",
    // "google", or any OpenAI-compatible backend ("openai", "groq",
    // "deepseek", "openrouter", "ollama", ...). Left as `string` rather than
    // a closed union: new OpenAI-compatible backends are a credential +
    // base URL away, not a type change (see libs/llm/provider.factory.ts).
    provider: string;
    model: string;
    temperature?: number;
    maxOutputTokens: number;
    contextWindow: number;
    enablePromptCaching?: boolean;
    stopSequences?: string[];
}

export interface RunLimits {
    maxSteps: number; // hard iteration ceiling
    maxToolCallsPerStep: number;
    maxCostUsd: number;
    maxWallClockMs: number;
    maxConsecutiveToolErrors: number; // circuit breaker on flailing
    maxRepairAttemptsPerCall: number; // schema self-correction attempts
}

export interface MemoryPolicy {
    workingWindowTurns: number;
    summarization: {
        enabled: boolean;
        triggerAtTokens: number;
        targetTokens: number;
    } | null;
    semanticRecall: { enabled: boolean; topK: number; minScore: number } | null;
    pinnedFactsScope?: string;
    /** Set by the harness to force a more aggressive pass after ContextOverflowError. */
    aggressive?: boolean;
}

export interface AgentDefinition {
    readonly id: string;
    readonly key: string; // 'support-triage'
    readonly version: number; // immutable; new prompt ⇒ new version
    readonly name: string;
    readonly systemPrompt: string;
    readonly model: ModelConfig;
    readonly toolKeys: readonly string[]; // allowlist — deny by default
    readonly limits: RunLimits;
    readonly memory: MemoryPolicy;
    readonly outputSchema?: Record<string, unknown>; // JSON Schema for structured finals
    // Which credential this agent calls its model with — lets two agents on
    // the same provider use different API keys/accounts (cost isolation,
    // rate-limit isolation, different orgs), and lets a team mix providers
    // freely. Unset ⇒ LlmProviderFactory falls back to a single
    // provider-wide credential (env var), preserving single-agent setups.
    readonly credentialRef?: string;
}
