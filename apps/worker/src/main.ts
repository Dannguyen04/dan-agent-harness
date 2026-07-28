import { config } from "dotenv";
import { resolve } from "node:path";
// Load the repo-root .env before anything else touches process.env — same
// reasoning as apps/api/src/main.ts (AnthropicAdapter reads
// ANTHROPIC_API_KEY at construction time; here RunConsumer/QueueModule read
// REDIS_URL).
config({ path: resolve(__dirname, "../../../.env") });

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { WorkerModule } from "./worker.module";

async function bootstrap() {
    // No HTTP server — this process only drives AgentHarness for jobs on the
    // `runs` BullMQ queue (see RunConsumer). createApplicationContext still
    // wires up the full Nest DI graph, including RunConsumer's onModuleInit.
    const app = await NestFactory.createApplicationContext(WorkerModule);
    app.enableShutdownHooks();
    new Logger("Bootstrap").log("Agent harness worker started");
}

bootstrap();
