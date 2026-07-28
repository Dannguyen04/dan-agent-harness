// AES-256-GCM at-rest encryption for Credential.apiKeyCipher. Deliberately
// small and dependency-free rather than pulling in a real secrets manager —
// appropriate for an internal-tool credential store, not a multi-tenant SaaS
// one. The key never touches the database; only CREDENTIAL_ENCRYPTION_KEY
// (an env var) can decrypt what's stored.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;

function loadKey(): Buffer {
    const hex = process.env.CREDENTIAL_ENCRYPTION_KEY;
    if (!hex) {
        throw new Error(
            "CREDENTIAL_ENCRYPTION_KEY is not set. Generate one with: " +
                `node -e "console.log(require('crypto').randomBytes(${KEY_BYTES}).toString('hex'))"`,
        );
    }
    const key = Buffer.from(hex, "hex");
    if (key.length !== KEY_BYTES) {
        throw new Error(
            `CREDENTIAL_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes (${KEY_BYTES * 2} hex chars), got ${key.length}.`,
        );
    }
    return key;
}

/** Fails fast (at first use, not at import time) rather than silently
 * generating an ephemeral key — an ephemeral key would decrypt nothing
 * after every restart, which is a confusing way to "work". */
export function encrypt(plaintext: string): string {
    const key = loadKey();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return [iv.toString("hex"), authTag.toString("hex"), ciphertext.toString("hex")].join(":");
}

export function decrypt(stored: string): string {
    const key = loadKey();
    const [ivHex, authTagHex, ciphertextHex] = stored.split(":");
    if (!ivHex || !authTagHex || !ciphertextHex) {
        throw new Error("Malformed credential ciphertext (expected iv:authTag:ciphertext).");
    }
    const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertextHex, "hex")), decipher.final()]);
    return plaintext.toString("utf8");
}

/** Last 4 chars visible, rest masked — enough to eyeball "is this the right key" without exposing it. */
export function maskKey(plaintext: string): string {
    const tail = plaintext.slice(-4);
    return `${"•".repeat(Math.max(plaintext.length - 4, 4))}${tail}`;
}
