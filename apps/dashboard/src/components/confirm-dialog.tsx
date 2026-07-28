"use client";

export function ConfirmDialog({
    open,
    title,
    message,
    confirmLabel = "Confirm",
    danger,
    onConfirm,
    onCancel,
}: {
    open: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    if (!open) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
            <div className="w-full max-w-sm rounded border border-neutral-800 bg-neutral-900 p-5 shadow-xl">
                <h2 className="mb-2 text-sm font-semibold text-neutral-100">{title}</h2>
                <p className="mb-4 text-sm text-neutral-400">{message}</p>
                <div className="flex justify-end gap-2">
                    <button
                        onClick={onCancel}
                        className="rounded border border-neutral-700 px-3 py-1.5 text-sm text-neutral-300 hover:bg-neutral-800"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={onConfirm}
                        className={`rounded px-3 py-1.5 text-sm font-medium ${
                            danger
                                ? "bg-red-600 text-white hover:bg-red-500"
                                : "bg-neutral-100 text-neutral-900 hover:bg-white"
                        }`}
                    >
                        {confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
}
