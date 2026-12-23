import { z } from "zod";
import { parseBody, route } from "@/lib/api";
import type { Session } from "@/lib/auth";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/errors";
import { orgMarketingConsent } from "@/lib/wasi";

const body = z.discriminatedUnion("confirmed", [
  z.object({ confirmed: z.literal(true), statementVersion: z.string().min(1).max(100) }),
  z.object({ confirmed: z.literal(false) }),
]);

/**
 * A legal statement by the business (Wasi's conditions, 2026-12-23): only its own owner or an admin, never a role that
 * was merely given Settings, and never our support staff in a "View as" session.
 */
const refusal = (s: Session) =>
  s.imp ? "Marketing consent can't be changed while viewing as a client. The business must do it." : s.role !== "OWNER" && s.role !== "ADMIN" ? "Only an owner or admin can change marketing consent." : null;

/** M4: live state and statement from Wasi, and whether this user may change it. */
export const GET = route("settings:manage", async ({ session }) => ({ ...(await orgMarketingConsent(session.orgId)), refusal: refusal(session) }));

export const PUT = route("settings:manage", async ({ req, session }) => {
  const no = refusal(session);
  if (no) throw new ApiError(403, no);
  const change = await parseBody(req, body);
  // From the DB, not the request or the session token (which can hold an old email for days).
  const { email } = await db.user.findUniqueOrThrow({ where: { id: session.userId }, select: { email: true } });
  return { ...(await orgMarketingConsent(session.orgId, { ...change, confirmedBy: email, userId: session.userId })), refusal: null };
});
