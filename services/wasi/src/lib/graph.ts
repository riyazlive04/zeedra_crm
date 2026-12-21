const base = () => `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v23.0"}`;

export interface GraphResult<T> {
  ok: boolean;
  status: number;
  data: T & { error?: { message?: string; code?: number } };
}

/** Calls Meta's Graph API with a tenant token. Network failures throw; HTTP errors come back as ok=false. */
export async function graph<T = Record<string, unknown>>(method: "GET" | "POST" | "DELETE", path: string, token: string, body?: unknown): Promise<GraphResult<T>> {
  const res = await fetch(`${base()}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as GraphResult<T>["data"];
  return { ok: res.ok, status: res.status, data };
}

/** Meta error 190 = the access token is invalid or expired. */
export const isTokenError = (code?: number) => code === 190;
