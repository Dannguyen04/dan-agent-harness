import Link from "next/link";
import { api } from "@/lib/api-client";

export const dynamic = "force-dynamic";

export default async function AgentsPage() {
    const agents = await api.listAgents();

    return (
        <div>
            <div className="mb-6 flex items-center justify-between">
                <h1 className="text-xl font-semibold">Agents</h1>
                <Link href="/agents/new" className="rounded bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 hover:bg-white">
                    New agent
                </Link>
            </div>

            {agents.length === 0 ? (
                <p className="text-neutral-400">No agents yet. Create one to get started.</p>
            ) : (
                <div className="overflow-hidden rounded border border-neutral-800">
                    <table className="w-full text-left text-sm">
                        <thead className="bg-neutral-900 text-neutral-400">
                            <tr>
                                <th className="px-4 py-2 font-medium">Key</th>
                                <th className="px-4 py-2 font-medium">Name</th>
                                <th className="px-4 py-2 font-medium">Description</th>
                                <th className="px-4 py-2 font-medium">Version</th>
                                <th className="px-4 py-2 font-medium">Provider / model</th>
                                <th className="px-4 py-2 font-medium">Tools</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-800">
                            {agents.map((agent) => {
                                const latest = agent.versions[0];
                                return (
                                    <tr key={agent.id} className="hover:bg-neutral-900/50">
                                        <td className="px-4 py-2">
                                            <Link href={`/agents/${agent.key}`} className="text-blue-400 hover:underline">
                                                {agent.key}
                                            </Link>
                                        </td>
                                        <td className="px-4 py-2">{agent.name}</td>
                                        <td className="max-w-xs truncate px-4 py-2 text-neutral-400" title={agent.description ?? ""}>
                                            {agent.description ?? "—"}
                                        </td>
                                        <td className="px-4 py-2 text-neutral-400">v{latest?.version ?? "-"}</td>
                                        <td className="px-4 py-2 text-neutral-400">
                                            {latest ? `${latest.modelConfig.provider}/${latest.modelConfig.model}` : "-"}
                                        </td>
                                        <td className="px-4 py-2 text-neutral-400">{latest?.toolKeys.join(", ") || "—"}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
