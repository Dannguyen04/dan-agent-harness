"use client";

import { useRef } from "react";
import { Markdown } from "@/components/markdown";
import { TableOfContents, useMarkdownHeadings } from "@/components/table-of-contents";

// Only worth a table of contents once the output actually has enough
// structure to get lost in — a short answer doesn't need on-page navigation.
const TOC_MIN_HEADINGS = 3;

export function ResultOutput({ text }: { text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const headings = useMarkdownHeadings(ref, text);

    return (
        <div>
            {headings.length >= TOC_MIN_HEADINGS && <TableOfContents headings={headings} />}
            <div ref={ref}>
                <Markdown text={text} />
            </div>
        </div>
    );
}
