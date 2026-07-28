import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Injectable } from "@nestjs/common";
import type { ArtifactStore } from "@harness/core";

// Anchored to this file's own location (repo_root/libs/support/src), not
// process.cwd() — apps/api and apps/worker are launched from different
// working directories, and both must resolve the same artifacts directory
// or a tool result written by one process becomes unreadable to the other.
const ROOT = resolve(__dirname, "../../../.data/artifacts");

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
