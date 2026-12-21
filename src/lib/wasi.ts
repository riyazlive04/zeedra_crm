import "server-only";
import crypto from "node:crypto";

// Client for WASI, our WhatsApp Tech Provider service (services/wasi). Every request and event is signed:
// HMAC-SHA256(WASI_SIGNING_SECRET, `${timestamp}.${body}`), timestamps within 5 minutes.
const MAX_SKEW_MS = 5 * 60_000;
const sign = (secret: string, ts: string, body: string) => crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

export const wasiConfigured = () => Boolean(process.env.WASI_URL && process.env.WASI_API_KEY && process.env.WASI_SIGNING_SECRET);

export interface WasiResponse<T> {
  ok: boolean;
  status: number;
  data: T & { error?: string; code?: string | number };
}

/** POSTs a signed JSON request to WASI. Throws when WASI is not configured or unreachable. */
export async function wasiPost<T = Record<string, unknown>>(path: string, payload: unknown, headers: Record<string, string> = {}): Promise<WasiResponse<T>> {
  if (!wasiConfigured()) throw new Error("The WhatsApp service (WASI) is not configured");
  const body = JSON.stringify(payload);
  const ts = String(Date.now());
  const res = await fetch(new URL(path, process.env.WASI_URL), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.WASI_API_KEY}`,
      "x-wasi-timestamp": ts,
      "x-wasi-signature": sign(process.env.WASI_SIGNING_SECRET!, ts, body),
      ...headers,
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as WasiResponse<T>["data"];
  return { ok: res.ok, status: res.status, data };
}

/** Verifies an event WASI posted to us. Unset secret = nothing verifies. */
export function verifyWasiEvent(rawBody: string, headers: Headers): boolean {
  const secret = process.env.WASI_SIGNING_SECRET;
  const ts = headers.get("x-wasi-timestamp") ?? "";
  const signature = headers.get("x-wasi-signature") ?? "";
  if (!secret || !ts || !signature) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > MAX_SKEW_MS) return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(sign(secret, ts, rawBody));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
