import { Injectable } from "@nestjs/common";
import type { ApprovalDecision, ApprovalService, PendingToolCall, RunContext } from "@harness/core";

/**
 * Human-in-the-loop approvals are Phase 6 (governance). No Phase 1 builtin
 * tool sets `requiresApproval: true`, so ToolDispatcher never calls this —
 * it exists only so the port is fully wired and a future tool can opt in
 * without a DI change.
 */
@Injectable()
export class UnimplementedApprovalService implements ApprovalService {
    async checkOrRequest(_ctx: RunContext, call: PendingToolCall): Promise<ApprovalDecision> {
        throw new Error(
            `Tool "${call.toolKey}" requires approval, but the approval workflow isn't implemented until Phase 6.`,
        );
    }
}
