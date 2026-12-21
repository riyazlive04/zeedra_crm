import { NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { authenticateClient } from "@/lib/client-auth";
import { decrypt, sha256Hex } from "@/lib/crypto";
import { graph, isTokenError } from "@/lib/graph";
import { markTokenInvalid } from "@/lib/connections";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

const json = z.record(z.unknown());
const TYPES = ["text", "template", "interactive"] as const;
/** Same shapes as Meta's /messages body; Meta does the detailed validation of templates and interactive messages. */
const schema = z
  .object({
    to: z.string().regex(/^\d{8,15}$/, "to must be the recipient's number in international format, digits only"),
    type: z.enum(TYPES),
    text: z.object({ body: z.string().trim().min(1).max(4096), preview_url: z.boolean().optional() }).strict().optional(),
    template: z
      .object({ name: z.string().min(1).max(512), language: z.object({ code: z.string().min(2).max(15) }), components: z.array(json).max(10).optional() })
      .strict()
      .optional(),
    interactive: json.optional(),
  })
  .strict()
  .refine((p) => TYPES.every((t) => (t === p.type) === (p[t] !== undefined)), { message: "Include exactly the object that matches type" });

const reply = (body: unknown, status: number) => NextResponse.json(body, { status });

/**
 * Sends one WhatsApp message from the tenant's number. Requires an Idempotency-Key (the client's own message id):
 * repeating a request returns the first answer and never sends twice.
 */
export async function POST(req: Request, ctx: { params: Promise<{ externalOrgId: string }> }) {
  const raw = await req.text();
  const app = await authenticateClient(req, raw);
  if (!app) return reply({ error: "Unauthorized" }, 401);

  const idemKey = req.headers.get("idempotency-key")?.trim() ?? "";
  if (!idemKey || idemKey.length > 100) return reply({ error: "Idempotency-Key header required (max 100 chars)" }, 400);

  let parsed: z.infer<typeof schema>;
  try {
    const r = schema.safeParse(JSON.parse(raw));
    if (!r.success) return reply({ error: r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") }, 400);
    parsed = r.data;
  } catch {
    return reply({ error: "Bad JSON" }, 400);
  }

  const { externalOrgId } = await ctx.params;
  // Scoped by the authenticated client app: one client can never reach another client's tenants.
  const conn = await db.connection.findFirst({ where: { tenant: { clientAppId: app.id, externalOrgId } } });
  if (!conn) return reply({ error: "No WhatsApp connection for this organisation", code: "NOT_FOUND" }, 404);
  if (conn.status !== "CONNECTED" || !conn.tokenEnc) return reply({ error: `WhatsApp is not connected (${conn.status})`, code: "NOT_CONNECTED" }, 409);

  const bodyHash = sha256Hex(raw);
  const key = { clientAppId_idemKey: { clientAppId: app.id, idemKey } };
  const prior = await db.sendRecord.findUnique({ where: key });
  if (prior) {
    if (prior.bodyHash !== bodyHash) return reply({ error: "Idempotency-Key was already used with a different message", code: "IDEMPOTENCY_MISMATCH" }, 422);
    if (prior.status !== "DONE") return reply({ error: "The same message is still being sent", code: "IN_PROGRESS" }, 409);
    return reply(prior.response, prior.httpStatus ?? 200);
  }
  try {
    await db.sendRecord.create({ data: { clientAppId: app.id, idemKey, bodyHash } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return reply({ error: "The same message is still being sent", code: "IN_PROGRESS" }, 409);
    throw e;
  }

  let status: number;
  let body: Record<string, unknown>;
  try {
    const r = await graph<{ messages?: { id: string }[] }>("POST", `${conn.phoneNumberId}/messages`, decrypt(conn.tokenEnc), {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      ...parsed,
    });
    const providerId = r.data.messages?.[0]?.id;
    if (r.ok && providerId) {
      [status, body] = [200, { providerId }];
    } else {
      const code = r.data.error?.code;
      const error = r.data.error?.message ?? `Meta answered HTTP ${r.status}`;
      [status, body] = [422, { error, code: code ?? r.status }];
      if (isTokenError(code)) await markTokenInvalid(conn.id, error);
    }
  } catch (e) {
    // Timeout or network error: Meta may or may not have sent it, so the key is finalised (a retry can't duplicate).
    [status, body] = [502, { error: `Could not reach Meta: ${e instanceof Error ? e.message : "network error"}`, code: "UPSTREAM" }];
    log("warn", "meta send failed", { externalOrgId, error: body.error });
  }

  await db.sendRecord.update({ where: key, data: { status: "DONE", httpStatus: status, response: body as Prisma.InputJsonValue } });
  return reply(body, status);
}
