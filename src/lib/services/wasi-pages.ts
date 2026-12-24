import "server-only";
import { z } from "zod";
import { ApiError } from "../errors";
import { flagAccount, statusFromHttp, wasiRequest, WasiKeyError, WASI_UNREACHABLE } from "../wasi";

// L2 (build-docs/features/facebook-pages-past-leads.md): the tenant's connected Facebook Pages live at Wasi, which
// holds their tokens. Zeedra reads the list and asks Wasi to pull a Page's past leads; importWasiLeads brings them in.

const count = z.number().int().nonnegative().catch(0);
const page = z.object({
  page_id: z.string().min(1),
  name: z.string().nullish(),
  enabled: z.boolean(),
  subscribed: z.boolean(),
  last_error: z.string().nullish(),
  import: z.object({ status: z.enum(["running", "done", "failed"]), imported: count, skipped: count, error: z.string().nullish(), updated_at: z.string().nullish() }).nullish(),
});
const pageList = z.object({ pages: z.array(page) });

export interface ConnectedPage {
  pageId: string;
  name: string | null;
  state: "connected" | "reconnect" | "paused";
  error: string | null;
  pull: { status: "running" | "done" | "failed"; imported: number; error: string | null; at: string | null } | null;
}

/** Calls Wasi; a cancelled key, unpaid plan, disabled feature or outage becomes a message for the tenant. */
async function call(orgId: string, method: "GET" | "POST", path: string) {
  let r: Awaited<ReturnType<typeof wasiRequest>>;
  try {
    r = await wasiRequest(orgId, method, path);
  } catch (e) {
    if (e instanceof WasiKeyError) throw await flagAccount(orgId, "reconnect_needed");
    console.error("[wasi] facebook pages unreachable", orgId, e instanceof Error ? e.name : "error");
    throw new ApiError(502, WASI_UNREACHABLE);
  }
  const flagged = statusFromHttp(r.status);
  if (flagged) throw await flagAccount(orgId, flagged);
  if (r.status === 403) throw new ApiError(403, "Facebook leads aren't switched on for this account yet. Contact support.");
  return r;
}

export async function connectedPages(orgId: string): Promise<ConnectedPage[]> {
  const r = await call(orgId, "GET", "/api/v1/pages");
  const list = pageList.safeParse(r.data);
  if (!r.ok || !list.success) {
    // Never read as "no Pages": the card must not say "Not connected" when it couldn't check.
    console.error("[wasi] facebook pages failed", orgId, r.status);
    throw new ApiError(502, WASI_UNREACHABLE);
  }
  return list.data.pages.map((p) => ({
    pageId: p.page_id,
    name: p.name?.trim() || null,
    state: !p.subscribed ? "reconnect" : p.enabled ? "connected" : "paused",
    error: p.last_error ?? null,
    pull: p.import ? { status: p.import.status, imported: p.import.imported, error: p.import.error ?? null, at: p.import.updated_at ?? null } : null,
  }));
}

/** Asks Wasi to pull a Page's past leads in the background. Already running is fine: the card just follows it. */
export async function pullPastLeads(orgId: string, pageId: string) {
  const r = await call(orgId, "POST", `/api/v1/pages/${encodeURIComponent(pageId)}/import-leads`);
  const code = (r.data as { error?: { code?: unknown } } | null)?.error?.code;
  if (r.ok || code === "import_running") return;
  if (code === "page_not_found") throw new ApiError(404, "This Page is no longer connected. Connect it again.");
  console.error("[wasi] past leads pull failed", orgId, r.status);
  throw new ApiError(502, WASI_UNREACHABLE);
}
