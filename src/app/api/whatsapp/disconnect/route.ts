import { route } from "@/lib/api";
import { disconnect } from "@/lib/wasi";

/** Cancels this organisation's Wasi key and forgets it. `revoked: false` = Wasi couldn't confirm: disconnect in Wasi too. */
export const POST = route("settings:manage", async ({ session }) => ({ ok: true, ...(await disconnect(session.orgId, session.userId)) }));
