import { statusLabel } from "@/lib/format";

const COLORS: Record<string, string> = {
    PENDING: "bg-neutral-700 text-neutral-200",
    RUNNING: "bg-blue-900 text-blue-200",
    AWAITING_APPROVAL: "bg-amber-900 text-amber-200",
    AWAITING_INPUT: "bg-amber-900 text-amber-200",
    COMPLETED: "bg-emerald-900 text-emerald-200",
    FAILED: "bg-red-900 text-red-200",
    CANCELLED: "bg-neutral-700 text-neutral-300",
    BUDGET_EXCEEDED: "bg-orange-900 text-orange-200",
    STALLED: "bg-purple-900 text-purple-200",
};

// PENDING/RUNNING/AWAITING_* pulse gently so in-flight state reads at a
// glance without having to parse the label text.
const LIVE_STATUSES = new Set(["PENDING", "RUNNING", "AWAITING_APPROVAL", "AWAITING_INPUT"]);

export function StatusBadge({ status }: { status: string }) {
    return (
        <span
            title={status}
            className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium ${COLORS[status] ?? "bg-neutral-700 text-neutral-200"}`}
        >
            {LIVE_STATUSES.has(status) && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
            {statusLabel(status)}
        </span>
    );
}
