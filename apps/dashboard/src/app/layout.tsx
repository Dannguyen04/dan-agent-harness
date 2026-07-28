import type { Metadata } from "next";
import { Nav } from "@/components/nav";
import { ToastProvider } from "@/components/toast";
import "./globals.css";

export const metadata: Metadata = {
    title: "Agent Harness",
    description: "Internal dashboard for the agent harness",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en">
            <body>
                <ToastProvider>
                    <Nav />
                    <main className="mx-auto max-w-5xl px-6 py-8">{children}</main>
                </ToastProvider>
            </body>
        </html>
    );
}
