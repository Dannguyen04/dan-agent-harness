import { config } from "dotenv";
import { resolve } from "node:path";
// Load the repo-root .env before anything else touches process.env —
// AnthropicAdapter reads ANTHROPIC_API_KEY at construction time.
config({ path: resolve(__dirname, "../../../.env") });

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { AppModule } from "./app.module";

async function bootstrap() {
    // Request validation is done with zod schemas per-controller (§3 of the
    // design: "REST Controllers + Zod validation"), not Nest's
    // class-validator ValidationPipe.
    const app = await NestFactory.create(AppModule);
    app.enableShutdownHooks();
    // The dashboard (apps/dashboard) runs on a different port in dev.
    // Internal tool, no auth yet — origin-restricting this further isn't
    // meaningful until there's something to restrict it from.
    app.enableCors();

    const port = Number(process.env.API_PORT ?? 3000);
    await app.listen(port);
    new Logger("Bootstrap").log(`Agent harness API listening on http://localhost:${port}`);
}

bootstrap();
