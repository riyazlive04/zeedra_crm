import "server-only";
import crypto from "node:crypto";

// Encrypts secrets stored in the database (per-tenant Wasi API keys and webhook secrets).
// AES-256-GCM with DATA_ENCRYPTION_KEY (32 random bytes, base64). Stored as `v1:iv:tag:ciphertext`
// so the key can be rotated later. Losing the key means every tenant must reconnect.

function key(): Buffer {
  const k = Buffer.from(process.env.DATA_ENCRYPTION_KEY ?? "", "base64");
  if (k.length !== 32) throw new Error("DATA_ENCRYPTION_KEY must be 32 random bytes, base64-encoded");
  return k;
}

export const secretBoxConfigured = () => Buffer.from(process.env.DATA_ENCRYPTION_KEY ?? "", "base64").length === 32;

export function seal(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

export function open(stored: string): string {
  const [version, iv, tag, ct, extra] = stored.split(":");
  if (version !== "v1" || !iv || !tag || ct === undefined || extra !== undefined) throw new Error("Unsupported ciphertext format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
}
