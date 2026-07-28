// Shared formatting helpers for run status/cost/time display across the
// runs list and run detail pages, so the two stay visually consistent.

export const STATUS_LABEL: Record<string, string> = {
    PENDING: "Chờ xử lý",
    RUNNING: "Đang chạy",
    AWAITING_APPROVAL: "Chờ duyệt",
    AWAITING_INPUT: "Chờ trả lời",
    COMPLETED: "Hoàn tất",
    FAILED: "Thất bại",
    CANCELLED: "Đã huỷ",
    BUDGET_EXCEEDED: "Vượt ngân sách",
    STALLED: "Bị treo",
};

export function statusLabel(status: string): string {
    return STATUS_LABEL[status] ?? status;
}

export function formatCost(costUsd: string | number): string {
    const n = Number(costUsd);
    if (!Number.isFinite(n) || n === 0) return "$0";
    if (n < 0.0001) return "< $0.0001";
    return `$${n.toFixed(4)}`;
}

export function formatRelativeTime(iso: string): string {
    const date = new Date(iso);
    const diffMs = Date.now() - date.getTime();
    const diffSec = Math.round(diffMs / 1000);

    if (diffSec < 10) return "vừa xong";
    if (diffSec < 60) return `${diffSec} giây trước`;
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return `${diffMin} phút trước`;
    const diffHour = Math.round(diffMin / 60);
    if (diffHour < 24) return `${diffHour} giờ trước`;
    const diffDay = Math.round(diffHour / 24);
    if (diffDay < 7) return `${diffDay} ngày trước`;
    return date.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
}
