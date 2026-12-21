import { NextResponse } from "next/server";
import { authenticateClient } from "@/lib/client-auth";

export const dynamic = "force-dynamic";

/** Lets a client app check its WASI_URL, API key and signing secret. */
export async function POST(req: Request) {
  const app = await authenticateClient(req, await req.text());
  if (!app) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ ok: true, clientApp: app.name });
}
