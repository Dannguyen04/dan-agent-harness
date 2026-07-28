import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["libs/*/src/**/*.spec.ts", "apps/*/src/**/*.spec.ts"],
        environment: "node",
        setupFiles: ["./test/vitest.setup.ts"],
    },
    resolve: {
        alias: {
            "@harness/core": resolve(__dirname, "libs/core/src/index.ts"),
            "@harness/persistence": resolve(__dirname, "libs/persistence/src/index.ts"),
            "@harness/memory": resolve(__dirname, "libs/memory/src/index.ts"),
            "@harness/tools": resolve(__dirname, "libs/tools/src/index.ts"),
            "@harness/llm": resolve(__dirname, "libs/llm/src/index.ts"),
            "@harness/telemetry": resolve(__dirname, "libs/telemetry/src/index.ts"),
            "@harness/support": resolve(__dirname, "libs/support/src/index.ts"),
            "@harness/queue": resolve(__dirname, "libs/queue/src/index.ts"),
        },
    },
});
