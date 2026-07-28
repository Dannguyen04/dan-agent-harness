import Link from "next/link";
import { api } from "@/lib/api-client";
import { StatusBadge } from "@/components/status-badge";

export const dynamic = "force-dynamic";

const IN_FLIGHT = new Set(["PENDING", "RUNNING", "AWAITING_APPROVAL", "AWAITING_INPUT"]);
const NEEDS_ATTENTION = new Set(["AWAITING_APPROVAL", "AWAITING_INPUT"]);
const FAILED_LIKE = new Set(["FAILED", "BUDGET_EXCEEDED", "STALLED"]);

export default async function HomePage() {
    const [runs, agents] = await Promise.all([api.listRuns(), api.listAgents()]);

    const active = runs.filter((r) => IN_FLIGHT.has(r.status));
    const needsAttention = runs.filter((r) => NEEDS_ATTENTION.has(r.status));
    const failedToday = runs.filter((r) => FAILED_LIKE.has(r.status) && isToday(r.createdAt));
    const totalCostToday = runs
        .filter((r) => isToday(r.createdAt))
        .reduce((sum, r) => sum + Number(r.totalCostUsd), 0);

    return (
        <div>
            <div className="mb-6 flex items-center justify-between">
                <h1 className="text-xl font-semibold">Overview</h1>
                <div className="flex gap-2">
                    <Link href="/runs/new" className="rounded bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 hover:bg-white">
                        New run
                    </Link>
                    <Link href="/agents/new" className="rounded border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800">
                        New agent
                    </Link>
                </div>
            </div>

            <div className="mb-8 grid grid-cols-2 gap-4 sm:grid-cols-4">
                <StatTile label="Active runs" value={active.length} href="/runs?status=RUNNING" />
                <StatTile label="Needs attention" value={needsAttention.length} href="/runs?status=AWAITING_INPUT" accent={needsAttention.length > 0 ? "amber" : undefined} />
                <StatTile label="Failed today" value={failedToday.length} href="/runs?status=FAILED" accent={failedToday.length > 0 ? "red" : undefined} />
                <StatTile label="Cost today" value={`$${totalCostToday.toFixed(4)}`} />
            </div>

            {needsAttention.length > 0 && (
                <div className="mb-8">
                    <h2 className="mb-2 text-sm font-semibold text-amber-300">Needs attention</h2>
                    <RunList runs={needsAttention} />
                </div>
            )}

            <div className="mb-8">
                <div className="mb-2 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-neutral-300">Recent runs</h2>
                    <Link href="/runs" className="text-xs text-blue-400 hover:underline">
                        View all
                    </Link>
                </div>
                {runs.length === 0 ? (
                    <p className="text-sm text-neutral-500">No runs yet.</p>
                ) : (
                    <RunList runs={runs.slice(0, 8)} />
                )}
            </div>

            <div>
                <div className="mb-2 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-neutral-300">Agents</h2>
                    <Link href="/agents" className="text-xs text-blue-400 hover:underline">
                        View all
                    </Link>
                </div>
                {agents.length === 0 ? (
                    <p className="text-sm text-neutral-500">No agents yet — create one to get started.</p>
                ) : (
                    <div className="flex flex-wrap gap-2">
                        {agents.map((a) => (
                            <Link
                                key={a.key}
                                href={`/agents/${a.key}`}
                                className="rounded border border-neutral-800 px-3 py-1.5 text-sm text-neutral-300 hover:bg-neutral-900"
                            >
                                {a.key}
                            </Link>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

function isToday(iso: string): boolean {
    const d = new Date(iso);
    const now = new Date();
    return d.toDateString() === now.toDateString();
}

function StatTile({
    label,
    value,
    href,
    accent,
}: {
    label: string;
    value: string | number;
    href?: string;
    accent?: "amber" | "red";
}) {
    const valueClass = accent === "amber" ? "text-amber-300" : accent === "red" ? "text-red-300" : "text-neutral-100";
    const content = (
        <div className="rounded border border-neutral-800 p-4">
            <div className="text-xs text-neutral-500">{label}</div>
            <div className={`mt-1 text-2xl font-semibold ${valueClass}`}>{value}</div>
        </div>
    );
    return href ? (
        <Link href={href} className="block hover:border-neutral-700">
            {content}
        </Link>
    ) : (
        content
    );
}

function RunList({ runs }: { runs: Awaited<ReturnType<typeof api.listRuns>> }) {
    return (
        <div className="overflow-hidden rounded border border-neutral-800">
            <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-neutral-800">
                    {runs.map((run) => (
                        <tr key={run.id} className="hover:bg-neutral-900/50">
                            <td className="px-4 py-2">
                                <Link href={`/runs/${run.id}`} className="font-mono text-blue-400 hover:underline">
                                    {run.id.slice(0, 8)}
                                </Link>
                            </td>
                            <td className="px-4 py-2 text-neutral-400">{run.agentVersion.agent.key}</td>
                            <td className="px-4 py-2">
                                <StatusBadge status={run.status} />
                            </td>
                            <td className="px-4 py-2 text-neutral-500">{new Date(run.createdAt).toLocaleString()}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
