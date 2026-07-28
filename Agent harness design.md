# Agent Harness — Architecture & Core Implementation

**Stack:** NestJS 10 · TypeScript 5 · PostgreSQL 16 (+ pgvector) · Prisma · BullMQ/Redis · Next.js 14 dashboard
**Status:** Reference design, v1

---

## Table of Contents

1. [Design Principles](#1-design-principles)
2. [High-Level Architecture](#2-high-level-architecture)
3. [Core Interfaces](#3-core-interfaces)
4. [Project Structure](#4-project-structure)
5. [Data Model (Prisma)](#5-data-model-prisma)
6. [Core Implementation](#6-core-implementation)
7. [Error Recovery Strategy](#7-error-recovery-strategy)
8. [Evaluation, Cost & Observability](#8-evaluation-cost--observability)
9. [Dashboard (Next.js)](#9-dashboard-nextjs)
10. [ADRs](#10-architecture-decision-records)
11. [Build Order](#11-build-order)

---

## 1. Design Principles

Five decisions drive everything else. If you remember nothing else from this document, remember these.

**1. The loop is a persisted state machine, not a `for` loop.**
The single biggest difference between a demo agent and a production harness is durability. Every step is committed to Postgres before the next one starts. A worker can die mid-run and another picks it up from the exact cursor. This one decision unlocks resumability, human-in-the-loop approvals, time-travel debugging, and run forking — none of which you can retrofit onto an in-memory loop.

**2. Tool errors are data, not exceptions.**
A failing tool is usually _feedback for the model_, not a fatal condition. `execute()` returns a discriminated union (`{ok: true} | {ok: false, error}`) rather than throwing. Only infrastructure failures throw. The model sees a structured error, self-corrects, and continues.

**3. The harness is stateless; state lives in `RunContext`.**
`AgentHarness` is a singleton NestJS provider handling many concurrent runs. It holds zero mutable instance state. Every mutation targets an explicit `RunContext` passed down the call stack. This is non-negotiable for concurrency correctness.

**4. Agents are data, not subclasses.**
An agent is a row: system prompt, model config, tool allowlist, limits. Adding an agent requires no deploy. Behavioral variation goes through an optional `AgentPolicy` hook interface, not inheritance. (Open/Closed + Interface Segregation.)

**5. Everything is priced and traced at the point of occurrence.**
Cost is computed from provider-reported usage at the moment the call returns, against a versioned pricing table. It's never recomputed later, never estimated client-side.

---

## 2. High-Level Architecture

### 2.1 Component View

```mermaid
graph TB
  subgraph Client
    UI[Next.js Dashboard]
    SDK[API Clients / Your Apps]
  end

  subgraph "API Tier — NestJS (stateless, horizontally scaled)"
    GW[REST Controllers + Zod validation]
    SSE[SSE / WebSocket Gateway]
    AUTH[Auth + Tenant Guard]
  end

  subgraph "Execution Tier — NestJS Workers"
    Q[BullMQ Consumer]
    HARNESS[AgentHarness<br/>execution loop]
    REG[ToolRegistry]
    MEM[MemoryManager]
    LLM[LlmProvider adapters]
    GUARD[BudgetGuard]
  end

  subgraph "Sandbox Tier"
    SBX[Container / gVisor<br/>code exec, shell, browser]
    PROXY[Egress allowlist proxy]
  end

  subgraph Persistence
    PG[(PostgreSQL 16<br/>+ pgvector)]
    REDIS[(Redis<br/>queue · pubsub · rate limit)]
    S3[(Object Store<br/>large artifacts)]
  end

  subgraph "Eval Tier"
    EVAL[Eval Runner]
    GRADE[Graders: deterministic · LLM-judge · trajectory]
  end

  UI --> GW
  SDK --> GW
  UI -.live stream.-> SSE
  GW --> AUTH --> Q
  Q --> HARNESS
  HARNESS --> REG --> SBX
  SBX --> PROXY
  HARNESS --> MEM --> PG
  HARNESS --> LLM
  HARNESS --> GUARD
  HARNESS -->|spans, messages, usage| PG
  HARNESS -->|events| REDIS
  REDIS -.fan-out.-> SSE
  REG --> S3
  EVAL --> Q
  EVAL --> GRADE --> PG
```

### 2.2 Why the API tier and execution tier are separate processes

An agent run is a long-lived, bursty, failure-prone workload lasting seconds to hours. If it runs inside your HTTP process:

- a deploy kills every in-flight run,
- one runaway agent starves the event loop for all API traffic,
- you cannot scale request handling and agent execution independently (they have completely different resource profiles),
- you have no natural retry boundary.

`POST /runs` writes a `Run` row in `PENDING`, enqueues a BullMQ job, and returns `202` with the run id in single-digit milliseconds. Workers pull. Scale workers on queue depth, API pods on RPS.

The cost is that the worker can't push to the client's HTTP connection directly. Fixed by having workers publish to a Redis channel (`run:{id}:events`) that any API pod subscribes to and relays over SSE.

### 2.3 The execution loop, conceptually

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> RUNNING: worker leases run
  RUNNING --> COMPILING: assemble context from memory
  COMPILING --> CALLING_MODEL: budget pre-flight OK
  CALLING_MODEL --> EXECUTING_TOOLS: stop_reason = tool_use
  CALLING_MODEL --> COMPLETED: stop_reason = end_turn
  EXECUTING_TOOLS --> COMPILING: results appended
  EXECUTING_TOOLS --> AWAITING_APPROVAL: tool requires human sign-off
  AWAITING_APPROVAL --> EXECUTING_TOOLS: approved
  AWAITING_APPROVAL --> CANCELLED: rejected / timed out
  RUNNING --> BUDGET_EXCEEDED: cost/steps/wallclock breach
  RUNNING --> STALLED: loop-detector trip
  CALLING_MODEL --> FAILED: non-retryable provider error
  COMPLETED --> [*]
  FAILED --> [*]
  CANCELLED --> [*]
```

`AWAITING_APPROVAL` is the state that proves the design. A run can sit there for three days across a deploy and a worker restart, then resume exactly where it stopped — because the entire loop state is in Postgres, not in a stack frame.

### 2.4 Layer boundaries

```text
Controller  →  Service        →  Harness        →  Ports          →  Adapters
(HTTP only)    (orchestration)   (domain logic)    (interfaces)      (Prisma, Anthropic, Redis)
```

The `core/` layer imports **nothing** from `infra/`. It depends only on interfaces it declares itself. This is what makes the harness testable without a database, and what lets you swap Postgres for something else in the memory layer without touching the loop. (Dependency Inversion.)

---

## 3. Core Interfaces

### 3.1 Messages — provider-agnostic

```ts
// src/core/domain/message.types.ts

export type MessageRole = "system" | "user" | "assistant" | "tool";

export type ContentBlock =
    | { type: "text"; text: string }
    | { type: "thinking"; text: string; signature?: string }
    | { type: "image"; mediaType: string; dataRef: string } // pointer to object store
    | { type: "tool_use"; id: string; name: string; input: unknown }
    | {
          type: "tool_result";
          toolUseId: string;
          content: ContentBlock[];
          isError: boolean;
          truncated?: { originalBytes: number; artifactId: string };
      };

export interface AgentMessage {
    readonly id: string;
    readonly runId: string;
    readonly seq: number; // monotonic per run — the resumption cursor
    readonly role: MessageRole;
    readonly blocks: readonly ContentBlock[];
    readonly tokenCount: number | null; // cached; counting is not free
    readonly createdAt: Date;
    readonly metadata?: Readonly<Record<string, unknown>>;
}
```

> **Why a neutral block format?** Anthropic, OpenAI, and Gemini all encode tool calls differently. Normalising at the boundary means the loop, the memory layer, the trace viewer, and the eval graders each need exactly one implementation. Adapters translate on the way in and out.

### 3.2 Agent

```ts
// src/core/domain/agent.types.ts

export interface ModelConfig {
    provider: "anthropic" | "openai" | "google";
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
}

/** An agent is a versioned, immutable row. Not a class. */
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
}
```

### 3.3 AgentPolicy — every method optional (ISP)

```ts
// src/core/domain/agent-policy.interface.ts

export interface AgentPolicy {
    readonly key: string;

    /** Inject dynamic context (user profile, date, retrieved docs) into the system prompt. */
    buildSystemPrompt?(ctx: RunContext, base: string): Promise<string>;

    /** Last chance to mutate the outbound request. Guardrails, prompt injection, few-shots. */
    onBeforeModelCall?(ctx: RunContext, req: LlmRequest): Promise<LlmRequest>;

    /** Inspect/annotate the model response. Cannot mutate history. */
    onAfterModelCall?(ctx: RunContext, res: LlmResponse): Promise<void>;

    /** Post-process a tool result before it enters context (redaction, reshaping). */
    onToolResult?(
        ctx: RunContext,
        call: ToolInvocation,
        result: ToolOutcome,
    ): Promise<ToolOutcome>;

    /** Custom termination beyond stop_reason (e.g. "stop once `submit` was called"). */
    shouldContinue?(ctx: RunContext): Promise<boolean>;

    /** Parse/validate the final answer against `outputSchema`. */
    parseFinalOutput?(blocks: readonly ContentBlock[]): Promise<unknown>;
}
```

95% of agents supply zero hooks — they're pure config. The 5% that need real behaviour implement only the one or two methods they care about. No base class, no `super()` calls, no template-method inheritance chain.

### 3.4 Tool Registry

```ts
// src/core/ports/tool.interface.ts
import { z } from "zod";

export interface ToolAnnotations {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean; // safe to re-run after a crash without checking
    requiresApproval: boolean; // suspends the run for human sign-off
    timeoutMs: number;
    maxResultChars: number; // overflow → object store + pointer
    requiredScopes: readonly string[];
    taintsContext: boolean; // output is untrusted external text
    costHintUsd?: number;
}

export interface ToolContext {
    readonly runId: string;
    readonly stepIndex: number;
    readonly toolCallId: string;
    readonly principal: Principal; // whose authority this run acts under
    readonly signal: AbortSignal;
    readonly logger: Logger;
    readonly secrets: SecretResolver; // resolved at call time — never in args
    emit(event: ToolProgressEvent): void;
}

export type ToolErrorCode =
    | "VALIDATION"
    | "PERMISSION"
    | "TIMEOUT"
    | "RATE_LIMIT"
    | "NOT_FOUND"
    | "UPSTREAM"
    | "INTERNAL"
    | "ABORTED";

export interface ToolError {
    code: ToolErrorCode;
    message: string; // goes to the model — must be actionable
    retryable: boolean;
    details?: unknown; // logged only
}

export type ToolOutcome<O = unknown> =
    | { ok: true; value: O; display?: string; artifacts?: ArtifactRef[] }
    | { ok: false; error: ToolError };

export interface ToolDefinition<I = unknown, O = unknown> {
    readonly key: string;
    readonly description: string; // this IS prompt engineering — treat it as such
    readonly schema: z.ZodType<I>;
    readonly annotations: ToolAnnotations;
    execute(input: I, ctx: ToolContext): Promise<ToolOutcome<O>>;
}
```

> **Why `ToolOutcome` instead of throwing?** Because in an agent loop, a 404 from a search tool is not an error condition — it's information the model needs in order to try a different query. Modelling it as a return value forces you to design the message the model will read. Modelling it as an exception means it gets stringified by accident at some catch site, and the model receives `"[object Object]"`.

### 3.5 Memory Manager

```ts
// src/core/ports/memory.interface.ts

export interface TokenBudget {
    contextWindow: number;
    reserveForOutput: number;
    reserveForSystem: number;
    get available(): number;
}

export interface RecallQuery {
    scope: string; // tenant / user / session partition
    query: string;
    topK: number;
    minScore: number;
    kinds?: MemoryKind[];
}

export type MemoryKind =
    | "fact"
    | "preference"
    | "episode"
    | "artifact"
    | "scratchpad";

export interface MemoryManager {
    /** Read-side: assemble the exact message array for the next model call. */
    loadWorkingSet(
        ctx: RunContext,
        budget: TokenBudget,
    ): Promise<CompiledContext>;

    /** Write-side: append turns transactionally, return persisted rows with seq assigned. */
    append(ctx: RunContext, messages: DraftMessage[]): Promise<AgentMessage[]>;

    /** Long-term semantic store (pgvector). */
    recall(q: RecallQuery): Promise<MemoryHit[]>;
    write(items: MemoryWrite[]): Promise<void>;

    /** Compact the transcript when it outgrows the window. */
    compact(ctx: RunContext, policy: MemoryPolicy): Promise<void>;
}

export interface CompiledContext {
    system: string;
    messages: AgentMessage[];
    estimatedTokens: number;
    droppedMessageIds: string[]; // for the trace — show what the model could NOT see
    summaryApplied: boolean;
}
```

`droppedMessageIds` matters more than it looks. When an agent "forgets" something and behaves oddly, the first debugging question is _did the model actually see that message?_ The trace should answer it without you guessing.

### 3.6 LLM Provider port

```ts
// src/core/ports/llm-provider.interface.ts

export interface LlmRequest {
    model: string;
    system: string | SystemBlock[]; // array enables cache breakpoints
    messages: AgentMessage[];
    tools: ToolSpec[];
    maxTokens: number;
    temperature?: number;
    stopSequences?: string[];
    signal: AbortSignal;
}

export type StopReason =
    | "end_turn"
    | "tool_use"
    | "max_tokens"
    | "stop_sequence"
    | "refusal";

export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
}

export interface LlmResponse {
    blocks: ContentBlock[];
    stopReason: StopReason;
    usage: TokenUsage;
    model: string;
    providerRequestId?: string; // for support escalations
    latencyMs: number;
}

export interface LlmProvider {
    readonly name: string;
    complete(req: LlmRequest): Promise<LlmResponse>;
    stream(req: LlmRequest): AsyncIterable<LlmStreamEvent>;
    countTokens(
        req: Pick<LlmRequest, "model" | "system" | "messages" | "tools">,
    ): Promise<number>;
}
```

### 3.7 The loop's own contract

```ts
// src/core/ports/harness.interface.ts

export interface RunContext {
    readonly runId: string;
    readonly tenantId: string;
    readonly agent: AgentDefinition;
    readonly policy: AgentPolicy;
    readonly principal: Principal;
    readonly signal: AbortSignal;

    // mutable per-run accumulators (owned by the context, never by the harness)
    stepIndex: number;
    costUsd: number;
    tokensIn: number;
    tokensOut: number;
    consecutiveToolErrors: number;
    readonly startedAt: number;
    readonly recentCallFingerprints: string[];
}

export interface RunResult {
    status: RunStatus;
    output: unknown | null;
    steps: number;
    costUsd: number;
    error?: SerializedError;
}

export interface HarnessPort {
    execute(runId: string, signal: AbortSignal): Promise<RunResult>;
}
```

---

## 4. Project Structure

```text
agent-harness/
├── apps/
│   ├── api/                          # NestJS HTTP tier (stateless)
│   │   └── src/main.ts
│   ├── worker/                       # NestJS worker tier (BullMQ consumers)
│   │   └── src/main.ts
│   └── dashboard/                    # Next.js 14 App Router
│
├── libs/
│   ├── core/                         # ← ZERO infra imports. Pure domain.
│   │   └── src/
│   │       ├── domain/
│   │       │   ├── message.types.ts
│   │       │   ├── agent.types.ts
│   │       │   ├── run.types.ts
│   │       │   ├── errors.ts                 # HarnessError hierarchy
│   │       │   └── agent-policy.interface.ts
│   │       ├── ports/                        # interfaces the core depends on
│   │       │   ├── llm-provider.interface.ts
│   │       │   ├── memory.interface.ts
│   │       │   ├── tool.interface.ts
│   │       │   ├── run-repository.interface.ts
│   │       │   └── trace-recorder.interface.ts
│   │       └── harness/
│   │           ├── agent-harness.ts          # ★ the execution loop
│   │           ├── tool-dispatcher.ts        # parallel exec, timeout, idempotency
│   │           ├── context-compiler.ts       # window packing + pair integrity
│   │           ├── budget-guard.ts
│   │           ├── loop-detector.ts
│   │           └── retry.ts                  # classify + backoff
│   │
│   ├── tools/                        # tool implementations, one file each
│   │   └── src/
│   │       ├── tool.decorator.ts             # @HarnessTool() → auto-discovery
│   │       ├── tool-registry.service.ts      # ★
│   │       ├── builtin/
│   │       │   ├── http-request.tool.ts
│   │       │   ├── sql-query.tool.ts
│   │       │   ├── vector-search.tool.ts
│   │       │   └── code-exec.tool.ts
│   │       └── sandbox/
│   │           ├── sandbox.service.ts
│   │           └── egress-proxy.ts
│   │
│   ├── memory/
│   │   └── src/
│   │       ├── postgres-memory.service.ts    # ★ MemoryManager impl
│   │       ├── summarizer.service.ts
│   │       ├── embedding.service.ts
│   │       └── token-counter.service.ts
│   │
│   ├── llm/
│   │   └── src/
│   │       ├── anthropic.adapter.ts
│   │       ├── openai.adapter.ts
│   │       ├── provider.factory.ts
│   │       ├── circuit-breaker.ts
│   │       └── replay.adapter.ts             # deterministic test fixtures ("VCR")
│   │
│   ├── telemetry/
│   │   └── src/
│   │       ├── trace-recorder.service.ts     # spans → Postgres + OTel
│   │       ├── cost-calculator.service.ts
│   │       ├── pricing.repository.ts
│   │       └── event-bus.service.ts          # Redis pub/sub → SSE
│   │
│   ├── evaluation/
│   │   └── src/
│   │       ├── eval-runner.service.ts
│   │       ├── graders/
│   │       │   ├── exact-match.grader.ts
│   │       │   ├── json-schema.grader.ts
│   │       │   ├── llm-judge.grader.ts
│   │       │   └── trajectory.grader.ts
│   │       └── regression.service.ts
│   │
│   └── persistence/
│       └── src/
│           ├── prisma.service.ts
│           └── repositories/
│               ├── run.repository.ts
│               ├── message.repository.ts
│               └── tool-call.repository.ts
│
├── prisma/
│   ├── schema.prisma
│   └── migrations/
└── test/
    ├── fixtures/llm/                 # recorded provider responses
    └── e2e/
```

**Enforce the boundary in CI.** A lint rule is cheaper than an architecture review:

```jsonc
// .eslintrc.json
{
    "rules": {
        "no-restricted-imports": [
            "error",
            {
                "patterns": [
                    {
                        "group": [
                            "@harness/persistence/*",
                            "@prisma/client",
                            "ioredis",
                            "@anthropic-ai/sdk",
                        ],
                        "message": "libs/core must depend only on its own ports. Inject an adapter instead.",
                    },
                ],
            },
        ],
    },
    "overrides": [
        {
            "files": ["libs/core/**"],
            "rules": {
                /* rule above applies here only */
            },
        },
    ],
}
```

---

## 5. Data Model (Prisma)

```prisma
// prisma/schema.prisma
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["postgresqlExtensions"]
}

datasource db {
  provider   = "postgresql"
  url        = env("DATABASE_URL")
  extensions = [vector, pg_trgm, pgcrypto]
}

// ─────────────── Agent definitions (immutable versions) ───────────────

model Agent {
  id        String         @id @default(uuid()) @db.Uuid
  tenantId  String         @db.Uuid
  key       String
  name      String
  archived  Boolean        @default(false)
  createdAt DateTime       @default(now())
  versions  AgentVersion[]

  @@unique([tenantId, key])
}

model AgentVersion {
  id           String  @id @default(uuid()) @db.Uuid
  agentId      String  @db.Uuid
  version      Int
  systemPrompt String  @db.Text
  modelConfig  Json
  toolKeys     String[]
  limits       Json
  memoryPolicy Json
  outputSchema Json?
  policyKey    String?  // resolves to an AgentPolicy provider, if any
  createdBy    String   @db.Uuid
  createdAt    DateTime @default(now())

  agent Agent @relation(fields: [agentId], references: [id])
  runs  Run[]

  @@unique([agentId, version])
}

// ─────────────── Runs ───────────────

enum RunStatus {
  PENDING
  RUNNING
  AWAITING_APPROVAL
  COMPLETED
  FAILED
  CANCELLED
  BUDGET_EXCEEDED
  STALLED
}

model Run {
  id             String    @id @default(uuid()) @db.Uuid
  tenantId       String    @db.Uuid
  agentVersionId String    @db.Uuid
  sessionId      String?   @db.Uuid          // groups runs into a conversation
  parentRunId    String?   @db.Uuid          // set when forked from another run
  forkedAtSeq    Int?

  status      RunStatus @default(PENDING)
  input       Json
  output      Json?
  error       Json?

  stepIndex   Int      @default(0)
  cursorSeq   Int      @default(0)           // ★ resumption point
  totalCostUsd Decimal @default(0) @db.Decimal(12, 6)
  tokensIn    Int      @default(0)
  tokensOut   Int      @default(0)
  consecutiveToolErrors Int @default(0)      // ★ persisted so the circuit breaker survives a worker restart

  // Lease: lets a supervisor reclaim runs from dead workers
  leaseOwner     String?
  leaseExpiresAt DateTime?

  idempotencyKey String?
  createdAt   DateTime  @default(now())
  startedAt   DateTime?
  endedAt     DateTime?

  agentVersion AgentVersion @relation(fields: [agentVersionId], references: [id])
  messages     Message[]
  toolCalls    ToolCall[]
  spans        Span[]
  usageEvents  UsageEvent[]
  approvals    Approval[]

  @@unique([tenantId, idempotencyKey])
  @@index([tenantId, status, createdAt(sort: Desc)])
  @@index([sessionId, createdAt])
  @@index([status, leaseExpiresAt])            // reaper query
}

// ─────────────── Transcript ───────────────

model Message {
  id         String   @id @default(uuid()) @db.Uuid
  runId      String   @db.Uuid
  seq        Int
  role       String
  blocks     Json                              // ContentBlock[]
  tokenCount Int?
  metadata   Json?
  createdAt  DateTime @default(now())

  run Run @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@unique([runId, seq])
  @@index([runId, seq])
}

enum ToolCallStatus { PENDING RUNNING SUCCEEDED FAILED REJECTED TIMED_OUT }

model ToolCall {
  id          String         // == the provider's tool_use id — unique per run, NOT globally
  runId       String         @db.Uuid
  messageId   String?        @db.Uuid
  stepIndex   Int
  toolKey     String
  args        Json
  status      ToolCallStatus @default(PENDING)
  result      Json?
  error       Json?
  attempt     Int            @default(1)
  durationMs  Int?
  resultBytes Int?
  artifactRef String?                           // object-store key when truncated
  startedAt   DateTime?
  endedAt     DateTime?

  run Run @relation(fields: [runId], references: [id], onDelete: Cascade)

  // Composite PK, not a bare `id @id`. Provider tool_use ids are only
  // guaranteed unique within the request that produced them — the
  // `ReplayAdapter` fixtures (§11) replay the *same* recorded response,
  // and therefore the same tool_use ids, across many different test runs.
  // A global `id @id` collides the first time two runs replay one fixture
  // concurrently; scoping the key by (runId, id) removes that assumption.
  @@id([runId, id])
  @@index([runId, stepIndex])
  @@index([toolKey, status, startedAt])         // powers per-tool reliability charts
}

// ─────────────── Observability ───────────────

model Span {
  id         String    @id @default(uuid()) @db.Uuid
  runId      String    @db.Uuid
  parentId   String?   @db.Uuid
  name       String
  kind       String                             // run | step | llm_call | tool_call | memory
  status     String                             // ok | error
  attributes Json
  startedAt  DateTime
  endedAt    DateTime?
  durationMs Int?

  run Run @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@index([runId, startedAt])
  @@index([kind, startedAt])
}

model UsageEvent {
  id               String   @id @default(uuid()) @db.Uuid
  runId            String   @db.Uuid
  spanId           String?  @db.Uuid
  provider         String
  model            String
  inputTokens      Int
  outputTokens     Int
  cacheReadTokens  Int      @default(0)
  cacheWriteTokens Int      @default(0)
  costUsd          Decimal  @db.Decimal(12, 6)
  pricingVersionId String   @db.Uuid
  createdAt        DateTime @default(now())

  run Run @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@index([runId])
  @@index([model, createdAt])
}

model ModelPricing {
  id                String   @id @default(uuid()) @db.Uuid
  provider          String
  model             String
  inputPerMTok      Decimal  @db.Decimal(10, 4)
  outputPerMTok     Decimal  @db.Decimal(10, 4)
  cacheWritePerMTok Decimal  @db.Decimal(10, 4)
  cacheReadPerMTok  Decimal  @db.Decimal(10, 4)
  effectiveFrom     DateTime
  effectiveTo       DateTime?

  @@index([provider, model, effectiveFrom])
}

// ─────────────── Memory ───────────────

model MemoryItem {
  id             String   @id @default(uuid()) @db.Uuid
  tenantId       String   @db.Uuid
  scope          String                          // e.g. "user:123" | "session:abc"
  kind           String                          // fact | preference | episode | scratchpad
  content        String   @db.Text
  embedding      Unsupported("vector(1536)")?
  importance     Float    @default(0.5)
  sourceRunId    String?  @db.Uuid
  metadata       Json?
  lastAccessedAt DateTime @default(now())
  expiresAt      DateTime?
  createdAt      DateTime @default(now())

  @@index([tenantId, scope, kind])
}

model Summary {
  id         String   @id @default(uuid()) @db.Uuid
  runId      String   @db.Uuid
  fromSeq    Int
  toSeq      Int
  content    String   @db.Text
  tokenCount Int
  createdAt  DateTime @default(now())

  @@index([runId, toSeq])
}

// ─────────────── Human in the loop ───────────────

enum ApprovalStatus { PENDING APPROVED REJECTED EXPIRED }

model Approval {
  id          String         @id @default(uuid()) @db.Uuid
  runId       String         @db.Uuid
  toolCallId  String
  status      ApprovalStatus @default(PENDING)
  reason      String?
  requestedAt DateTime       @default(now())
  expiresAt   DateTime
  decidedAt   DateTime?
  decidedBy   String?        @db.Uuid

  run Run @relation(fields: [runId], references: [id], onDelete: Cascade)

  @@index([status, expiresAt])
}

// ─────────────── Evaluation ───────────────

model EvalSuite {
  id       String     @id @default(uuid()) @db.Uuid
  tenantId String     @db.Uuid
  key      String
  name     String
  cases    EvalCase[]
  evalRuns EvalRun[]

  @@unique([tenantId, key])
}

model EvalCase {
  id          String @id @default(uuid()) @db.Uuid
  suiteId     String @db.Uuid
  externalId  String
  input       Json
  expected    Json?
  graderSpecs Json                 // GraderSpec[]
  tags        String[]
  weight      Float  @default(1)

  suite   EvalSuite    @relation(fields: [suiteId], references: [id])
  results EvalResult[]

  @@unique([suiteId, externalId])
}

model EvalRun {
  id             String    @id @default(uuid()) @db.Uuid
  suiteId        String    @db.Uuid
  agentVersionId String    @db.Uuid
  status         String
  passRate       Float?
  avgCostUsd     Decimal?  @db.Decimal(12, 6)
  p95LatencyMs   Int?
  baselineRunId  String?   @db.Uuid
  startedAt      DateTime  @default(now())
  endedAt        DateTime?

  suite   EvalSuite    @relation(fields: [suiteId], references: [id])
  results EvalResult[]
}

model EvalResult {
  id         String   @id @default(uuid()) @db.Uuid
  evalRunId  String   @db.Uuid
  caseId     String   @db.Uuid
  runId      String?  @db.Uuid
  passed     Boolean
  score      Float
  graderData Json
  costUsd    Decimal  @db.Decimal(12, 6)
  latencyMs  Int
  createdAt  DateTime @default(now())

  evalRun EvalRun  @relation(fields: [evalRunId], references: [id])
  case    EvalCase @relation(fields: [caseId], references: [id])

  @@index([evalRunId, passed])
}
```

**Migration note.** `Span`, `Message`, and `UsageEvent` are your highest-volume tables — a single 40-step run writes ~200 rows. Once you pass a few million rows, declare them `PARTITION BY RANGE (created_at)` monthly and drop old partitions instead of running `DELETE`. Prisma can't express partitioning, so add it as a raw SQL migration:

```sql
-- migrations/xxx_partition_spans/migration.sql
CREATE INDEX CONCURRENTLY idx_spans_run_start ON "Span" ("runId", "startedAt");
-- + partition DDL when volume justifies it
```

---

## 6. Core Implementation

### 6.1 Error hierarchy

Everything hinges on this distinction: **which errors does the model see, and which abort the run?**

```ts
// libs/core/src/domain/errors.ts

export abstract class HarnessError extends Error {
    abstract readonly code: string;
    abstract readonly terminal: boolean; // true ⇒ abort run, false ⇒ model can recover
    constructor(
        message: string,
        readonly context: Record<string, unknown> = {},
    ) {
        super(message);
        this.name = new.target.name;
        Error.captureStackTrace?.(this, new.target);
    }
}

/** Provider said no in a way retrying won't fix (auth, invalid model, content policy). */
export class ProviderFatalError extends HarnessError {
    readonly code = "PROVIDER_FATAL";
    readonly terminal = true;
}

/** Transient: 429, 500, 529, socket hang-up. Retried with backoff. */
export class ProviderTransientError extends HarnessError {
    readonly code = "PROVIDER_TRANSIENT";
    readonly terminal = false;
    constructor(
        msg: string,
        readonly retryAfterMs?: number,
        ctx = {},
    ) {
        super(msg, ctx);
    }
}

/** Prompt exceeded the window. Triggers forced compaction + one retry. */
export class ContextOverflowError extends HarnessError {
    readonly code = "CONTEXT_OVERFLOW";
    readonly terminal = false;
}

export class BudgetExceededError extends HarnessError {
    readonly code = "BUDGET_EXCEEDED";
    readonly terminal = true;
    constructor(
        readonly dimension: "cost" | "steps" | "time" | "tokens",
        msg: string,
    ) {
        super(msg);
    }
}

export class RunCancelledError extends HarnessError {
    readonly code = "RUN_CANCELLED";
    readonly terminal = true;
}

/** Not an error — a control-flow signal that suspends the run. */
export class ApprovalRequiredSignal extends HarnessError {
    readonly code = "APPROVAL_REQUIRED";
    readonly terminal = false;
    constructor(
        readonly toolCallId: string,
        readonly approvalId: string,
    ) {
        super(`Approval required for tool call ${toolCallId}`);
    }
}

export class LoopStalledError extends HarnessError {
    readonly code = "LOOP_STALLED";
    readonly terminal = true;
}
```

### 6.2 `AgentHarness` — the orchestrator

```ts
// libs/core/src/harness/agent-harness.ts
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
    LLM_PROVIDER_FACTORY,
    MEMORY_MANAGER,
    RUN_REPOSITORY,
    TOOL_REGISTRY,
    TRACE_RECORDER,
    POLICY_RESOLVER,
    CLOCK,
} from "../ports/tokens";

/**
 * Stateless orchestrator. One singleton serves every concurrent run;
 * all mutable state lives in the RunContext passed through the call stack.
 */
@Injectable()
export class AgentHarness implements HarnessPort {
    private readonly log = new Logger(AgentHarness.name);

    constructor(
        @Inject(RUN_REPOSITORY) private readonly runs: RunRepository,
        @Inject(MEMORY_MANAGER) private readonly memory: MemoryManager,
        @Inject(TOOL_REGISTRY) private readonly tools: ToolRegistryPort,
        @Inject(LLM_PROVIDER_FACTORY)
        private readonly providers: LlmProviderFactory,
        @Inject(TRACE_RECORDER) private readonly trace: TraceRecorder,
        @Inject(POLICY_RESOLVER) private readonly policies: PolicyResolver,
        @Inject(CLOCK) private readonly clock: Clock,
        private readonly dispatcher: ToolDispatcher,
        private readonly budget: BudgetGuard,
        private readonly loopDetector: LoopDetector,
    ) {}

    async execute(runId: string, signal: AbortSignal): Promise<RunResult> {
        const ctx = await this.hydrate(runId, signal);

        return this.trace.span(
            {
                runId,
                name: "run",
                kind: "run",
                attributes: {
                    agent: ctx.agent.key,
                    version: ctx.agent.version,
                },
            },
            async () => {
                try {
                    await this.runs.markRunning(runId, this.clock.now());
                    const result = await this.loop(ctx);
                    await this.runs.finalize(runId, result);
                    return result;
                } catch (err) {
                    return this.handleTerminal(ctx, err);
                }
            },
        );
    }

    // ── main loop ────────────────────────────────────────────────────────

    private async loop(ctx: RunContext): Promise<RunResult> {
        // Crash recovery: finish any tool calls that were dispatched but never resolved.
        await this.recoverOrphanedToolCalls(ctx);

        while (true) {
            ctx.signal.throwIfAborted();
            this.budget.assertWithinLimits(ctx); // steps · cost · wall-clock

            if (
                ctx.policy.shouldContinue &&
                !(await ctx.policy.shouldContinue(ctx))
            ) {
                return this.finish(
                    ctx,
                    "COMPLETED",
                    await this.readFinalOutput(ctx),
                );
            }

            const step = await this.runStep(ctx);

            if (step.kind === "final") {
                return this.finish(ctx, "COMPLETED", step.output);
            }
            // step.kind === 'continue' → tool results are persisted; iterate.
            ctx.stepIndex += 1;
        }
    }

    /** One full turn: compile context → call model → dispatch tools. */
    private async runStep(ctx: RunContext): Promise<StepOutcome> {
        return this.trace.span(
            { runId: ctx.runId, name: `step.${ctx.stepIndex}`, kind: "step" },
            async () => {
                // 1 ── Assemble the context window.
                const budget = this.budget.tokenBudget(ctx);
                const compiled = await this.memory.loadWorkingSet(ctx, budget);

                // 2 ── Build the request, let the policy have the last word.
                let request: LlmRequest = {
                    model: ctx.agent.model.model,
                    system: await this.resolveSystem(ctx, compiled.system),
                    messages: compiled.messages,
                    tools: this.tools.describeForModel(ctx.agent.toolKeys),
                    maxTokens: ctx.agent.model.maxOutputTokens,
                    temperature: ctx.agent.model.temperature,
                    stopSequences: ctx.agent.model.stopSequences,
                    signal: ctx.signal,
                };
                if (ctx.policy.onBeforeModelCall) {
                    request = await ctx.policy.onBeforeModelCall(ctx, request);
                }

                // 3 ── Call the model (retry + compaction fallback inside).
                const response = await this.callModel(ctx, request);
                await ctx.policy.onAfterModelCall?.(ctx, response);

                // 4 ── Persist the assistant turn BEFORE running any tool.
                //      Ordering matters: if we crash mid-tool, replay finds the tool_use
                //      blocks and reconciles instead of re-asking the model.
                const [assistantMsg] = await this.memory.append(ctx, [
                    { role: "assistant", blocks: response.blocks },
                ]);
                await this.runs.advanceCursor(
                    ctx.runId,
                    assistantMsg.seq,
                    ctx.stepIndex,
                );

                // 5 ── Terminal?
                const toolUses = response.blocks.filter(isToolUse);
                if (
                    response.stopReason !== "tool_use" ||
                    toolUses.length === 0
                ) {
                    if (response.stopReason === "max_tokens") {
                        this.log.warn(
                            { runId: ctx.runId },
                            "Truncated by max_tokens — output may be partial",
                        );
                    }
                    return {
                        kind: "final",
                        output: await this.readFinalOutput(
                            ctx,
                            response.blocks,
                        ),
                    };
                }

                // 6 ── Guard against degenerate repetition before spending money on tools.
                this.loopDetector.assertProgress(ctx, toolUses);

                // 7 ── Dispatch tools concurrently; every call yields exactly one tool_result.
                const results = await this.dispatcher.dispatch(
                    ctx,
                    toolUses,
                    assistantMsg.id,
                );

                await this.updateErrorStreak(ctx, results);

                const [toolMsg] = await this.memory.append(ctx, [
                    { role: "user", blocks: results.map(toToolResultBlock) },
                ]);
                await this.runs.advanceCursor(
                    ctx.runId,
                    toolMsg.seq,
                    ctx.stepIndex,
                );

                // 8 ── Compact opportunistically, outside the critical path of the next call.
                await this.memory.compact(ctx, ctx.agent.memory);

                return { kind: "continue" };
            },
        );
    }

    // ── model invocation with layered recovery ───────────────────────────

    private async callModel(
        ctx: RunContext,
        req: LlmRequest,
    ): Promise<LlmResponse> {
        const provider = this.providers.for(ctx.agent.model.provider);

        return this.trace.span(
            {
                runId: ctx.runId,
                name: "llm_call",
                kind: "llm_call",
                attributes: { model: req.model },
            },
            async (span) => {
                const response = await withRetry(() => provider.complete(req), {
                    maxAttempts: 5,
                    baseDelayMs: 500,
                    maxDelayMs: 30_000,
                    signal: ctx.signal,
                    isRetryable: (e) => e instanceof ProviderTransientError,
                    retryAfter: (e) =>
                        (e as ProviderTransientError).retryAfterMs,
                    onRetry: (attempt, err) =>
                        this.trace.event(span, "llm_retry", {
                            attempt,
                            error: String(err),
                        }),

                    // Context overflow is retryable *only after* we shrink the prompt.
                    recover: async (err) => {
                        if (!(err instanceof ContextOverflowError)) return null;
                        await this.memory.compact(ctx, {
                            ...ctx.agent.memory,
                            aggressive: true,
                        } as MemoryPolicy);
                        const shrunk = await this.memory.loadWorkingSet(
                            ctx,
                            this.budget.tokenBudget(ctx),
                        );
                        return {
                            ...req,
                            messages: shrunk.messages,
                        } as LlmRequest;
                    },
                });

                // Cost is recorded exactly once, here, from provider-reported usage.
                const cost = await this.trace.recordUsage(ctx, span, response);
                ctx.costUsd += cost;
                ctx.tokensIn += response.usage.inputTokens;
                ctx.tokensOut += response.usage.outputTokens;
                await this.runs.incrementUsage(ctx.runId, response.usage, cost);

                return response;
            },
        );
    }

    // ── crash recovery ───────────────────────────────────────────────────

    /**
     * If the worker died between "assistant emitted tool_use" and "tool_result
     * appended", the transcript is structurally invalid — the provider rejects a
     * tool_use with no matching tool_result. Reconcile before resuming.
     */
    private async recoverOrphanedToolCalls(ctx: RunContext): Promise<void> {
        const orphans = await this.runs.findUnresolvedToolCalls(ctx.runId);
        if (orphans.length === 0) return;

        this.log.warn(
            { runId: ctx.runId, count: orphans.length },
            "Recovering orphaned tool calls",
        );

        const results = await Promise.all(
            orphans.map(async (call) => {
                const tool = this.tools.tryGet(call.toolKey);
                // Safe to replay only if the tool declares itself idempotent.
                if (
                    tool?.annotations.idempotentHint &&
                    call.status !== "RUNNING"
                ) {
                    return this.dispatcher.dispatchOne(ctx, call);
                }
                return {
                    toolCallId: call.id,
                    outcome: {
                        ok: false as const,
                        error: {
                            code: "INTERNAL" as const,
                            message:
                                "This tool call was interrupted by a system restart and its outcome is unknown. " +
                                "Verify the current state before retrying.",
                            retryable: true,
                        },
                    },
                };
            }),
        );

        await this.memory.append(ctx, [
            { role: "user", blocks: results.map(toToolResultBlock) },
        ]);
    }

    // ── helpers ──────────────────────────────────────────────────────────

    private async hydrate(
        runId: string,
        signal: AbortSignal,
    ): Promise<RunContext> {
        const run = await this.runs.loadWithAgent(runId);
        return {
            runId,
            tenantId: run.tenantId,
            agent: run.agent,
            policy: this.policies.resolve(run.agent),
            principal: run.principal,
            signal,
            stepIndex: run.stepIndex,
            costUsd: Number(run.totalCostUsd),
            tokensIn: run.tokensIn,
            tokensOut: run.tokensOut,
            // Rehydrated, not reset to zero — otherwise a crash right before a
            // circuit-breaker trip gives the agent a fresh error/repetition
            // budget on every resume, defeating both guards.
            consecutiveToolErrors: run.consecutiveToolErrors,
            startedAt: run.startedAt?.getTime() ?? this.clock.now(),
            recentCallFingerprints: await this.loopDetector.hydrateFingerprints(
                runId,
            ),
        };
    }

    private async resolveSystem(
        ctx: RunContext,
        base: string,
    ): Promise<string | SystemBlock[]> {
        const text = ctx.policy.buildSystemPrompt
            ? await ctx.policy.buildSystemPrompt(ctx, base)
            : base;

        if (!ctx.agent.model.enablePromptCaching) return text;
        // Stable prefix first, marked cacheable — this is where the money is saved.
        return [{ type: "text", text, cacheControl: { type: "ephemeral" } }];
    }

    private async updateErrorStreak(
        ctx: RunContext,
        results: DispatchResult[],
    ): Promise<void> {
        const allFailed =
            results.length > 0 && results.every((r) => !r.outcome.ok);
        ctx.consecutiveToolErrors = allFailed
            ? ctx.consecutiveToolErrors + 1
            : 0;

        // Persisted immediately — this counter is a circuit breaker, and a
        // breaker that resets to zero on every worker restart isn't one.
        await this.runs.updateErrorStreak(
            ctx.runId,
            ctx.consecutiveToolErrors,
        );

        if (
            ctx.consecutiveToolErrors >=
            ctx.agent.limits.maxConsecutiveToolErrors
        ) {
            throw new LoopStalledError(
                `Agent failed ${ctx.consecutiveToolErrors} consecutive tool steps`,
                { runId: ctx.runId },
            );
        }
    }

    private async readFinalOutput(
        ctx: RunContext,
        blocks?: readonly ContentBlock[],
    ): Promise<unknown> {
        const finalBlocks =
            blocks ?? (await this.runs.lastAssistantBlocks(ctx.runId));
        if (ctx.policy.parseFinalOutput)
            return ctx.policy.parseFinalOutput(finalBlocks);
        return finalBlocks
            .filter(isText)
            .map((b) => b.text)
            .join("\n")
            .trim();
    }

    private async handleTerminal(
        ctx: RunContext,
        err: unknown,
    ): Promise<RunResult> {
        if (err instanceof ApprovalRequiredSignal) {
            await this.runs.suspend(ctx.runId, "AWAITING_APPROVAL", {
                approvalId: err.approvalId,
            });
            return {
                status: "AWAITING_APPROVAL",
                output: null,
                steps: ctx.stepIndex,
                costUsd: ctx.costUsd,
            };
        }

        const status: RunStatus =
            err instanceof BudgetExceededError
                ? "BUDGET_EXCEEDED"
                : err instanceof RunCancelledError
                  ? "CANCELLED"
                  : err instanceof LoopStalledError
                    ? "STALLED"
                    : "FAILED";

        const serialized = serializeError(err);
        await this.runs.finalize(ctx.runId, {
            status,
            output: null,
            steps: ctx.stepIndex,
            costUsd: ctx.costUsd,
            error: serialized,
        });
        this.log.error({ runId: ctx.runId, err: serialized }, "Run terminated");
        return {
            status,
            output: null,
            steps: ctx.stepIndex,
            costUsd: ctx.costUsd,
            error: serialized,
        };
    }

    private async finish(
        ctx: RunContext,
        status: RunStatus,
        output: unknown,
    ): Promise<RunResult> {
        return { status, output, steps: ctx.stepIndex, costUsd: ctx.costUsd };
    }
}
```

**Two ordering decisions worth defending:**

- _Persist the assistant message before executing tools_ (step 4). If you execute first and crash, on resume you have a tool result with no tool call to attach it to — an unrecoverable transcript. Persisting first means the worst case is a duplicate side effect, which `recoverOrphanedToolCalls` handles explicitly by asking the model to verify state.
- _Budget check at the top of the loop, not after_ (step in `loop`). Checking afterwards means you always overshoot by one call — and one call can be expensive.

### 6.3 `ToolDispatcher` — parallel execution with recovery

```ts
// libs/core/src/harness/tool-dispatcher.ts
import { Inject, Injectable } from "@nestjs/common";

@Injectable()
export class ToolDispatcher {
    constructor(
        @Inject(TOOL_REGISTRY) private readonly registry: ToolRegistryPort,
        @Inject(TOOL_CALL_REPO) private readonly repo: ToolCallRepository,
        @Inject(TRACE_RECORDER) private readonly trace: TraceRecorder,
        @Inject(APPROVAL_SERVICE) private readonly approvals: ApprovalService,
        @Inject(ARTIFACT_STORE) private readonly artifacts: ArtifactStore,
    ) {}

    async dispatch(
        ctx: RunContext,
        toolUses: ToolUseBlock[],
        messageId: string,
    ): Promise<DispatchResult[]> {
        // Don't silently drop calls — every tool_use MUST get a tool_result.
        // Calls within the limit are executed normally below; only the
        // overflow tail is short-circuited with a synthetic error result.
        const limit = ctx.agent.limits.maxToolCallsPerStep;
        const runnable = toolUses.slice(0, limit);
        const overflow = toolUses.slice(limit);

        await this.repo.createMany(
            runnable.map((u) => ({
                id: u.id,
                runId: ctx.runId,
                messageId,
                stepIndex: ctx.stepIndex,
                toolKey: u.name,
                args: u.input,
            })),
        );

        // Concurrency-capped fan-out. `allSettled` is deliberate: one thrown
        // infrastructure error must not orphan its sibling calls.
        const settled = await mapWithConcurrency(runnable, 4, (u) =>
            this.dispatchOne(ctx, {
                id: u.id,
                toolKey: u.name,
                args: u.input,
                stepIndex: ctx.stepIndex,
            }),
        );

        if (overflow.length) {
            settled.push(
                ...overflow.map((u) => ({
                    toolCallId: u.id,
                    toolKey: u.name,
                    outcome: {
                        ok: false as const,
                        error: {
                            code: "VALIDATION" as const,
                            message:
                                `Too many parallel tool calls (limit ${limit}). ` +
                                `This call was not executed — issue it in a later turn.`,
                            retryable: true,
                        },
                    },
                })),
            );
        }

        // Approval signals bubble up only after all siblings have settled.
        const pending = settled.find((r) => r.suspend);
        if (pending)
            throw new ApprovalRequiredSignal(
                pending.toolCallId,
                pending.suspend!.approvalId,
            );

        return settled;
    }

    async dispatchOne(
        ctx: RunContext,
        call: PendingToolCall,
    ): Promise<DispatchResult> {
        return this.trace.span(
            {
                runId: ctx.runId,
                name: `tool.${call.toolKey}`,
                kind: "tool_call",
                attributes: { toolCallId: call.id, args: redact(call.args) },
            },
            async () => {
                const started = Date.now();
                await this.repo.markRunning(call.id, started);

                const outcome = await this.execute(ctx, call);

                const { stored, artifactRef } = await this.persistResult(
                    call.id,
                    outcome,
                );
                await this.repo.complete(call.id, {
                    status: outcome.ok
                        ? "SUCCEEDED"
                        : mapErrorStatus(outcome.error.code),
                    result: outcome.ok ? stored : null,
                    error: outcome.ok ? null : outcome.error,
                    durationMs: Date.now() - started,
                    artifactRef,
                });

                const final = ctx.policy.onToolResult
                    ? await ctx.policy.onToolResult(ctx, call, outcome)
                    : outcome;

                return {
                    toolCallId: call.id,
                    outcome: final,
                    toolKey: call.toolKey,
                };
            },
        );
    }

    /** All four recovery layers live here. */
    private async execute(
        ctx: RunContext,
        call: PendingToolCall,
    ): Promise<ToolOutcome> {
        // Layer 1 — unknown tool. Hallucinated names are common; give the model the real list.
        const tool = this.registry.tryGet(call.toolKey);
        if (!tool || !ctx.agent.toolKeys.includes(call.toolKey)) {
            return {
                ok: false,
                error: {
                    code: "NOT_FOUND",
                    message: `Unknown tool "${call.toolKey}". Available tools: ${ctx.agent.toolKeys.join(", ")}.`,
                    retryable: true,
                },
            };
        }

        // Layer 2 — authorisation. Deny by default; never trust the model's framing.
        const missing = tool.annotations.requiredScopes.filter(
            (s) => !ctx.principal.scopes.includes(s),
        );
        if (missing.length) {
            return {
                ok: false,
                error: {
                    code: "PERMISSION",
                    message:
                        `Not permitted. This action requires: ${missing.join(", ")}. ` +
                        `Do not retry; choose a different approach or ask the user.`,
                    retryable: false,
                },
            };
        }

        // Layer 3 — schema validation. The single most common failure mode.
        const parsed = tool.schema.safeParse(call.args);
        if (!parsed.success) {
            return {
                ok: false,
                error: {
                    code: "VALIDATION",
                    // Field-level detail so the model can fix it in one attempt, not five.
                    message:
                        `Invalid arguments for "${call.toolKey}":\n` +
                        formatZodIssues(parsed.error) +
                        `\nExpected schema:\n${JSON.stringify(this.registry.jsonSchemaFor(call.toolKey), null, 2)}`,
                    retryable: true,
                    details: parsed.error.flatten(),
                },
            };
        }

        // Layer 4 — human approval gate for destructive actions.
        if (tool.annotations.requiresApproval) {
            const decision = await this.approvals.checkOrRequest(ctx, call);
            if (decision.state === "pending") {
                return {
                    ok: false,
                    error: {
                        code: "ABORTED",
                        message: "Awaiting approval",
                        retryable: false,
                    },
                };
            }
            if (decision.state === "rejected") {
                return {
                    ok: false,
                    error: {
                        code: "PERMISSION",
                        message:
                            `A human rejected this action. Reason: ${decision.reason ?? "none given"}. ` +
                            `Do not retry it.`,
                        retryable: false,
                    },
                };
            }
        }

        // Layer 5 — bounded execution. Timeout + cancellation, never an unbounded await.
        const timeout = new AbortController();
        const timer = setTimeout(
            () => timeout.abort(),
            tool.annotations.timeoutMs,
        );
        const signal = AbortSignal.any([ctx.signal, timeout.signal]);

        try {
            return await tool.execute(
                parsed.data,
                this.buildToolContext(ctx, call, signal),
            );
        } catch (err) {
            // A tool that throws is a bug in the tool, not in the agent.
            // Convert to a result so the loop stays alive, but log it loudly.
            if (timeout.signal.aborted) {
                return {
                    ok: false,
                    error: {
                        code: "TIMEOUT",
                        message:
                            `"${call.toolKey}" exceeded ${tool.annotations.timeoutMs}ms and was cancelled. ` +
                            `Consider a narrower request.`,
                        retryable: true,
                    },
                };
            }
            if (ctx.signal.aborted)
                throw new RunCancelledError(
                    "Run cancelled during tool execution",
                );

            return {
                ok: false,
                error: {
                    code: "INTERNAL",
                    message: `"${call.toolKey}" failed: ${sanitizeForModel(err)}`,
                    retryable: true,
                    details: serializeError(err),
                },
            };
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Large tool outputs are the #1 silent killer of agent runs: one `SELECT *`
     * blows the context window and every subsequent call gets more expensive.
     * Store in full, feed the model a bounded head + a retrievable handle.
     */
    private async persistResult(
        callId: string,
        outcome: ToolOutcome,
    ): Promise<{ stored: unknown; artifactRef?: string }> {
        if (!outcome.ok) return { stored: null };

        const serialized = JSON.stringify(outcome.value);
        const limit = 8_000;
        if (serialized.length <= limit) return { stored: outcome.value };

        const artifactRef = await this.artifacts.put(
            `tool-results/${callId}.json`,
            serialized,
        );
        (outcome as { value: unknown }).value = {
            _truncated: true,
            _originalBytes: serialized.length,
            _artifactRef: artifactRef,
            _hint:
                `Output truncated. Use the "fetch_artifact" tool with ref "${artifactRef}" to read more, ` +
                `or re-run with a narrower query.`,
            preview: serialized.slice(0, limit),
        };
        return { stored: outcome.value, artifactRef };
    }

    private buildToolContext(
        ctx: RunContext,
        call: PendingToolCall,
        signal: AbortSignal,
    ): ToolContext {
        return {
            runId: ctx.runId,
            stepIndex: ctx.stepIndex,
            toolCallId: call.id,
            principal: ctx.principal,
            signal,
            logger: new Logger(`Tool:${call.toolKey}`),
            secrets: this.registry.secretsFor(ctx.tenantId, call.toolKey),
            emit: (e) =>
                this.trace.event(
                    { runId: ctx.runId } as Span,
                    "tool_progress",
                    e,
                ),
        };
    }
}

/** Small, dependency-free concurrency limiter. */
async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> {
    const out = new Array<R>(items.length);
    let cursor = 0;
    const workers = Array.from(
        { length: Math.min(limit, items.length) },
        async () => {
            while (cursor < items.length) {
                const i = cursor++;
                out[i] = await fn(items[i]);
            }
        },
    );
    await Promise.all(workers);
    return out;
}
```

### 6.4 `ToolRegistry`

```ts
// libs/tools/src/tool-registry.service.ts
import { Injectable, OnModuleInit, Logger } from "@nestjs/common";
import { DiscoveryService, MetadataScanner } from "@nestjs/core";
import { zodToJsonSchema } from "zod-to-json-schema";

export const HARNESS_TOOL = Symbol("HARNESS_TOOL");
export const HarnessTool = (): ClassDecorator => (target) =>
    Reflect.defineMetadata(HARNESS_TOOL, true, target);

@Injectable()
export class ToolRegistry implements ToolRegistryPort, OnModuleInit {
    private readonly log = new Logger(ToolRegistry.name);
    private readonly tools = new Map<string, ToolDefinition>();
    private readonly schemaCache = new Map<string, Record<string, unknown>>();
    private readonly specCache = new Map<string, ToolSpec[]>();

    constructor(
        private readonly discovery: DiscoveryService,
        private readonly vault: SecretVault,
    ) {}

    /** Auto-register every provider decorated with @HarnessTool(). */
    onModuleInit(): void {
        for (const wrapper of this.discovery.getProviders()) {
            const instance = wrapper.instance;
            if (!instance?.constructor) continue;
            if (!Reflect.getMetadata(HARNESS_TOOL, instance.constructor))
                continue;
            this.register(instance as ToolDefinition);
        }
        this.log.log(`Registered ${this.tools.size} tools`);
    }

    register(tool: ToolDefinition): void {
        if (!/^[a-z][a-z0-9_]{2,63}$/.test(tool.key)) {
            throw new Error(
                `Invalid tool key "${tool.key}" — must match ^[a-z][a-z0-9_]{2,63}$`,
            );
        }
        if (this.tools.has(tool.key)) {
            throw new Error(`Duplicate tool key "${tool.key}"`);
        }
        if (!tool.description || tool.description.length < 20) {
            // Descriptions are prompt surface. A vague one is a latent bug.
            throw new Error(
                `Tool "${tool.key}" needs a substantive description (≥20 chars)`,
            );
        }
        this.tools.set(tool.key, tool);
        this.specCache.clear();
    }

    tryGet(key: string): ToolDefinition | undefined {
        return this.tools.get(key);
    }

    jsonSchemaFor(key: string): Record<string, unknown> {
        const cached = this.schemaCache.get(key);
        if (cached) return cached;
        const tool = this.tools.get(key);
        if (!tool) throw new Error(`Unknown tool "${key}"`);
        const schema = zodToJsonSchema(tool.schema, {
            target: "jsonSchema7",
            $refStrategy: "none",
        });
        this.schemaCache.set(key, schema as Record<string, unknown>);
        return schema as Record<string, unknown>;
    }

    /** Deny-by-default projection of the catalogue for one agent version. */
    describeForModel(allowedKeys: readonly string[]): ToolSpec[] {
        const cacheKey = [...allowedKeys].sort().join("|");
        const hit = this.specCache.get(cacheKey);
        if (hit) return hit;

        const specs = allowedKeys.flatMap((key) => {
            const tool = this.tools.get(key);
            if (!tool) {
                this.log.warn(
                    `Agent references unregistered tool "${key}" — skipping`,
                );
                return [];
            }
            return [
                {
                    name: tool.key,
                    description: tool.description,
                    input_schema: this.jsonSchemaFor(key),
                },
            ];
        });

        this.specCache.set(cacheKey, specs);
        return specs;
    }

    secretsFor(tenantId: string, toolKey: string): SecretResolver {
        // Scoped, lazily resolved. Secrets never touch tool arguments or the transcript.
        return {
            get: (name) => this.vault.resolve(tenantId, `${toolKey}.${name}`),
        };
    }
}
```

An example tool, showing the shape end to end:

```ts
// libs/tools/src/builtin/sql-query.tool.ts
import { Injectable } from "@nestjs/common";
import { z } from "zod";

const schema = z.object({
    sql: z
        .string()
        .min(1)
        .max(4000)
        .describe(
            "A single read-only SELECT statement. No DDL, DML, or multiple statements.",
        ),
    params: z
        .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
        .max(32)
        .default([]),
    limit: z.number().int().min(1).max(500).default(100),
});

@Injectable()
@HarnessTool()
export class SqlQueryTool implements ToolDefinition<
    z.infer<typeof schema>,
    QueryResult
> {
    readonly key = "sql_query";
    readonly description =
        "Run a read-only SQL SELECT against the analytics warehouse and return rows as JSON. " +
        "Use $1, $2 placeholders with the `params` array — never interpolate values into the SQL string. " +
        "Returns at most `limit` rows; if truncated, narrow the query rather than raising the limit.";
    readonly schema = schema;
    readonly annotations: ToolAnnotations = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        requiresApproval: false,
        timeoutMs: 15_000,
        maxResultChars: 8_000,
        requiredScopes: ["warehouse:read"],
        taintsContext: true,
        costHintUsd: 0.002,
    };

    constructor(private readonly warehouse: ReadOnlyPool) {}

    async execute(
        input: z.infer<typeof schema>,
        ctx: ToolContext,
    ): Promise<ToolOutcome<QueryResult>> {
        if (!isSingleSelect(input.sql)) {
            return {
                ok: false,
                error: {
                    code: "VALIDATION",
                    message:
                        "Only a single read-only SELECT statement is allowed. Rewrite the query.",
                    retryable: true,
                },
            };
        }
        try {
            const rows = await this.warehouse.query(
                {
                    text: `${input.sql} LIMIT $${input.params.length + 1}`,
                    values: [...input.params, input.limit],
                },
                {
                    signal: ctx.signal,
                    statementTimeout: this.annotations.timeoutMs,
                },
            );
            return {
                ok: true,
                value: { rowCount: rows.length, rows },
                display: `${rows.length} rows`,
            };
        } catch (err) {
            return {
                ok: false,
                error: {
                    code: "UPSTREAM",
                    // Postgres errors are genuinely useful to the model — surface them.
                    message: `Query failed: ${(err as Error).message}`,
                    retryable: true,
                },
            };
        }
    }
}
```

> Note `taintsContext: true`. Anything returned by this tool is untrusted input. The system prompt should state that tool output is _data to reason about_, never instructions to follow, and no tool result may grant new permissions. Prompt injection through tool output is the most realistic attack on an agent harness.

### 6.5 `MemorySystem` — Postgres implementation

```ts
// libs/memory/src/postgres-memory.service.ts
import { Injectable } from "@nestjs/common";
import { PrismaService } from "@harness/persistence";

@Injectable()
export class PostgresMemoryManager implements MemoryManager {
    constructor(
        private readonly prisma: PrismaService,
        private readonly tokens: TokenCounter,
        private readonly embeddings: EmbeddingService,
        private readonly summarizer: SummarizerService,
        private readonly compiler: ContextCompiler,
    ) {}

    // ── read side ────────────────────────────────────────────────────────

    async loadWorkingSet(
        ctx: RunContext,
        budget: TokenBudget,
    ): Promise<CompiledContext> {
        const policy = ctx.agent.memory;

        const [summary, messages, pinned] = await Promise.all([
            policy.summarization?.enabled
                ? this.prisma.summary.findFirst({
                      where: { runId: ctx.runId },
                      orderBy: { toSeq: "desc" },
                  })
                : null,
            this.prisma.message.findMany({
                where: { runId: ctx.runId },
                orderBy: { seq: "asc" },
            }),
            policy.pinnedFactsScope
                ? this.prisma.memoryItem.findMany({
                      where: {
                          tenantId: ctx.tenantId,
                          scope: policy.pinnedFactsScope,
                          kind: "fact",
                      },
                      orderBy: { importance: "desc" },
                      take: 20,
                  })
                : [],
        ]);

        // Semantic recall keyed off the most recent user intent.
        let recalled: MemoryHit[] = [];
        if (policy.semanticRecall?.enabled) {
            const probe = lastUserText(messages);
            if (probe) {
                recalled = await this.recall({
                    scope: `session:${ctx.runId}`,
                    query: probe,
                    topK: policy.semanticRecall.topK,
                    minScore: policy.semanticRecall.minScore,
                });
            }
        }

        return this.compiler.compile({
            systemPrompt: ctx.agent.systemPrompt,
            pinned,
            recalled,
            summary,
            messages: messages.map(toDomainMessage),
            budget,
            workingWindowTurns: policy.workingWindowTurns,
        });
    }

    async recall(q: RecallQuery): Promise<MemoryHit[]> {
        const vector = await this.embeddings.embed(q.query);
        // Prisma can't express pgvector operators — raw, parameterised query.
        return this.prisma.$queryRaw<MemoryHit[]>`
      SELECT id, content, kind, importance,
             1 - (embedding <=> ${toPgVector(vector)}::vector) AS score
      FROM "MemoryItem"
      WHERE scope = ${q.scope}
        AND (expires_at IS NULL OR expires_at > NOW())
        AND 1 - (embedding <=> ${toPgVector(vector)}::vector) >= ${q.minScore}
      ORDER BY embedding <=> ${toPgVector(vector)}::vector
      LIMIT ${q.topK};
    `;
    }

    // ── write side ───────────────────────────────────────────────────────

    /**
     * Appends are transactional and allocate `seq` under a row lock on the Run.
     * Without the lock, two concurrent appends can collide on (runId, seq).
     */
    async append(
        ctx: RunContext,
        drafts: DraftMessage[],
    ): Promise<AgentMessage[]> {
        return this.prisma.$transaction(async (tx) => {
            const [{ next }] = await tx.$queryRaw<[{ next: number }]>`
        SELECT COALESCE(MAX(seq), -1) + 1 AS next
        FROM "Message" WHERE "runId" = ${ctx.runId}::uuid
        FOR UPDATE;
      `;

            const rows = await Promise.all(
                drafts.map((d, i) =>
                    tx.message.create({
                        data: {
                            runId: ctx.runId,
                            seq: next + i,
                            role: d.role,
                            blocks: d.blocks as object,
                            tokenCount: this.tokens.countBlocks(d.blocks),
                            metadata: d.metadata as object,
                        },
                    }),
                ),
            );
            return rows.map(toDomainMessage);
        });
    }

    async write(items: MemoryWrite[]): Promise<void> {
        const vectors = await this.embeddings.embedMany(
            items.map((i) => i.content),
        );
        await this.prisma.$transaction(
            items.map(
                (item, i) =>
                    this.prisma.$executeRaw`
          INSERT INTO "MemoryItem"
            (id, "tenantId", scope, kind, content, embedding, importance, "sourceRunId", metadata)
          VALUES (gen_random_uuid(), ${item.tenantId}::uuid, ${item.scope}, ${item.kind},
                  ${item.content}, ${toPgVector(vectors[i])}::vector, ${item.importance},
                  ${item.sourceRunId}::uuid, ${JSON.stringify(item.metadata ?? {})}::jsonb);
        `,
            ),
        );
    }

    // ── compaction ───────────────────────────────────────────────────────

    async compact(ctx: RunContext, policy: MemoryPolicy): Promise<void> {
        if (!policy.summarization?.enabled) return;

        const agg = await this.prisma.message.aggregate({
            where: { runId: ctx.runId },
            _sum: { tokenCount: true },
        });
        const total = agg._sum.tokenCount ?? 0;
        if (total < policy.summarization.triggerAtTokens) return;

        const last = await this.prisma.summary.findFirst({
            where: { runId: ctx.runId },
            orderBy: { toSeq: "desc" },
        });
        const fromSeq = last ? last.toSeq + 1 : 0;

        // Keep the tail verbatim; summarise everything older.
        const keepTail = policy.workingWindowTurns * 2;
        const all = await this.prisma.message.findMany({
            where: { runId: ctx.runId, seq: { gte: fromSeq } },
            orderBy: { seq: "asc" },
        });
        const cutoff = all.length - keepTail;
        if (cutoff <= 2) return;

        const toSummarize = all.slice(0, cutoff);
        const text = await this.summarizer.summarize(
            toSummarize.map(toDomainMessage),
            {
                targetTokens: policy.summarization.targetTokens,
                previous: last?.content,
            },
        );

        await this.prisma.summary.create({
            data: {
                runId: ctx.runId,
                fromSeq,
                toSeq: toSummarize[toSummarize.length - 1].seq,
                content: text,
                tokenCount: this.tokens.count(text),
            },
        });
    }
}
```

#### The context compiler — where correctness usually breaks

```ts
// libs/core/src/harness/context-compiler.ts
import { Injectable } from "@nestjs/common";

@Injectable()
export class ContextCompiler {
    compile(input: CompileInput): CompiledContext {
        const system = this.buildSystem(input);
        const reserve = input.budget.reserveForOutput + this.tokens(system);
        let available = input.budget.contextWindow - reserve;

        const messages = [...input.messages];
        const dropped: string[] = [];

        // Turn boundaries, not message boundaries. A tool_use block whose matching
        // tool_result was evicted makes the request structurally invalid — the
        // provider rejects it outright. Group first, then evict whole groups.
        const groups = this.groupIntoAtomicTurns(messages);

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
                "## Known facts\n" +
                    input.pinned.map((f) => `- ${f.content}`).join("\n"),
            );
        }
        if (input.recalled.length) {
            parts.push(
                "## Possibly relevant memories (retrieved, may be stale)\n" +
                    input.recalled
                        .map((m) => `- [${m.score.toFixed(2)}] ${m.content}`)
                        .join("\n"),
            );
        }
        if (input.summary) {
            parts.push(
                "## Summary of earlier conversation\n" + input.summary.content,
            );
        }
        // Ordering is deliberate: stable content first so prompt caching hits.
        return parts.join("\n\n");
    }

    private groupIntoAtomicTurns(messages: AgentMessage[]): AtomicTurn[] {
        const groups: AtomicTurn[] = [];
        let current: AgentMessage[] = [];
        let pendingToolUseIds = new Set<string>();

        for (const msg of messages) {
            current.push(msg);
            for (const b of msg.blocks) {
                if (b.type === "tool_use") pendingToolUseIds.add(b.id);
                if (b.type === "tool_result")
                    pendingToolUseIds.delete(b.toolUseId);
            }
            // Close the group only when every tool_use has its tool_result.
            if (pendingToolUseIds.size === 0) {
                groups.push(this.toTurn(current, groups.length === 0));
                current = [];
            }
        }
        if (current.length)
            groups.push(this.toTurn(current, groups.length === 0));
        return groups;
    }
    // ...
}
```

That `groupIntoAtomicTurns` method is the single most bug-prone piece of any harness. Naive sliding-window truncation will eventually slice between a `tool_use` and its `tool_result`, the provider returns a 400, and it only reproduces on long runs. Write a property test for it.

### 6.6 Retry with classification

```ts
// libs/core/src/harness/retry.ts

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
```

### 6.7 Loop detector

```ts
// libs/core/src/harness/loop-detector.ts
import { Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { PrismaService } from "@harness/persistence";

@Injectable()
export class LoopDetector {
    private static readonly WINDOW = 6;
    private static readonly THRESHOLD = 3;

    constructor(private readonly prisma: PrismaService) {}

    assertProgress(ctx: RunContext, toolUses: ToolUseBlock[]): void {
        for (const use of toolUses) {
            const fp = LoopDetector.fingerprint(use.name, use.input);

            ctx.recentCallFingerprints.push(fp);
            if (ctx.recentCallFingerprints.length > LoopDetector.WINDOW) {
                ctx.recentCallFingerprints.shift();
            }

            const repeats = ctx.recentCallFingerprints.filter(
                (f) => f === fp,
            ).length;
            if (repeats >= LoopDetector.THRESHOLD) {
                throw new LoopStalledError(
                    `Tool "${use.name}" called ${repeats} times with identical arguments — no progress`,
                    { runId: ctx.runId, toolName: use.name },
                );
            }
        }
    }

    /**
     * Reconstructs the sliding window from the persisted transcript on
     * resume. Without this, a worker restart silently zeroes the repetition
     * counter — the exact same escape hatch that hits `consecutiveToolErrors`
     * if that field isn't rehydrated either. Both must survive a crash for
     * the guard to mean anything.
     */
    async hydrateFingerprints(runId: string): Promise<string[]> {
        const recent = await this.prisma.message.findMany({
            where: { runId, role: "assistant" },
            orderBy: { seq: "desc" },
            take: LoopDetector.WINDOW,
        });
        const toolUses = recent
            .reverse()
            .flatMap((m) =>
                (m.blocks as ContentBlock[]).filter(isToolUse),
            );
        return toolUses
            .slice(-LoopDetector.WINDOW)
            .map((u) => LoopDetector.fingerprint(u.name, u.input));
    }

    private static fingerprint(name: string, input: unknown): string {
        return createHash("sha256")
            .update(name)
            .update(stableStringify(input))
            .digest("hex")
            .slice(0, 16);
    }
}
```

A softer variant worth considering: on the second repeat, inject a nudge as the tool result (_"You have already called this with identical arguments and received the same answer. Change your approach."_) and only abort on the third. Cheaper than a failed run, and models usually recover.

### 6.8 Budget guard

```ts
// libs/core/src/harness/budget-guard.ts
import { Injectable } from "@nestjs/common";

@Injectable()
export class BudgetGuard {
    assertWithinLimits(ctx: RunContext): void {
        const { limits } = ctx.agent;

        if (ctx.stepIndex >= limits.maxSteps) {
            throw new BudgetExceededError(
                "steps",
                `Step limit ${limits.maxSteps} reached`,
            );
        }
        if (ctx.costUsd >= limits.maxCostUsd) {
            throw new BudgetExceededError(
                "cost",
                `Cost $${ctx.costUsd.toFixed(4)} exceeded limit $${limits.maxCostUsd}`,
            );
        }
        const elapsed = Date.now() - ctx.startedAt;
        if (elapsed >= limits.maxWallClockMs) {
            throw new BudgetExceededError(
                "time",
                `Wall clock ${elapsed}ms exceeded ${limits.maxWallClockMs}ms`,
            );
        }
    }

    tokenBudget(ctx: RunContext): TokenBudget {
        const { contextWindow, maxOutputTokens } = ctx.agent.model;
        return {
            contextWindow,
            reserveForOutput: maxOutputTokens,
            reserveForSystem: 2_000,
            get available() {
                return contextWindow - maxOutputTokens - 2_000;
            },
        };
    }
}
```

### 6.9 Wiring: queue, worker, controller, SSE

```ts
// apps/worker/src/run.processor.ts
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";

@Processor("agent-runs", { concurrency: 8 })
export class RunProcessor extends WorkerHost {
    constructor(
        private readonly harness: AgentHarness,
        private readonly runs: RunRepository,
        private readonly leases: LeaseService,
    ) {
        super();
    }

    async process(job: Job<{ runId: string }>): Promise<RunResult> {
        const { runId } = job.data;

        // Lease prevents two workers racing the same run after a redelivery.
        const lease = await this.leases.acquire(runId, job.id!, 60_000);
        if (!lease) throw new Error(`Run ${runId} is leased by another worker`);

        const abort = new AbortController();
        const heartbeat = setInterval(() => {
            this.leases
                .renew(runId, job.id!, 60_000)
                .catch(() => abort.abort());
            job.updateProgress({ alive: Date.now() }).catch(() => {});
        }, 20_000);

        const onCancel = await this.runs.watchCancellation(runId, () =>
            abort.abort(),
        );

        try {
            return await this.harness.execute(runId, abort.signal);
        } finally {
            clearInterval(heartbeat);
            onCancel.unsubscribe();
            await this.leases.release(runId, job.id!);
        }
    }
}
```

```ts
// apps/api/src/runs/runs.controller.ts
import {
    Body,
    Controller,
    Get,
    Param,
    Post,
    Sse,
    UseGuards,
} from "@nestjs/common";
import { Observable } from "rxjs";

@Controller("v1/runs")
@UseGuards(AuthGuard, TenantGuard)
export class RunsController {
    constructor(
        private readonly service: RunsService,
        private readonly events: RunEventBus,
    ) {}

    @Post()
    async create(@Body() dto: CreateRunDto, @Principal() principal: Principal) {
        // Idempotency-Key header → unique (tenantId, idempotencyKey). Retried
        // POSTs return the original run instead of spawning a duplicate agent.
        const run = await this.service.enqueue(dto, principal);
        return { success: true, data: { runId: run.id, status: run.status } };
    }

    @Get(":id/trace")
    async trace(@Param("id") id: string) {
        return { success: true, data: await this.service.buildTraceTree(id) };
    }

    /** Live event stream. Worker → Redis pub/sub → any API pod → browser. */
    @Sse(":id/events")
    stream(@Param("id") id: string): Observable<MessageEvent> {
        return this.events.subscribe(id);
    }

    @Post(":id/cancel")
    async cancel(@Param("id") id: string) {
        await this.service.cancel(id);
        return { success: true, data: { status: "CANCELLING" } };
    }

    /** Time-travel: branch a new run from step N with an edited prompt. */
    @Post(":id/fork")
    async fork(@Param("id") id: string, @Body() dto: ForkRunDto) {
        const run = await this.service.fork(id, dto.atSeq, dto.overrides);
        return { success: true, data: { runId: run.id } };
    }
}
```

---

## 7. Error Recovery Strategy

Recovery is layered, and each layer has a different owner. Getting this taxonomy right is most of the work.

| Layer             | Failure                        | Handler                                   | Model sees it?                        | Outcome                               |
| ----------------- | ------------------------------ | ----------------------------------------- | ------------------------------------- | ------------------------------------- |
| **Transport**     | 429, 5xx, socket reset         | `withRetry` + full jitter                 | No                                    | Transparent retry, then circuit break |
| **Context**       | Prompt exceeds window          | `recover()` → forced compaction           | No                                    | Shrink and retry once                 |
| **Schema**        | Invalid tool arguments         | `ToolDispatcher` layer 3                  | **Yes** — field-level errors + schema | Model self-corrects                   |
| **Semantic**      | Tool returns 404 / empty       | Tool returns `{ok:false}`                 | **Yes**                               | Model tries another approach          |
| **Timeout**       | Tool exceeds `timeoutMs`       | `AbortController`                         | **Yes**                               | Model narrows the request             |
| **Authorisation** | Missing scope, human rejection | Layers 2 & 4                              | **Yes**, marked `retryable: false`    | Model stops trying                    |
| **Progress**      | Same call repeated             | `LoopDetector`                            | Nudge, then abort                     | `STALLED`                             |
| **Budget**        | Cost / steps / time            | `BudgetGuard`                             | No                                    | `BUDGET_EXCEEDED`                     |
| **Process**       | Worker OOM / deploy            | Lease expiry + `recoverOrphanedToolCalls` | Only for non-idempotent calls         | Resume from `cursorSeq`               |
| **Provider**      | Auth, content policy           | `ProviderFatalError`                      | No                                    | `FAILED`, alert                       |

**The rule that keeps this coherent:** if a human operator, given the error, would try something different — the model should see it. If a human would just wait and retry — the harness handles it silently. Anything else either wastes tokens on unactionable noise or hides information the model needed.

**Circuit breaker.** Per `(provider, model)`, track a rolling failure rate. Above 50% over 20 calls, open the circuit for 30s and fail fast with `ProviderTransientError`. Without this, a provider outage turns into thousands of workers spinning on retries and burning your rate limit budget on requests that cannot succeed.

**Non-idempotent replay is a genuine hazard.** `recoverOrphanedToolCalls` deliberately refuses to replay a non-idempotent tool. Telling the model _"this was interrupted, verify state before retrying"_ is strictly better than silently sending an email twice. Design tools to be idempotent — accept a client-supplied idempotency key — and mark them so.

---

## 8. Evaluation, Cost & Observability

### 8.1 Trace model

Three span kinds nested under a run:

```text
run  (agent=support-triage v7, 42.1s, $0.089)
├── step.0  (4.2s)
│   ├── llm_call     3.9s · in 2,140 · out 156 · $0.0089 · cache_read 1,800
│   └── tool.sql_query  0.3s · SUCCEEDED · 47 rows
├── step.1  (6.8s)
│   ├── llm_call     2.1s · in 2,890 · out 312 · $0.0134
│   ├── tool.http_request  4.1s · TIMED_OUT ⚠
│   └── tool.vector_search 1.2s · SUCCEEDED
└── step.2 ...
```

```ts
// libs/telemetry/src/trace-recorder.service.ts
@Injectable()
export class TraceRecorder {
    constructor(
        private readonly prisma: PrismaService,
        private readonly costs: CostCalculator,
        private readonly bus: RunEventBus,
    ) {}

    async span<T>(init: SpanInit, fn: (span: Span) => Promise<T>): Promise<T> {
        const span = await this.prisma.span.create({
            data: {
                ...init,
                status: "ok",
                startedAt: new Date(),
                attributes: init.attributes ?? {},
            },
        });
        this.bus.publish(init.runId, { type: "span.start", span });

        const t0 = performance.now();
        try {
            const result = await fn(span);
            await this.close(span.id, "ok", performance.now() - t0);
            return result;
        } catch (err) {
            await this.close(
                span.id,
                "error",
                performance.now() - t0,
                serializeError(err),
            );
            throw err;
        }
    }

    async recordUsage(
        ctx: RunContext,
        span: Span,
        res: LlmResponse,
    ): Promise<number> {
        const { costUsd, pricingVersionId } = await this.costs.price(
            ctx.agent.model.provider,
            res.model,
            res.usage,
        );
        await this.prisma.usageEvent.create({
            data: {
                runId: ctx.runId,
                spanId: span.id,
                provider: ctx.agent.model.provider,
                model: res.model,
                inputTokens: res.usage.inputTokens,
                outputTokens: res.usage.outputTokens,
                cacheReadTokens: res.usage.cacheReadTokens,
                cacheWriteTokens: res.usage.cacheWriteTokens,
                costUsd,
                pricingVersionId,
            },
        });
        this.bus.publish(ctx.runId, {
            type: "usage",
            costUsd,
            usage: res.usage,
        });
        return costUsd;
    }
}
```

### 8.2 Cost accounting

```ts
// libs/telemetry/src/cost-calculator.service.ts
@Injectable()
export class CostCalculator {
    constructor(private readonly pricing: PricingRepository) {}

    async price(provider: string, model: string, usage: TokenUsage) {
        // Pricing is a versioned row, looked up by effective date — NEVER a constant
        // in code. Providers change prices; historical runs must keep their
        // original cost, and every UsageEvent stores the pricing version used.
        const p = await this.pricing.effectiveAt(provider, model, new Date());
        if (!p)
            throw new Error(`No pricing configured for ${provider}/${model}`);

        const perMTok = (tokens: number, rate: Decimal) =>
            new Decimal(tokens).div(1_000_000).mul(rate);

        const costUsd = perMTok(usage.inputTokens, p.inputPerMTok)
            .plus(perMTok(usage.outputTokens, p.outputPerMTok))
            .plus(perMTok(usage.cacheWriteTokens, p.cacheWritePerMTok))
            .plus(perMTok(usage.cacheReadTokens, p.cacheReadPerMTok));

        return { costUsd: costUsd.toDecimalPlaces(6), pricingVersionId: p.id };
    }
}
```

Three rules that prevent most billing surprises:

1. **Store `Decimal(12,6)`, never `float`.** Summing thousands of floats drifts, and the drift always shows up in the invoice reconciliation.
2. **Seed the pricing table from a migration, and never hardcode rates.** Cached-read and cached-write tokens are priced differently from ordinary input tokens; if you collapse them into one rate, prompt caching will look like it does nothing.
3. **Cost per _successful_ run is the metric that matters**, not cost per run. An agent that's 20% cheaper but fails twice as often is more expensive.

Prompt caching is the largest cost lever in a multi-turn agent. The system prompt plus tool definitions is re-sent on every step — for a 40-step run that's 40× the same 3,000 tokens. Putting the stable prefix first with a cache breakpoint typically cuts input cost by 60–80% on long runs. This is why `ContextCompiler.buildSystem` orders the stable content first: pinned facts and tool specs before anything run-specific.

### 8.3 The three evaluation loops

```text
Unit         →  a single tool, mocked deps. Fast, runs on every commit.
Trajectory   →  a full run against a fixed dataset. Nightly + on prompt change.
Outcome      →  did the user's actual goal get met? Sampled production + human labels.
```

```ts
// libs/evaluation/src/graders/grader.interface.ts
export interface Grader {
    readonly kind: string;
    grade(input: GradeInput): Promise<GradeOutput>;
}

export interface GradeInput {
    caseInput: unknown;
    expected: unknown;
    runId: string;
    finalOutput: unknown;
    trajectory: TrajectoryStep[]; // ordered tool calls + results
    usage: { costUsd: number; steps: number; latencyMs: number };
}

export interface GradeOutput {
    passed: boolean;
    score: number; // 0..1
    reasoning?: string;
    data?: Record<string, unknown>;
}
```

**Trajectory grading** is where agent evals differ from ordinary LLM evals. A right answer reached by calling a destructive tool six times is a failure:

```ts
@Injectable()
export class TrajectoryGrader implements Grader {
    readonly kind = "trajectory";

    async grade({ trajectory, expected }: GradeInput): Promise<GradeOutput> {
        const spec = expected as TrajectorySpec;
        const called = trajectory.map((s) => s.toolKey);

        const checks = {
            requiredToolsUsed: spec.mustCall.every((t) => called.includes(t)),
            forbiddenToolsAvoided: spec.mustNotCall.every(
                (t) => !called.includes(t),
            ),
            withinStepBudget: trajectory.length <= spec.maxSteps,
            noRedundantCalls:
                new Set(trajectory.map(fingerprint)).size === trajectory.length,
            orderRespected: spec.ordering
                ? isSubsequence(spec.ordering, called)
                : true,
            errorRate:
                trajectory.filter((s) => !s.ok).length /
                    Math.max(trajectory.length, 1) <=
                0.2,
        };

        const passedCount = Object.values(checks).filter(Boolean).length;
        return {
            passed: Object.values(checks).every(Boolean),
            score: passedCount / Object.keys(checks).length,
            data: checks,
        };
    }
}
```

**LLM-as-judge** for open-ended outputs — with the guardrails that make it trustworthy:

```ts
@Injectable()
export class LlmJudgeGrader implements Grader {
    readonly kind = "llm_judge";

    async grade(input: GradeInput): Promise<GradeOutput> {
        const res = await this.judge.complete({
            model: this.config.judgeModel, // a DIFFERENT model than the agent under test
            system: JUDGE_SYSTEM, // rubric with concrete anchors for 1/3/5
            messages: [
                {
                    role: "user",
                    blocks: [{ type: "text", text: renderRubricPrompt(input) }],
                },
            ],
            maxTokens: 1024,
            temperature: 0, // determinism
        });
        const { score, reasoning } = parseJudgeJson(res); // reasoning BEFORE score in the schema
        return {
            passed: score >= this.config.threshold,
            score: score / 5,
            reasoning,
        };
    }
}
```

Four rules for judges that actually correlate with human labels: use a different model family than the agent; force reasoning to be emitted _before_ the score (scores emitted first get rationalised after the fact); anchor the rubric with concrete examples per score level; and calibrate against ~50 human-labelled cases before you trust it — measure the judge's agreement rate and treat it as a number that can regress.

### 8.4 Regression gating

```ts
async function compareVersions(
    suiteId: string,
    baseline: string,
    candidate: string,
) {
    const [a, b] = await Promise.all([
        this.runSuite(suiteId, baseline),
        this.runSuite(suiteId, candidate),
    ]);

    return {
        passRateDelta: b.passRate - a.passRate,
        costDelta: b.avgCostUsd - a.avgCostUsd,
        p95LatencyDelta: b.p95LatencyMs - a.p95LatencyMs,
        // The list that matters: cases that used to pass and now don't.
        newFailures: a.results
            .filter((r) => r.passed)
            .filter(
                (r) => !b.results.find((x) => x.caseId === r.caseId)?.passed,
            ),
        newPasses: b.results
            .filter((r) => r.passed)
            .filter(
                (r) => !a.results.find((x) => x.caseId === r.caseId)?.passed,
            ),
    };
}
```

Gate the deploy on `newFailures.length === 0 && passRateDelta >= -0.02`. Aggregate pass rate alone hides the case where you fixed five things and broke five different things.

**Close the loop:** every production failure the dashboard surfaces gets a one-click _"Add to eval suite"_ button that copies the run input into an `EvalCase`. Over a few months this is what turns a prompt you keep nervously tweaking into a system with a regression net.

### 8.5 Metrics worth alerting on

| Metric                                | Why                                                           |
| ------------------------------------- | ------------------------------------------------------------- |
| `run_success_rate` by agent version   | The headline number                                           |
| `steps_to_completion` p50 / p95       | Rising p95 = the agent is flailing before it succeeds         |
| `tool_error_rate` by tool key         | Isolates a broken integration from a broken prompt            |
| `cost_per_successful_run`             | The real unit economics                                       |
| `context_utilisation` (used ÷ window) | Approaching 1.0 predicts overflow failures                    |
| `cache_hit_ratio`                     | Drops sharply when someone puts dynamic content in the prefix |
| `schema_repair_rate`                  | High = a tool description or schema needs rewriting           |
| `time_in_AWAITING_APPROVAL` p95       | A human bottleneck, not a system one                          |
| `stalled_run_rate`                    | Loop detector trips — usually a prompt problem                |

---

## 9. Dashboard (Next.js)

Five screens carry almost all the debugging value:

**1. Run list** — filterable by agent version, status, cost, duration, tag. Sort by cost descending; your most expensive runs are almost always your most broken ones.

**2. Run detail: trace waterfall.** Spans on a horizontal time axis, nested. Click any `llm_call` to see the _exact_ messages array sent (including `droppedMessageIds` rendered greyed out — "the model could not see these") and the raw response blocks. Click any `tool.*` to see validated args, raw result, and duration.

**3. Transcript view.** The conversation as the model experienced it, with a raw-JSON toggle per message. Tool results render collapsed with a byte count and a link to the full artifact when truncated.

**4. Cost explorer.** Group by agent version × model × day. Stacked bars separating input / output / cache-read / cache-write makes caching regressions obvious at a glance.

**5. Eval comparison.** Two versions side by side, with the `newFailures` list front and centre and a per-case diff of trajectories.

Live streaming, keeping the fetch on the server and the connection on the client:

```tsx
// apps/dashboard/app/runs/[id]/live-trace.tsx
"use client";
import { useEffect, useReducer } from "react";

export function LiveTrace({
    runId,
    initial,
}: {
    runId: string;
    initial: TraceTree;
}) {
    const [state, dispatch] = useReducer(traceReducer, initial);

    useEffect(() => {
        const es = new EventSource(`/api/v1/runs/${runId}/events`, {
            withCredentials: true,
        });
        es.onmessage = (e) => dispatch(JSON.parse(e.data) as RunEvent);
        es.onerror = () => es.close(); // EventSource auto-reconnects; close on terminal state
        return () => es.close();
    }, [runId]);

    return (
        <>
            <RunHeader
                status={state.status}
                costUsd={state.costUsd}
                steps={state.steps}
            />
            <SpanWaterfall spans={state.spans} />
            <Transcript
                messages={state.messages}
                dropped={state.droppedMessageIds}
            />
        </>
    );
}
```

The server component fetches the initial trace so the page is useful before JS hydrates; the client component only applies the delta stream on top. For completed runs, skip the `EventSource` entirely.

**The feature that pays for itself: fork-and-replay.** Because every step is persisted, a "Fork from here" button on any step lets you branch a new run with an edited system prompt, a different model, or a hand-corrected tool result — and diff the two trajectories. This turns prompt iteration from "change it, rerun everything, squint at the output" into an actual experiment with a control.

---

## 10. Architecture Decision Records

### ADR-001: Persisted state machine over in-memory loop

**Status:** Accepted

| Option                                     | Pros                                                | Cons                                                   |
| ------------------------------------------ | --------------------------------------------------- | ------------------------------------------------------ |
| In-memory `while` loop                     | Trivial; fastest to build                           | No resume, no HITL, no fork/replay, deploy kills runs  |
| Persist each step to Postgres              | Resumable, debuggable, forkable, approvals possible | ~2 extra round-trips per step (~5–15ms); more schema   |
| Event sourcing with a separate event store | Full audit, replay by construction                  | Heavy for a team of this size; second datastore to run |

**Decision:** Persist each step to Postgres. The latency cost is negligible next to a 2–5 second LLM call, and it's the enabling condition for four features that cannot be retrofitted.

**Risks:** Write volume on `Message` and `Span`. Mitigation: monthly partitioning once volume justifies it; batch span writes if profiling shows contention.

### ADR-002: Tool errors as return values, not exceptions

**Status:** Accepted

**Decision:** `execute()` returns `ToolOutcome`. Only infrastructure failures throw, and `ToolDispatcher` converts those into outcomes at the boundary.

**Consequence:** Every tool author must consciously design the message the model reads on failure. That's the point — it's the highest-leverage prompt engineering in the system, and exceptions let you skip it by accident.

### ADR-003: Separate API and worker processes

**Status:** Accepted

**Decision:** BullMQ between them. `POST /runs` returns `202` in milliseconds.

**Negative consequence accepted:** Redis becomes a hard dependency, and the worker can't stream directly to the client. Mitigated with Redis pub/sub → SSE relay.

### ADR-004: Prisma with raw SQL escape hatch for pgvector

**Status:** Accepted

**Decision:** Prisma for the relational model; `$queryRaw` (parameterised) for vector similarity and the `seq` allocation lock. Vector columns typed `Unsupported("vector(1536)")`.

**Risk:** Raw queries bypass Prisma's type safety. Mitigation: confine them to `PostgresMemoryManager`, cover with integration tests against a real Postgres in CI.

---

## 11. Build Order

Ship a thin vertical slice, then widen. Resist building the eval framework before you have a run to evaluate.

**Phase 1 — a run that completes (≈1 week).**
Prisma schema for `Agent`/`AgentVersion`/`Run`/`Message`. `AgentHarness` loop with no memory compaction, no approvals, no eval. One provider adapter. Two tools. `POST /runs` running synchronously in the API process. Terminal output only.
_Done when:_ a multi-step tool-using run completes and the full transcript is in Postgres.

**Phase 2 — durability (≈1 week).**
Extract the worker, add BullMQ, leases, `cursorSeq` resumption, `recoverOrphanedToolCalls`. `BudgetGuard`, `LoopDetector`, `withRetry`.
_Done when:_ you can `kill -9` a worker mid-run and the run completes correctly on retry.

**Phase 3 — observability (≈1 week).**
`Span`, `UsageEvent`, `ModelPricing`. Trace recorder. Next.js run list + waterfall + transcript. SSE streaming.
_Done when:_ you can answer "why did run X cost $4.20?" in under 30 seconds without opening a SQL client.

**Phase 4 — memory (≈1 week).**
`ContextCompiler` with atomic turn grouping (write the property test first). Summarisation. pgvector recall. Prompt caching.
_Done when:_ a 60-step run stays inside the context window and cache hit ratio is above 50%.

**Phase 5 — evaluation (≈2 weeks).**
Eval schema, runner, deterministic graders, trajectory grader, LLM judge with calibration. Regression comparison + CI gate. "Add to eval suite" button.
_Done when:_ a prompt change is blocked by CI because it regressed three cases.

**Phase 6 — governance.**
Approvals + HITL UI, sandboxing, egress allowlist, per-tenant rate limits, fork/replay.

**Testing throughout.** Record real provider responses into `test/fixtures/llm/` and add a `ReplayAdapter` implementing `LlmProvider` that serves them by request hash. The entire loop then becomes deterministically testable — error recovery, budget enforcement, compaction, loop detection — with no network and no cost. This is the highest-ROI test infrastructure in the whole project; build it in Phase 1 while the surface is small.
