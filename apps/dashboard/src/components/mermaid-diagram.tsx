"use client";

import { useEffect, useId, useState } from "react";

// Rendered lazily on the client (mermaid pulls in a heavy layout engine) and
// only when a ```mermaid fence actually shows up in an agent's output.
export function MermaidDiagram({ chart }: { chart: string }) {
    const rawId = useId().replace(/[^a-zA-Z0-9]/g, "");
    const [svg, setSvg] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setSvg(null);
        setError(null);
        import("mermaid").then(async (mod) => {
            const mermaid = mod.default;
            mermaid.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
            try {
                const result = await mermaid.render(`mermaid-${rawId}`, chart);
                if (!cancelled) setSvg(result.svg);
            } catch (err) {
                if (!cancelled) setError(err instanceof Error ? err.message : "Không thể vẽ sơ đồ.");
            }
        });
        return () => {
            cancelled = true;
        };
    }, [chart, rawId]);

    if (error) {
        return (
            <div className="rounded border border-amber-900 bg-amber-950/30 p-3 text-xs text-amber-300">
                <p className="mb-2">Không thể vẽ sơ đồ mermaid — hiển thị mã gốc:</p>
                <pre className="overflow-x-auto whitespace-pre-wrap text-neutral-400">{chart}</pre>
            </div>
        );
    }
    if (!svg) {
        return (
            <div className="rounded border border-neutral-800 bg-neutral-900 p-3 text-xs text-neutral-500">
                Đang vẽ sơ đồ…
            </div>
        );
    }
    return (
        <div
            className="overflow-x-auto rounded border border-neutral-800 bg-neutral-900 p-3 [&_svg]:mx-auto"
            // Output of mermaid.render, not raw user HTML — mermaid sanitizes
            // this itself under securityLevel "strict".
            dangerouslySetInnerHTML={{ __html: svg }}
        />
    );
}
