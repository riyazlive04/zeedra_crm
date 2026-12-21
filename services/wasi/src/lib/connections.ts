import crypto from "node:crypto";
import type { Connection, Tenant } from "../generated/prisma";
import { db } from "./db";
import { encrypt } from "./crypto";
import { graph } from "./graph";
import { enqueue } from "./outbox";

/** The connection fields a client app needs (never the token). */
export function connectionEvent(conn: Connection, tenant: Tenant) {
  return {
    externalOrgId: tenant.externalOrgId,
    connection: {
      phoneNumberId: conn.phoneNumberId,
      wabaId: conn.wabaId,
      displayPhone: conn.displayPhone,
      verifiedName: conn.verifiedName,
      status: conn.status,
      quality: conn.quality,
    },
  };
}

export async function emitConnectionEvent(type: "connection.created" | "connection.updated" | "connection.removed", conn: Connection, tenant: Tenant) {
  await enqueue(tenant.clientAppId, `conn:${conn.id}:${crypto.randomUUID()}`, type, connectionEvent(conn, tenant));
}

/** Marks a connection unusable after Meta rejected its token, and tells the client app. */
export async function markTokenInvalid(connId: string, error: string) {
  const conn = await db.connection.update({ where: { id: connId }, data: { status: "TOKEN_INVALID", lastError: error }, include: { tenant: true } });
  await emitConnectionEvent("connection.updated", conn, conn.tenant);
}

export class ConnectError extends Error {}

/**
 * Registers a number by hand with a token from the App Dashboard (Meta's free test number).
 * For development and App Review recordings only; real tenants connect through Embedded Signup (F2).
 */
export async function connectTestNumber(opts: { clientAppId: string; externalOrgId: string; phoneNumberId: string; wabaId: string; token: string }) {
  const { clientAppId, externalOrgId, phoneNumberId, wabaId, token } = opts;
  if (!/^\d+$/.test(phoneNumberId) || !/^\d+$/.test(wabaId)) throw new ConnectError("Phone number ID and WABA ID must be numeric");
  if (!token.trim()) throw new ConnectError("Token is empty");
  if (!(await db.clientApp.findUnique({ where: { id: clientAppId } }))) throw new ConnectError(`Unknown client app ${clientAppId}`);

  // The number must belong to that WABA, as seen with this token: proves token, number and account belong together.
  const numbers = await graph<{ data?: { id: string; display_phone_number?: string; verified_name?: string; quality_rating?: string }[] }>(
    "GET",
    `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating`,
    token,
  );
  if (!numbers.ok) throw new ConnectError(`Meta refused the token or WABA: ${numbers.data.error?.message ?? `HTTP ${numbers.status}`}`);
  const number = numbers.data.data?.find((n) => n.id === phoneNumberId);
  if (!number) throw new ConnectError(`Phone number ${phoneNumberId} is not in WABA ${wabaId}`);

  const tenant = await db.tenant.upsert({
    where: { clientAppId_externalOrgId: { clientAppId, externalOrgId } },
    create: { clientAppId, externalOrgId },
    update: {},
  });
  const owner = await db.connection.findUnique({ where: { phoneNumberId } });
  if (owner && owner.tenantId !== tenant.id) throw new ConnectError("This number is already connected to another organisation");

  const existing = await db.connection.findUnique({ where: { tenantId: tenant.id } });
  const data = {
    wabaId,
    phoneNumberId,
    displayPhone: number.display_phone_number ?? null,
    verifiedName: number.verified_name ?? null,
    quality: number.quality_rating ?? null,
    tokenEnc: encrypt(token.trim()),
    status: "CONNECTED",
    lastError: null,
  };
  const conn = existing
    ? await db.connection.update({ where: { id: existing.id }, data })
    : await db.connection.create({ data: { ...data, tenantId: tenant.id } });
  await emitConnectionEvent(existing ? "connection.updated" : "connection.created", conn, tenant);
  return conn;
}
