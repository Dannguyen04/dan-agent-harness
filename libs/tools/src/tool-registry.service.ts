// §6.4 of the design.

import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { DiscoveryService } from "@nestjs/core";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { SecretResolver, ToolDefinition, ToolRegistryPort, ToolSpecOut } from "@harness/core";
import { HARNESS_TOOL } from "./tool.decorator";
import { SecretVault } from "./secret-vault";

@Injectable()
export class ToolRegistry implements ToolRegistryPort, OnModuleInit {
    private readonly log = new Logger(ToolRegistry.name);
    private readonly tools = new Map<string, ToolDefinition>();
    private readonly schemaCache = new Map<string, Record<string, unknown>>();
    private readonly specCache = new Map<string, ToolSpecOut[]>();

    constructor(
        private readonly discovery: DiscoveryService,
        private readonly vault: SecretVault,
    ) {}

    /** Auto-register every provider decorated with @HarnessTool(). */
    onModuleInit(): void {
        for (const wrapper of this.discovery.getProviders()) {
            const instance = wrapper.instance as { constructor?: unknown } | undefined;
            if (!instance?.constructor) continue;
            if (!Reflect.getMetadata(HARNESS_TOOL, instance.constructor)) continue;
            this.register(instance as unknown as ToolDefinition);
        }
        this.log.log(`Registered ${this.tools.size} tools: ${[...this.tools.keys()].join(", ")}`);
    }

    register(tool: ToolDefinition): void {
        if (!/^[a-z][a-z0-9_]{2,63}$/.test(tool.key)) {
            throw new Error(`Invalid tool key "${tool.key}" — must match ^[a-z][a-z0-9_]{2,63}$`);
        }
        if (this.tools.has(tool.key)) {
            throw new Error(`Duplicate tool key "${tool.key}"`);
        }
        if (!tool.description || tool.description.length < 20) {
            // Descriptions are prompt surface. A vague one is a latent bug.
            throw new Error(`Tool "${tool.key}" needs a substantive description (>=20 chars)`);
        }
        this.tools.set(tool.key, tool);
        this.specCache.clear();
    }

    tryGet(key: string): ToolDefinition | undefined {
        return this.tools.get(key);
    }

    jsonSchemaFor(key: string): Record<string, unknown> {
        const cached = this.schemaCache.get(key);
        if (cached) return cached;
        const tool = this.tools.get(key);
        if (!tool) throw new Error(`Unknown tool "${key}"`);
        // Cast to `any`: inferring zod-to-json-schema's generic overload
        // against tool.schema's precise (bare ToolDefinition) type sends the
        // compiler into runaway recursion (TS2589). The output is asserted
        // below instead of inferred.
        const schema = zodToJsonSchema(tool.schema as any, {
            target: "jsonSchema7",
            $refStrategy: "none",
        }) as Record<string, unknown>;
        this.schemaCache.set(key, schema as Record<string, unknown>);
        return schema as Record<string, unknown>;
    }

    /** Deny-by-default projection of the catalogue for one agent version. */
    describeForModel(allowedKeys: readonly string[]): ToolSpecOut[] {
        const cacheKey = [...allowedKeys].sort().join("|");
        const hit = this.specCache.get(cacheKey);
        if (hit) return hit;

        const specs = allowedKeys.flatMap((key) => {
            const tool = this.tools.get(key);
            if (!tool) {
                this.log.warn(`Agent references unregistered tool "${key}" — skipping`);
                return [];
            }
            return [{ name: tool.key, description: tool.description, input_schema: this.jsonSchemaFor(key) }];
        });

        this.specCache.set(cacheKey, specs);
        return specs;
    }

    secretsFor(tenantId: string, toolKey: string): SecretResolver {
        // Scoped, lazily resolved. Secrets never touch tool arguments or the transcript.
        return { get: (name: string) => this.vault.resolve(tenantId, `${toolKey}.${name}`) };
    }

    listAll(): ToolSpecOut[] {
        return [...this.tools.values()].map((tool) => ({
            name: tool.key,
            description: tool.description,
            input_schema: this.jsonSchemaFor(tool.key),
        }));
    }
}
