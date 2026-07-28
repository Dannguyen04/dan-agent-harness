import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Injectable } from "@nestjs/common";
import type { ArtifactStore } from "@harness/core";

const ROOT = join(process.cwd(), ".data", "artifacts");

/**
 * Local-filesystem stand-in for the object store (S3 in the full design —
 * see §2.1). Swap the DI binding for an S3-backed implementation without
 * touching ToolDispatcher, which only depends on the ArtifactStore port.
 */
@Injectable()
export class FilesystemArtifactStore implements ArtifactStore {
    async put(key: string, content: string): Promise<string> {
        const path = join(ROOT, key);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content, "utf8");
        return key;
    }

    async get(key: string): Promise<string> {
        return readFile(join(ROOT, key), "utf8");
    }
}
