import Link from "next/link";
import { api } from "@/lib/api-client";
import { StatusBadge } from "@/components/status-badge";

export const dynamic = "force-dynamic";

export default async function RunsPage() {
    const runs = await api.listRuns();

    return (
        <div>
            <div className="mb-6 flex items-center justify-between">
                <h1 className="text-xl font-semibold">Runs</h1>
                <Link href="/runs/new" className="rounded bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 hover:bg-white">
                    New run
                </Link>
            </div>

            {runs.length === 0 ? (
                <p className="text-neutral-400">No runs yet.</p>
            ) : (
                <div className="overflow-hidden rounded border border-neutral-800">
                    <table className="w-full text-left text-sm">
                        <thead className="bg-neutral-900 text-neutral-400">
                            <tr>
                                <th className="px-4 py-2 font-medium">Run</th>
                                <th className="px-4 py-2 font-medium">Agent</th>
                                <th className="px-4 py-2 font-medium">Status</th>
                                <th className="px-4 py-2 font-medium">Steps</th>
                                <th className="px-4 py-2 font-medium">Cost</th>
                                <th className="px-4 py-2 font-medium">Created</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-800">
                            {runs.map((run) => (
                                <tr key={run.id} className="hover:bg-neutral-900/50">
                                    <td className="px-4 py-2">
                                        <Link href={`/runs/${run.id}`} className="font-mono text-blue-400 hover:underline">
                                            {run.id.slice(0, 8)}
                                        </Link>
                                    </td>
                                    <td className="px-4 py-2">{run.agentVersion.agent.key}</td>
                                    <td className="px-4 py-2">
                                        <StatusBadge status={run.status} />
                                    </td>
                                    <td className="px-4 py-2 text-neutral-400">{run.stepIndex}</td>
                                    <td className="px-4 py-2 text-neutral-400">${Number(run.totalCostUsd).toFixed(4)}</td>
                                    <td className="px-4 py-2 text-neutral-500">{new Date(run.createdAt).toLocaleString()}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
