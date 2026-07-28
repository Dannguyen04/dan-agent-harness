import Link from "next/link";
import { api } from "@/lib/api-client";

export const dynamic = "force-dynamic";

export default async function AgentDetailPage({ params }: { params: { key: string } }) {
    const agent = await api.getAgent(params.key);

    return (
        <div>
            <div className="mb-6 flex items-center justify-between">
                <div>
                    <h1 className="text-xl font-semibold">{agent.name}</h1>
                    <p className="text-sm text-neutral-400">{agent.key}</p>
                    {agent.description && <p className="mt-1 text-sm text-neutral-300">{agent.description}</p>}
                </div>
                <Link
                    href={`/runs/new?agentKey=${encodeURIComponent(agent.key)}`}
                    className="rounded bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 hover:bg-white"
                >
                    Run this agent
                </Link>
            </div>

            <div className="space-y-4">
                {agent.versions.map((v) => (
                    <div key={v.id} className="rounded border border-neutral-800 p-4">
                        <div className="mb-2 flex items-center gap-3 text-sm">
                            <span className="font-medium">v{v.version}</span>
                            <span className="text-neutral-400">
                                {v.modelConfig.provider}/{v.modelConfig.model}
                            </span>
                            {v.credentialRef && (
                                <span className="rounded bg-neutral-800 px-2 py-0.5 text-xs text-neutral-300">
                                    credential: {v.credentialRef}
                                </span>
                            )}
                            <span className="text-neutral-500">{new Date(v.createdAt).toLocaleString()}</span>
                        </div>
                        <pre className="mb-2 whitespace-pre-wrap rounded bg-neutral-900 p-3 text-xs text-neutral-300">{v.systemPrompt}</pre>
                        <div className="text-xs text-neutral-400">
                            Tools: {v.toolKeys.join(", ") || "none"} · Max steps: {v.limits.maxSteps} · Max cost: $
                            {v.limits.maxCostUsd}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
