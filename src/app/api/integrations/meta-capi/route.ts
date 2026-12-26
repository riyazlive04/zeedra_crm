import { z } from "zod";
import { parseBody, route } from "@/lib/api";
import { connectCapi, disconnectCapi, testCapi } from "@/lib/meta-capi";

/** Settings → Integrations → Send lead results to Facebook (Meta Conversions API). */
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("connect"),
    datasetId: z.string().trim().regex(/^\d{10,20}$/, "The dataset ID is a number, about 15 digits long"),
    token: z.string().trim().regex(/^[A-Za-z0-9_-]{50,1000}$/, "That doesn't look like a Facebook access token"),
  }),
  z.object({ action: z.literal("test"), testCode: z.string().trim().regex(/^[A-Za-z0-9]{3,40}$/, "Copy the code from Events Manager → Test events, for example TEST12345") }),
  z.object({ action: z.literal("disconnect") }),
]);

export const POST = route("settings:manage", async ({ req, session }) => {
  const body = await parseBody(req, schema);
  if (body.action === "connect") await connectCapi(session.orgId, session.userId, body.datasetId, body.token);
  else if (body.action === "test") await testCapi(session.orgId, body.testCode);
  else await disconnectCapi(session.orgId, session.userId);
  return { ok: true };
});
