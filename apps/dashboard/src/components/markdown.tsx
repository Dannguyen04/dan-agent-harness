"use client";

import { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { MermaidDiagram } from "./mermaid-diagram";

// Vietnamese-aware slugify: "đ"/"Đ" aren't decomposed by NFD (they're their
// own letters, not d + combining mark), so they need an explicit swap before
// stripping the rest of the diacritics.
function slugify(text: string, seen: Map<string, number>): string {
    const base =
        text
            .toLowerCase()
            .replace(/đ/g, "d")
            .normalize("NFD")
            .replace(/\p{Mn}/gu, "")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "section";
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
}

// Assigns every heading line in the raw source an id, in one pure pass over
// `text` — not by mutating shared state while headings render. Mutating a
// shared counter inside a component body is impure, and React's dev-mode
// Strict Mode double-invokes component renders specifically to catch that:
// it was producing a fresh (correct) id on the first call and a
// stale-plus-one id on the second, discarded, call actually being the one
// that got committed — a real hydration mismatch, not just a lint nit.
function extractHeadingIdsByLine(markdown: string): Map<number, string> {
    const seen = new Map<string, number>();
    const idsByLine = new Map<number, string>();
    let inFence = false;
    markdown.split("\n").forEach((line, i) => {
        if (/^\s*(```|~~~)/.test(line)) {
            inFence = !inFence;
            return;
        }
        if (inFence) return;
        const match = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
        if (!match) return;
        const plain = match[2].replace(/[*_`~]/g, "").trim();
        idsByLine.set(i + 1, slugify(plain, seen));
    });
    return idsByLine;
}

function flattenText(node: React.ReactNode): string {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(flattenText).join("");
    if (typeof node === "object" && "props" in node) {
        return flattenText((node as { props: { children?: React.ReactNode } }).props.children);
    }
    return "";
}

const HEADING_CLASSES: Record<1 | 2 | 3 | 4 | 5 | 6, string> = {
    1: "mt-6 mb-3 text-xl font-semibold text-neutral-100",
    2: "mt-6 mb-3 text-lg font-semibold text-neutral-100",
    3: "mt-5 mb-2 text-base font-semibold text-neutral-100",
    4: "mt-4 mb-2 text-sm font-semibold uppercase tracking-wide text-neutral-300",
    5: "mt-4 mb-2 text-sm font-semibold text-neutral-200",
    6: "mt-3 mb-2 text-sm font-medium text-neutral-300",
};

// Every heading gets a stable, unique `id` (scroll-mt so anchored jumps don't
// land under the sticky nav) so a table of contents can link straight to it.
// The id is a pure lookup by source line number — safe under Strict Mode's
// double-invoke and identical on server and client.
function makeHeading(level: 1 | 2 | 3 | 4 | 5 | 6, idsByLine: Map<number, string>) {
    const Tag = `h${level}` as const;
    function Heading({ children, node }: { children?: React.ReactNode; node?: { position?: { start: { line: number } } } }) {
        const line = node?.position?.start.line;
        const id = (line != null ? idsByLine.get(line) : undefined) ?? slugify(flattenText(children), new Map());
        return (
            <Tag id={id} className={`scroll-mt-20 ${HEADING_CLASSES[level]}`}>
                {children}
            </Tag>
        );
    }
    Heading.displayName = `Heading${level}`;
    return Heading;
}

function makeComponents(idsByLine: Map<number, string>): Components {
    return {
        h1: makeHeading(1, idsByLine),
        h2: makeHeading(2, idsByLine),
        h3: makeHeading(3, idsByLine),
        h4: makeHeading(4, idsByLine),
        h5: makeHeading(5, idsByLine),
        h6: makeHeading(6, idsByLine),
        p: ({ children }) => <p className="mb-3 text-sm leading-relaxed text-neutral-200 last:mb-0">{children}</p>,
        ul: ({ children }) => <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-neutral-200">{children}</ul>,
        ol: ({ children }) => <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm text-neutral-200">{children}</ol>,
        li: ({ children }) => <li className="pl-1">{children}</li>,
        a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer noopener" className="text-blue-400 hover:underline">
                {children}
            </a>
        ),
        strong: ({ children }) => <strong className="font-semibold text-neutral-100">{children}</strong>,
        blockquote: ({ children }) => (
            <blockquote className="mb-3 border-l-2 border-neutral-700 pl-3 text-sm text-neutral-400">{children}</blockquote>
        ),
        hr: () => <hr className="my-4 border-neutral-800" />,
        table: ({ children }) => (
            <div className="mb-3 overflow-x-auto rounded border border-neutral-800">
                <table className="w-full border-collapse text-sm">{children}</table>
            </div>
        ),
        thead: ({ children }) => <thead className="bg-neutral-800/60 text-neutral-300">{children}</thead>,
        tbody: ({ children }) => <tbody className="divide-y divide-neutral-800">{children}</tbody>,
        tr: ({ children }) => <tr>{children}</tr>,
        th: ({ children }) => <th className="px-3 py-1.5 text-left font-medium">{children}</th>,
        td: ({ children }) => <td className="px-3 py-1.5 text-neutral-200">{children}</td>,
        pre: ({ children }) => <>{children}</>,
        code: ({ className, children }) => {
            const match = /language-(\w+)/.exec(className ?? "");
            if (!match) {
                return <code className="rounded bg-neutral-800 px-1 py-0.5 text-xs text-neutral-200">{children}</code>;
            }
            const code = flattenText(children).replace(/\n$/, "");
            if (match[1] === "mermaid") return <MermaidDiagram chart={code} />;
            return (
                <pre className="mb-3 overflow-x-auto rounded border border-neutral-800 bg-neutral-900 p-3 text-xs text-neutral-300">
                    <code>{code}</code>
                </pre>
            );
        },
    };
}

export function Markdown({ text }: { text: string }) {
    const idsByLine = useMemo(() => extractHeadingIdsByLine(text), [text]);
    const components = useMemo(() => makeComponents(idsByLine), [idsByLine]);
    return (
        <div className="min-w-0">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                {text}
            </ReactMarkdown>
        </div>
    );
}
