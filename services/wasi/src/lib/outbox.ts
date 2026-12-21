import { Prisma } from "../generated/prisma";
import { db } from "./db";
import { decrypt, signBody } from "./crypto";
import { log } from "./log";

const LEASE_MS = 60_000;
const GIVE_UP_MS = 72 * 3600_000;
const KEEP_DELIVERED_MS = 7 * 24 * 3600_000;

/** 1 min, 2, 4, … capped at 1 h. */
export const backoffMs = (attempts: number) => Math.min(60_000 * 2 ** (attempts - 1), 3600_000);

/** Queues an event for a client app. Returns false when that id is already queued (Meta retried the webhook). */
export async function enqueue(clientAppId: string, id: string, type: string, payload: Prisma.InputJsonValue): Promise<boolean> {
  try {
    await db.outboxEvent.create({ data: { id, clientAppId, type, payload } });
    return true;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false;
    throw e;
  }
}

type DueEvent = Prisma.OutboxEventGetPayload<{ include: { clientApp: true } }>;

/** POSTs one signed event. Returns null on 2xx, else the error text. */
async function deliver(ev: DueEvent): Promise<string | null> {
  const body = JSON.stringify({ id: ev.id, type: ev.type, createdAt: ev.createdAt.toISOString(), data: ev.payload });
  const timestamp = String(Date.now());
  try {
    const res = await fetch(ev.clientApp.eventsUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-wasi-event-id": ev.id,
        "x-wasi-timestamp": timestamp,
        "x-wasi-signature": signBody(decrypt(ev.clientApp.signingSecretEnc), timestamp, body),
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? null : `HTTP ${res.status}`;
  } catch (e) {
    return e instanceof Error ? e.message : "Network error";
  }
}

/**
 * Delivers due events. Safe to run concurrently (webhook `after()` + cron): each event is claimed
 * with a conditional update that only one dispatcher can win. Works on SQLite and PostgreSQL.
 */
export async function dispatchDue(limit = 50) {
  const now = new Date();
  const free = { deliveredAt: null, deadAt: null, nextAttemptAt: { lte: now }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
  const due = await db.outboxEvent.findMany({ where: free, orderBy: { createdAt: "asc" }, take: limit, include: { clientApp: true } });

  let delivered = 0;
  let failed = 0;
  for (const ev of due) {
    const claim = await db.outboxEvent.updateMany({ where: { id: ev.id, ...free }, data: { lockedUntil: new Date(now.getTime() + LEASE_MS) } });
    if (claim.count !== 1) continue;

    const error = await deliver(ev);
    if (!error) {
      await db.outboxEvent.update({ where: { id: ev.id }, data: { deliveredAt: new Date(), lockedUntil: null, lastError: null } });
      delivered++;
      continue;
    }
    failed++;
    const attempts = ev.attempts + 1;
    const dead = now.getTime() - ev.createdAt.getTime() >= GIVE_UP_MS;
    await db.outboxEvent.update({
      where: { id: ev.id },
      data: { attempts, lastError: error, lockedUntil: null, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)), deadAt: dead ? now : null },
    });
    log(dead ? "error" : "warn", dead ? "event dead, gave up after 72h" : "event delivery failed", { id: ev.id, type: ev.type, attempts, error });
  }

  await db.outboxEvent.deleteMany({ where: { deliveredAt: { lt: new Date(now.getTime() - KEEP_DELIVERED_MS) } } });
  return { delivered, failed };
}
