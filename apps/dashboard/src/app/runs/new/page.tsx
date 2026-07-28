import { api } from "@/lib/api-client";
import { RunForm } from "./run-form";

export const dynamic = "force-dynamic";

export default async function NewRunPage({ searchParams }: { searchParams: { agentKey?: string; input?: string } }) {
    const agents = await api.listAgents();

    return (
        <div>
            <h1 className="mb-6 text-xl font-semibold">New run</h1>
            <RunForm agents={agents} initialAgentKey={searchParams.agentKey} initialInput={searchParams.input} />
        </div>
    );
}
