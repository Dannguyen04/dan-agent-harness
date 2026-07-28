import { api } from "@/lib/api-client";
import { AgentForm } from "./agent-form";

export const dynamic = "force-dynamic";

export default async function NewAgentPage() {
    const [tools, credentials] = await Promise.all([api.listTools(), api.listCredentials()]);

    return (
        <div>
            <h1 className="mb-6 text-xl font-semibold">New agent</h1>
            <AgentForm tools={tools} credentials={credentials} />
        </div>
    );
}
