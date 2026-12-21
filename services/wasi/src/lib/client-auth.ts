import { db } from "./db";
import { decrypt, MAX_SKEW_MS, safeEqual, sha256Hex, signBody } from "./crypto";

/**
 * Authenticates a client app request: `Authorization: Bearer <apiKey>`, `X-Wasi-Timestamp` (ms),
 * `X-Wasi-Signature` = HMAC(signingSecret, `${timestamp}.${rawBody}`). Returns the ClientApp, or null.
 */
export async function authenticateClient(req: Request, rawBody: string) {
  const auth = req.headers.get("authorization") ?? "";
  const apiKey = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const timestamp = req.headers.get("x-wasi-timestamp") ?? "";
  const signature = req.headers.get("x-wasi-signature") ?? "";
  if (!apiKey || !timestamp || !signature) return null;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > MAX_SKEW_MS) return null;

  const app = await db.clientApp.findUnique({ where: { apiKeyHash: sha256Hex(apiKey) } });
  if (!app) return null;
  return safeEqual(signature, signBody(decrypt(app.signingSecretEnc), timestamp, rawBody)) ? app : null;
}

/** Bearer CRON_SECRET, header only (query-string secrets leak into access logs). Unset secret = always refused. */
export function cronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  return !!secret && auth.startsWith("Bearer ") && safeEqual(auth.slice(7), secret);
}
