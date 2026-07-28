"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
    { href: "/runs", label: "Runs" },
    { href: "/agents", label: "Agents" },
    { href: "/credentials", label: "Credentials" },
];

export function Nav() {
    const pathname = usePathname();
    return (
        <nav className="flex items-center gap-1 border-b border-neutral-800 px-6 py-3">
            <Link href="/" className="mr-6 font-semibold text-neutral-100 hover:text-white">
                Agent Harness
            </Link>
            {LINKS.map((link) => {
                const active = pathname?.startsWith(link.href);
                return (
                    <Link
                        key={link.href}
                        href={link.href}
                        className={`rounded px-3 py-1.5 text-sm ${
                            active ? "bg-neutral-800 text-white" : "text-neutral-400 hover:text-neutral-100"
                        }`}
                    >
                        {link.label}
                    </Link>
                );
            })}
        </nav>
    );
}
