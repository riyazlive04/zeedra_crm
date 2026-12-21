import crypto from "node:crypto";

/** Requests or events older/newer than this are rejected (replay window). */
export const MAX_SKEW_MS = 5 * 60_000;

/** The 32-byte AES key. Throws when missing or malformed; instrumentation.ts calls it so the service refuses to start. */
export function encKey(): Buffer {
  const key = Buffer.from(process.env.WASI_ENC_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("WASI_ENC_KEY must be 32 random bytes, base64-encoded");
  return key;
}

/** AES-256-GCM. Stored as `v1:iv:tag:ciphertext` (base64 parts) so the key can be rotated later. */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

export function decrypt(stored: string): string {
  const [version, iv, tag, ct, extra] = stored.split(":");
  if (version !== "v1" || !iv || !tag || ct === undefined || extra !== undefined) throw new Error("Unsupported ciphertext format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encKey(), Buffer.from(iv, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
}

export const sha256Hex = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const hmacHex = (secret: string, data: string | Buffer) => crypto.createHmac("sha256", secret).update(data).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Meta's X-Hub-Signature-256 over the raw body. Fails closed: with no app secret configured nothing verifies. */
export function verifyMetaSignature(raw: Buffer | string, header: string | null): boolean {
  const secret = process.env.META_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  return safeEqual(header.slice(7), hmacHex(secret, raw));
}

/** Signature used both ways between WASI and a client app: HMAC-SHA256 of `${timestamp}.${body}`. */
export const signBody = (secret: string, timestamp: string, body: string) => hmacHex(secret, `${timestamp}.${body}`);
