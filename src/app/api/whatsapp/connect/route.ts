import { route } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import { startConnect, wasiConnectConfigured } from "@/lib/wasi";

/** Starts "Connect WhatsApp": returns the Wasi page the browser opens in a popup. */
export const POST = route("settings:manage", async ({ session }) => {
  if (!wasiConnectConfigured()) throw new ApiError(503, "WhatsApp connection isn't configured on this server yet. Ask your administrator.");
  return { url: await startConnect(session.orgId, session.userId) };
});
