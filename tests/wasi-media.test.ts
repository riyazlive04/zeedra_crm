import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// W8 wasi-media: build-docs/features/wasi-media.md AC1–AC3. Media contract: build-docs/wasi-answers-2026-12-21.md §3 #6.
const session = { orgId: "", userId: "u1", role: "OWNER" };
vi.mock("@/lib/auth", () => ({ requireApiSession: async () => session }));
// A flow that takes `slowFlowMs` of (fake) clock time before the webhook's file try.
const slow = vi.hoisted(() => ({ ms: 0 }));
vi.mock("@/lib/nurture/engine", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/nurture/engine")>();
  return {
    ...m,
    handleInboundForFlows: (async (...args: Parameters<typeof m.handleInboundForFlows>) => {
      if (slow.ms) vi.setSystemTime(Date.now() + slow.ms);
      return m.handleInboundForFlows(...args);
    }) as typeof m.handleInboundForFlows,
  };
});

import { NextRequest } from "next/server";
import { settleAfter } from "./after-setup";
import { POST as webhook } from "@/app/api/webhooks/wasi/[orgId]/route";
import { GET as mediaRoute } from "@/app/api/whatsapp/media/[id]/route";
import { GET as messagesRoute } from "@/app/api/leads/[id]/messages/route";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { backoffMinutes, downloadMedia, MEDIA_MAX_BYTES, retryPendingMedia } from "@/lib/wasi-media";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const KEY = "wasi_live_TENANT_KEY";
const SECRET = "whsec_tenant_secret";
const PHONE = "919811111111";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
let orgId = "";
let fetchMock: ReturnType<typeof vi.fn>;

type Reply = { status: number; bytes?: Uint8Array; json?: unknown; headers?: Record<string, string>; stream?: () => ReadableStream<Uint8Array> } | Error | "hang";
/** Answers in order (the last one repeats); each call gets a fresh Response. "hang" never answers until the request's signal aborts. */
const stubFetch = (...replies: Reply[]) => {
  let i = 0;
  fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r === "hang") return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    if (r instanceof Error) throw r;
    const body = r.stream ? r.stream() : r.bytes ? new Uint8Array(r.bytes) : r.json !== undefined ? JSON.stringify(r.json) : null;
    return new Response(body, { status: r.status, headers: r.headers });
  });
  vi.stubGlobal("fetch", fetchMock);
};
const call = (n: number) => ({ url: String(fetchMock.mock.calls[n][0]), init: fetchMock.mock.calls[n][1] as RequestInit });
const file = (bytes = JPEG, type = "image/jpeg"): Reply => ({ status: 200, bytes, headers: { "content-type": type, "content-length": String(bytes.byteLength) } });
const wasiError = (status: number, error: string): Reply => ({ status, json: { error } });
/** 1 MB chunks, pulled only when read (highWaterMark 0), so the test can see how much was read. */
const counted = (chunks: number) => {
  const s = { pulls: 0 };
  const stream = () =>
    new ReadableStream<Uint8Array>(
      {
        pull(c) {
          if (s.pulls++ >= chunks) c.close();
          else c.enqueue(new Uint8Array(1024 * 1024));
        },
      },
      { highWaterMark: 0 },
    );
  return { s, stream };
};

const newOrg = async (data: Record<string, unknown> = {}) =>
  (await db.organization.create({ data: { name: "Test Solar", slug: `t-${crypto.randomUUID()}`, apiKey: crypto.randomUUID(), settings: DEFAULT_SETTINGS as object, ...data } })).id;
const connected = (key = KEY, secret = SECRET) => ({ wasiStatus: "connected", wasiApiKeyEnc: seal(key), wasiWebhookSecretEnc: seal(secret) });
const deliver = async (body: unknown, org = orgId, secret = SECRET) => {
  const raw = JSON.stringify(body);
  const sig = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
  // The file is fetched after the answer: settle the after-work, as Vercel would.
  const res = await webhook(new Request(`https://crm.test/api/webhooks/wasi/${org}`, { method: "POST", headers: { "x-wasi-signature-256": sig }, body: raw }), { params: Promise.resolve({ orgId: org }) });
  await settleAfter();
  return res;
};
const received = (messageId: string, media: Record<string, unknown> | null, body: string | null = null, type = "image") => ({
  event: "message.received",
  data: { chat_id: "c1", message_id: messageId, message_type: type, contact: { wa_id: PHONE, name: "Ravi" }, message: { body, ...(media ? { media } : {}), sent_at: "2026-12-21T10:00:00Z" }, waba_id: "w1" },
});
const photo = (caption: string | null = "My EB bill") => ({ kind: "image", mime_type: "image/jpeg", filename: null, caption });
const mediaOf = (providerId: string) => db.whatsAppMedia.findFirstOrThrow({ where: { message: { providerId } } });
const serve = (id: string) => mediaRoute(new NextRequest(`https://crm.test/api/whatsapp/media/${id}`), { params: Promise.resolve({ id }) });
/** Moves every pending row's last attempt back by `minutes` (default: past any backoff). */
const age = (minutes = 7 * 60) => db.whatsAppMedia.updateMany({ where: { status: "pending" }, data: { updatedAt: new Date(Date.now() - minutes * 60_000) } });
const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());

beforeEach(async () => {
  vi.stubEnv("WASI_URL", "https://wasi.test");
  vi.stubEnv("DATA_ENCRYPTION_KEY", crypto.randomBytes(32).toString("base64"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  await db.processedWasiEvent.deleteMany();
  await db.whatsAppMedia.deleteMany();
  await db.whatsAppMessage.deleteMany();
  await db.activity.deleteMany();
  await db.lead.deleteMany();
  await db.user.deleteMany();
  await db.organization.deleteMany();
  Object.assign(session, { userId: "u1", role: "OWNER" });
  orgId = session.orgId = await newOrg(connected());
});
afterEach(() => {
  slow.ms = 0;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("W8 AC1: a photo message stores the file and shows it in the thread; the caption is the text", () => {
  it("W8 AC1: the webhook downloads the file with the tenant key and stores it; the caption is the message text", async () => {
    stubFetch(file());
    expect((await deliver(received("wamid.P1", photo()))).status).toBe(200);
    expect(call(0).url).toBe("https://wasi.test/api/v1/messages/wamid.P1/media");
    expect(call(0).init.method).toBe("GET");
    expect((call(0).init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const msg = await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.P1" } });
    expect(msg.body).toBe("My EB bill");
    const m = await mediaOf("wamid.P1");
    expect(m).toMatchObject({ organizationId: orgId, kind: "image", mimeType: "image/jpeg", status: "stored", size: JPEG.byteLength, attempts: 0 });
    expect(new Uint8Array(m.data!)).toEqual(JPEG);
  });

  it("W8 AC1: without a caption the text stays the placeholder", async () => {
    stubFetch(file());
    await deliver(received("wamid.P2", photo(null)));
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.P2" } })).body).toBe("[image message]");
  });

  it("W8 AC1: the thread lists the file's details (never its bytes) and the media route serves the photo inline", async () => {
    stubFetch(file());
    await deliver(received("wamid.P3", photo()));
    const lead = await db.lead.findFirstOrThrow({ where: { organizationId: orgId } });
    const res = await messagesRoute(new NextRequest(`https://crm.test/api/leads/${lead.id}/messages`), { params: Promise.resolve({ id: lead.id }) });
    const [msg] = (await res.json()) as { body: string; media: Record<string, unknown> }[];
    expect(msg.body).toBe("My EB bill");
    expect(msg.media).toEqual({ id: expect.any(String), kind: "image", mimeType: "image/jpeg", filename: null, status: "stored", attempts: 0 });

    const served = await serve(msg.media.id as string);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(served.headers.get("content-disposition")).toBe("inline");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(served.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(await bytesOf(served)).toEqual(JPEG);
  });

  it("W8 AC1: text/html posing as a document (and an SVG 'image') is served as an attachment with a safe file name, never inline", async () => {
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    stubFetch(file(html, "text/html"));
    await deliver(received("wamid.D1", { kind: "document", mime_type: "text/html", filename: '../bill "final".html', caption: null }, null, "document"));
    const doc = await serve((await mediaOf("wamid.D1")).id);
    expect(doc.status).toBe(200);
    expect(doc.headers.get("content-type")).toBe("application/octet-stream");
    expect(doc.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''_bill%20_final_.html");
    expect(doc.headers.get("x-content-type-options")).toBe("nosniff");
    expect(doc.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    stubFetch(file(html, "image/svg+xml"));
    await deliver(received("wamid.S1", { kind: "image", mime_type: "image/svg+xml", filename: null, caption: null }));
    const svg = await serve((await mediaOf("wamid.S1")).id);
    expect(svg.headers.get("content-type")).toBe("application/octet-stream");
    expect(svg.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''whatsapp-image");
  });

  it("W8 AC1: a malformed media object keeps the message with its placeholder and records no file", async () => {
    stubFetch(file());
    expect((await deliver(received("wamid.BAD", { mime_type: "image/jpeg" }))).status).toBe(200);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.BAD" } })).body).toBe("[image message]");
    expect(await db.whatsAppMedia.count()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("W8 AC1: redelivering the webhook stores one message and one file, and downloads once", async () => {
    stubFetch(file());
    await deliver(received("wamid.R1", photo()));
    expect((await deliver(received("wamid.R1", photo()))).status).toBe(200);
    expect(await db.whatsAppMessage.count()).toBe(1);
    expect(await db.whatsAppMedia.count()).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("W8 AC1: over 10 MB by Content-Length → too_large without reading the body", async () => {
    const { s, stream } = counted(20);
    stubFetch({ status: 200, stream, headers: { "content-type": "video/mp4", "content-length": String(MEDIA_MAX_BYTES + 1) } });
    await deliver(received("wamid.BIG1", { kind: "video", mime_type: "video/mp4", filename: null, caption: null }, null, "video"));
    expect(await mediaOf("wamid.BIG1")).toMatchObject({ status: "too_large", size: MEDIA_MAX_BYTES + 1, data: null });
    expect(s.pulls).toBe(0);
  });

  it("W8 AC1: over 10 MB without Content-Length → the stream is cut off past the cap → too_large", async () => {
    const { s, stream } = counted(20);
    stubFetch({ status: 200, stream });
    await deliver(received("wamid.BIG2", { kind: "video", mime_type: "video/mp4", filename: null, caption: null }, null, "video"));
    expect(await mediaOf("wamid.BIG2")).toMatchObject({ status: "too_large", size: null, data: null });
    expect(s.pulls).toBeLessThanOrEqual(12); // stopped just past 10 MB, not all 20
  });

  it("W8 AC1: Content-Length under the cap but the stream runs past 10 MB → cut off past the cap → too_large", async () => {
    const { s, stream } = counted(20);
    stubFetch({ status: 200, stream, headers: { "content-length": "1000" } });
    await deliver(received("wamid.LIE", { kind: "video", mime_type: "video/mp4", filename: null, caption: null }, null, "video"));
    expect(await mediaOf("wamid.LIE")).toMatchObject({ status: "too_large", data: null });
    expect(s.pulls).toBeLessThanOrEqual(12);
  });

  it("W8 AC1: a too_large file is streamed from Wasi on demand with the tenant key, as an attachment", async () => {
    stubFetch({ status: 200, stream: counted(20).stream, headers: { "content-length": String(MEDIA_MAX_BYTES * 2) } });
    await deliver(received("wamid.BIG3", { kind: "video", mime_type: "video/mp4", filename: "roof.mp4", caption: null }, null, "video"));
    const id = (await mediaOf("wamid.BIG3")).id;
    const small = new Uint8Array([1, 2, 3, 4, 5]);
    stubFetch(file(small, "video/mp4"));
    const res = await serve(id);
    expect(res.status).toBe(200);
    expect(call(0).url).toBe("https://wasi.test/api/v1/messages/wamid.BIG3/media");
    expect((call(0).init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''roof.mp4");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await bytesOf(res)).toEqual(small);
    expect((await db.whatsAppMedia.findUniqueOrThrow({ where: { id } })).data).toBeNull(); // never copied
  });

  it("W8 AC1: streaming a too_large file: Wasi 410 → the row becomes expired and the route answers 410; 502 → 502", async () => {
    stubFetch({ status: 200, stream: counted(20).stream, headers: { "content-length": String(MEDIA_MAX_BYTES * 2) } });
    await deliver(received("wamid.BIG4", { kind: "video", mime_type: "video/mp4", filename: null, caption: null }, null, "video"));
    const id = (await mediaOf("wamid.BIG4")).id;
    stubFetch(wasiError(502, "media_download_failed"));
    expect((await serve(id)).status).toBe(502);
    expect(await mediaOf("wamid.BIG4")).toMatchObject({ status: "too_large" });
    stubFetch(wasiError(410, "media_expired"));
    expect((await serve(id)).status).toBe(410);
    expect(await mediaOf("wamid.BIG4")).toMatchObject({ status: "expired" });
  });
});

describe("W8 AC2: a download failure keeps the message and is retried later; an expired file is marked and retries stop", () => {
  it("W8 AC2: 502 media_download_failed → webhook 200, message kept, file pending; the cron retry stores it", async () => {
    stubFetch(wasiError(502, "media_download_failed"));
    expect((await deliver(received("wamid.F1", photo()))).status).toBe(200);
    expect((await db.whatsAppMessage.findUniqueOrThrow({ where: { providerId: "wamid.F1" } })).body).toBe("My EB bill");
    expect(await mediaOf("wamid.F1")).toMatchObject({ status: "pending", attempts: 1, lastError: "http_502" });

    stubFetch(file());
    await age();
    expect(await retryPendingMedia()).toMatchObject({ wasiMediaDue: 1, wasiMediaStored: 1, wasiMediaErrors: 0 });
    expect(await mediaOf("wamid.F1")).toMatchObject({ status: "stored", size: JPEG.byteLength, lastError: null });
    expect(await retryPendingMedia()).toMatchObject({ wasiMediaDue: 0 });
  });

  it("W8 AC2: 410 media_expired → expired, and the cron never asks again; the route answers 410", async () => {
    stubFetch(wasiError(410, "media_expired"));
    await deliver(received("wamid.E1", photo()));
    const m = await mediaOf("wamid.E1");
    expect(m).toMatchObject({ status: "expired", lastError: "media_expired" });
    await retryPendingMedia();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await serve(m.id)).status).toBe(410);
  });

  it("W8 AC2: a slow download doesn't fail the webhook: answered 200 within ~5 s, file left pending", async () => {
    stubFetch("hang");
    const started = Date.now();
    const res = await deliver(received("wamid.SLOW", photo()));
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(8_000); // Wasi waits 10 s
    expect(await db.whatsAppMessage.count({ where: { providerId: "wamid.SLOW" } })).toBe(1);
    expect(await mediaOf("wamid.SLOW")).toMatchObject({ status: "pending", attempts: 1, lastError: "TimeoutError" });
    expect((await serve((await mediaOf("wamid.SLOW")).id)).status).toBe(404); // nothing to serve yet
  }, 15_000);

  // wasi-webhook-fast-ack replaced "budgeted from arrival": the try now runs after the answer, so a slow flow no longer starves it.
  it("W8 AC2: the file try runs after the answer, so a 7.5 s flow before it still leaves time to store the file", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    slow.ms = 7_500;
    stubFetch(file());
    expect((await deliver(received("wamid.LATE", photo()))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await mediaOf("wamid.LATE")).toMatchObject({ status: "stored" });
  });

  it("W8 AC2: retries back off (1, 2, 4 … 360 min) and never stop before the 30 days: no fetch inside the window, a fetch after it", async () => {
    expect([0, 1, 5, 8, 9, 20].map(backoffMinutes)).toEqual([1, 2, 32, 256, 360, 360]);
    stubFetch(new TypeError("fetch failed"));
    await deliver(received("wamid.N1", photo()));
    expect(await mediaOf("wamid.N1")).toMatchObject({ status: "pending", attempts: 1, lastError: "TypeError" });
    expect(await retryPendingMedia()).toMatchObject({ wasiMediaDue: 0 }); // tried a moment ago
    expect(fetchMock).toHaveBeenCalledTimes(1);

    stubFetch(wasiError(404, "media_not_found"));
    await db.whatsAppMedia.updateMany({ data: { attempts: 15 } });
    await age(350); // inside the 360 min window
    await retryPendingMedia();
    expect(fetchMock).not.toHaveBeenCalled();
    await age(361);
    expect(await retryPendingMedia()).toMatchObject({ wasiMediaDue: 1, wasiMediaStored: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await mediaOf("wamid.N1")).toMatchObject({ status: "pending", attempts: 16, lastError: "http_404" });
  });

  it("W8 AC2: a late failing attempt never overwrites a file another attempt already stored", async () => {
    stubFetch(wasiError(502, "media_download_failed"));
    await deliver(received("wamid.RACE", photo()));
    const id = (await mediaOf("wamid.RACE")).id;
    // While this attempt waits on Wasi, an overlapping one stores the file.
    fetchMock = vi.fn(async () => {
      await db.whatsAppMedia.update({ where: { id }, data: { status: "stored", data: new Uint8Array(JPEG), size: JPEG.byteLength } });
      return new Response(JSON.stringify({ error: "media_download_failed" }), { status: 502 });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await downloadMedia(id, 1_000)).toBe("skipped");
    expect(await mediaOf("wamid.RACE")).toMatchObject({ status: "stored", attempts: 1, size: JPEG.byteLength });
  });

  it("W8 AC2: an unreadable tenant key → the org needs reconnecting, the row stays pending, nothing is fetched", async () => {
    await db.organization.update({ where: { id: orgId }, data: { wasiApiKeyEnc: "not-a-sealed-key" } });
    stubFetch(file());
    expect((await deliver(received("wamid.K1", photo()))).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).wasiStatus).toBe("reconnect_needed");
    expect(await mediaOf("wamid.K1")).toMatchObject({ status: "pending", attempts: 0, lastError: "no_key" });
  });

  it("W8 AC2: 401/402 flip the org's status without spending attempts; other orgs still get their files", async () => {
    const otherKey = "wasi_live_OTHER";
    const other = await newOrg(connected(otherKey, "whsec_other"));
    stubFetch(wasiError(502, "media_download_failed"));
    await deliver(received("wamid.A1", photo()));
    await deliver(received("wamid.B1", photo()), other, "whsec_other");

    fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
      (init.headers as Record<string, string>).authorization === `Bearer ${KEY}` ? new Response(JSON.stringify({ error: "payment_required" }), { status: 402 }) : new Response(new Uint8Array(JPEG), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await age();
    expect(await retryPendingMedia()).toMatchObject({ wasiMediaDue: 2, wasiMediaStored: 1 });
    expect((await db.organization.findUniqueOrThrow({ where: { id: orgId } })).wasiStatus).toBe("payment_needed");
    expect(await mediaOf("wamid.A1")).toMatchObject({ status: "pending", attempts: 1, lastError: "http_402" });
    expect(await mediaOf("wamid.B1")).toMatchObject({ status: "stored" });

    // While payment is needed the cron leaves the org alone; once connected again it resumes.
    const before = fetchMock.mock.calls.length;
    await retryPendingMedia();
    expect(fetchMock.mock.calls.length).toBe(before);
    await db.organization.update({ where: { id: orgId }, data: { wasiStatus: "connected" } });
    stubFetch(file());
    await age();
    await retryPendingMedia();
    expect(await mediaOf("wamid.A1")).toMatchObject({ status: "stored" });
  });

  it("W8 AC2: a file still pending after 30 days is marked expired", async () => {
    stubFetch(wasiError(502, "media_download_failed"));
    await deliver(received("wamid.OLD", photo()));
    await db.whatsAppMedia.updateMany({ data: { createdAt: new Date(Date.now() - 31 * 24 * 3600_000) } });
    const calls = fetchMock.mock.calls.length;
    await retryPendingMedia();
    expect(await mediaOf("wamid.OLD")).toMatchObject({ status: "expired" });
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("W8 AC2: under 10 s before the cron deadline the file is deferred, not tried with a shrunken timeout", async () => {
    stubFetch(wasiError(502, "media_download_failed"));
    await deliver(received("wamid.DL", photo()));
    stubFetch(file());
    await age();
    expect(await retryPendingMedia(Date.now() + 9_000)).toMatchObject({ wasiMediaDue: 1, wasiMediaDeferred: 1, wasiMediaStored: 0 });
    expect(await mediaOf("wamid.DL")).toMatchObject({ attempts: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("W8 AC3: a user of another org, or outside the lead's scope, gets 404 for the file", () => {
  let mediaId = "";
  beforeEach(async () => {
    stubFetch(file());
    await deliver(received("wamid.X1", photo()));
    mediaId = (await mediaOf("wamid.X1")).id;
  });

  it("W8 AC3: another org's user → 404", async () => {
    session.orgId = await newOrg();
    const res = await serve(mediaId);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).not.toBe("image/jpeg");
  });

  it("W8 AC3: a field-sales user the lead isn't assigned to → 404; once assigned → 200", async () => {
    const u = await db.user.create({ data: { organizationId: orgId, name: "Field", email: `f-${crypto.randomUUID()}@t.test`, passwordHash: "x", role: "FIELD_SALES" } });
    Object.assign(session, { userId: u.id, role: "FIELD_SALES" });
    expect((await serve(mediaId)).status).toBe(404);
    await db.lead.updateMany({ where: { organizationId: orgId }, data: { assignedToId: u.id } });
    expect((await serve(mediaId)).status).toBe(200);
  });

  it("W8 AC3: an unknown id → 404", async () => {
    expect((await serve("nope")).status).toBe(404);
  });
});
