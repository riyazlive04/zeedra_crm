import crypto from "node:crypto";
import { db } from "@/lib/db";
import { encrypt, sha256Hex, signBody } from "@/lib/crypto";

export async function resetDb() {
  await db.outboxEvent.deleteMany();
  await db.sendRecord.deleteMany();
  await db.connection.deleteMany();
  await db.tenant.deleteMany();
  await db.clientApp.deleteMany();
}

export async function createClient(eventsUrl = "https://crm.test/api/webhooks/wasi") {
  const apiKey = `wasi_${crypto.randomBytes(12).toString("hex")}`;
  const secret = crypto.randomBytes(16).toString("hex");
  const app = await db.clientApp.create({ data: { name: "CRM", eventsUrl, apiKeyHash: sha256Hex(apiKey), signingSecretEnc: encrypt(secret) } });
  return { app, apiKey, secret };
}

export async function createConnection(clientAppId: string, opts: { externalOrgId?: string; phoneNumberId?: string; status?: string } = {}) {
  const tenant = await db.tenant.create({ data: { clientAppId, externalOrgId: opts.externalOrgId ?? "org_1" } });
  return db.connection.create({
    data: { tenantId: tenant.id, wabaId: "waba_1", phoneNumberId: opts.phoneNumberId ?? "pn_1", status: opts.status ?? "CONNECTED", tokenEnc: encrypt("tenant-token") },
  });
}

export const metaSignature = (body: string, secret = process.env.META_APP_SECRET!) =>
  `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

export function signedClientRequest(url: string, body: string, apiKey: string, secret: string, timestamp = String(Date.now())) {
  return new Request(url, {
    method: "POST",
    body,
    headers: { authorization: `Bearer ${apiKey}`, "x-wasi-timestamp": timestamp, "x-wasi-signature": signBody(secret, timestamp, body) },
  });
}
