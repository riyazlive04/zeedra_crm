import { route } from "@/lib/api";
import { disconnect } from "@/lib/wasi";

/** Forgets this organisation's Wasi key and secret (the tenant also disconnects Zeedra inside Wasi). */
export const POST = route("settings:manage", async ({ session }) => {
  await disconnect(session.orgId, session.userId);
  return { ok: true };
});
