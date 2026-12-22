import "server-only";
import { db } from "./db";

/** Atomically increments a per-organisation sequence by `n` (default 1) and returns the last value reserved. */
export async function nextSequence(orgId: string, key: string, n = 1): Promise<number> {
  const row = await db.counter.upsert({
    where: { organizationId_key: { organizationId: orgId, key } },
    create: { organizationId: orgId, key, value: n },
    update: { value: { increment: n } },
  });
  return row.value;
}

const leadCode = (n: number) => `LD-${String(n).padStart(5, "0")}`;

export async function nextLeadCode(orgId: string) {
  return leadCode(await nextSequence(orgId, "lead"));
}

/** `n` consecutive lead codes reserved in one round trip (bulk import). */
export async function nextLeadCodes(orgId: string, n: number) {
  const last = await nextSequence(orgId, "lead", n);
  return Array.from({ length: n }, (_, i) => leadCode(last - n + 1 + i));
}

export async function nextQuotationNumber(orgId: string) {
  const y = new Date().getFullYear();
  return `QT-${y}-${String(await nextSequence(orgId, `quote-${y}`)).padStart(5, "0")}`;
}

export async function nextProjectCode(orgId: string) {
  return `PRJ-${String(await nextSequence(orgId, "project")).padStart(4, "0")}`;
}
