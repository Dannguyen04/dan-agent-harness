// Shared job payload shape between the producer (PrismaRunLauncher, which
// enqueues instead of calling AgentHarness directly for the two
// fire-and-forget entry points — see run-launcher.service.ts) and the
// consumer (apps/worker's RunConsumer, which is the only thing that still
// calls AgentHarness.execute/resume). delegate_to_agent's synchronous child
// run deliberately does NOT go through this queue — see its own comment.

export const RUN_QUEUE_NAME = "runs";

export type RunJobData =
    | { kind: "execute"; runId: string }
    | { kind: "resume"; runId: string; toolCallId: string; answer: string };
