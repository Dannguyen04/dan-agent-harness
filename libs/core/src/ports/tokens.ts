// NestJS DI tokens for the ports the core layer depends on. The core module
// itself never provides implementations — apps wire adapters to these tokens.

export const LLM_PROVIDER_FACTORY = Symbol("LLM_PROVIDER_FACTORY");
export const EMBEDDING_PROVIDER = Symbol("EMBEDDING_PROVIDER");
export const MEMORY_MANAGER = Symbol("MEMORY_MANAGER");
export const RUN_REPOSITORY = Symbol("RUN_REPOSITORY");
export const RUN_LAUNCHER = Symbol("RUN_LAUNCHER");
export const AGENT_REGISTRY = Symbol("AGENT_REGISTRY");
export const TOOL_REGISTRY = Symbol("TOOL_REGISTRY");
export const TOOL_CALL_REPO = Symbol("TOOL_CALL_REPO");
export const TRACE_RECORDER = Symbol("TRACE_RECORDER");
export const POLICY_RESOLVER = Symbol("POLICY_RESOLVER");
export const APPROVAL_SERVICE = Symbol("APPROVAL_SERVICE");
export const CLARIFICATION_SERVICE = Symbol("CLARIFICATION_SERVICE");
export const ARTIFACT_STORE = Symbol("ARTIFACT_STORE");
export const CLOCK = Symbol("CLOCK");
