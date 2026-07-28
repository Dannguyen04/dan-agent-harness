"use client";

import { useEffect, useState, type RefObject } from "react";

interface Heading {
    id: string;
    text: string;
    level: number;
}

// Reads headings straight out of the rendered DOM rather than re-parsing the
// markdown — guarantees the ids here always match the ids Markdown assigned,
// with zero duplicate slugify logic to keep in sync.
export function useMarkdownHeadings(containerRef: RefObject<HTMLElement>, text: string): Heading[] {
    const [headings, setHeadings] = useState<Heading[]>([]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) {
            setHeadings([]);
            return;
        }
        const nodes = el.querySelectorAll("h1, h2, h3, h4, h5, h6");
        setHeadings(
            Array.from(nodes)
                .filter((n) => n.id)
                .map((n) => ({ id: n.id, text: n.textContent ?? "", level: Number(n.tagName[1]) })),
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [text]);

    return headings;
}

export function TableOfContents({ headings }: { headings: Heading[] }) {
    if (headings.length === 0) return null;
    const minLevel = Math.min(...headings.map((h) => h.level));

    return (
        <nav className="mb-4 rounded border border-neutral-800 bg-neutral-900/50 p-3 text-sm">
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-neutral-500">Mục lục</p>
            <ul className="space-y-0.5">
                {headings.map((h) => (
                    <li key={h.id} style={{ paddingLeft: (h.level - minLevel) * 12 }}>
                        <a href={`#${h.id}`} className="text-neutral-300 hover:text-blue-400 hover:underline">
                            {h.text}
                        </a>
                    </li>
                ))}
            </ul>
        </nav>
    );
}
