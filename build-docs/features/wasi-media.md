# W8: Customer photos, voice notes and documents

## Purpose
Customers send EB bills, roof photos and voice notes. Today Zeedra stores "[image message]". Wasi now returns the file at `GET /api/v1/messages/{message_id}/media` (tenant key). WhatsApp keeps files for about 30 days, and Wasi says to download them when the webhook arrives.

## Architecture (storage option to be chosen)
- `message.received` with `data.message.media = {kind, mime_type, filename, caption}` → store the message with the caption as body and a media record. Then download the file and keep it.
- The download runs in the webhook before answering 200, since processing comes first (10 s budget). On 502 `media_download_failed`, the message is kept and marked "file not downloaded". The cron retries until the file is 30 days old (then 410 `media_expired`).
- The inbox thread shows images inline and other files as download links, through an authenticated Zeedra route scoped to the org.
- **Storage options:**
  - (a) A Postgres `Bytes` column, size-capped (e.g. 10 MB): no new service, but the database grows.
  - (b) Vercel Blob or S3: a new dependency and token, and the database stays small.
  - (c) No copy: fetch from Wasi on demand. Files expire after about 30 days.

## Edge cases
- **Big videos:** over the cap → link only (on demand), not stored.
- **MIME type:** never trusted for rendering. Images are shown only for image/jpeg, image/png and image/webp. Everything else is a download with `Content-Disposition: attachment`.
- **Access:** the media route checks the org and the lead scope, like the thread.

## Acceptance criteria
- AC1: A photo message stores the file and shows it in the thread; the caption is the text.
- AC2: A download failure keeps the message and is retried later; an expired file is marked, and the retries stop.
- AC3: A user of another org gets 404 for the file.

## As built (2026-12-21)
- Storage: option (a), the user's choice: Postgres `Bytes`, 10 MB cap. Separate model `WhatsAppMedia` (1:1 with `WhatsAppMessage`, cascade), so message lists stay light. Status: `pending | stored | too_large | expired | failed`. Migration `20261221070000_wasi_media`.
- Inbound: `fromWasi` parses `message.media` on its own; a malformed one keeps the message with its placeholder and no file. Text = body, else the tapped button, else the caption, else `[<type> message]`. The media row is created in the same nested write as the message, so a redelivery can't leave a message without it.
- Webhook: after `processWaChange`, one download try with a 5 s timeout (Wasi waits 10 s). It never fails the webhook; whatever goes wrong leaves the row `pending`.
- Download (`lib/wasi-media.ts`): Content-Length over 10 MB → `too_large` without reading; no Content-Length → the stream is read with a 10 MB cap and cut off past it. 410 → `expired`. 404 / 502 / 429 / 5xx / network / timeout → `pending`, `attempts + 1`; at 10 attempts → `failed`. 401/402 → the org's `wasiStatus` flips; the row stays pending without spending an attempt.
- `wasiRequest` now wraps a new `wasiFetch` (raw Response, configurable timeout), which the file download uses.
- Cron: `retryPendingMedia` runs after the lead import with the same 200 s deadline. Only orgs whose status is `connected`; the oldest 200 rows; up to 30 s per file. An org that answers 401/402 is skipped for the rest of the run. Rows still pending after 30 days → `expired`.
- `GET /api/whatsapp/media/[id]`: `whatsapp:send`, the session's org and `leadScope`, else 404. `stored` → bytes; `too_large` → streamed from Wasi with the tenant key (never copied); `expired` → 410; `pending`/`failed` → 404. Only JPEG/PNG/WebP are served inline with their own type; everything else is `application/octet-stream` + `attachment; filename*=UTF-8''…` (sanitised name, else `whatsapp-<kind>`). Always `nosniff`, `private, max-age=3600`, `default-src 'none'; sandbox`.
- Thread: messages carry `media {id, kind, mimeType, filename, status}` (never the bytes), from both the messages API and the lead page. Images: lazy `<img>` in a focusable link, alt = caption or "Photo from customer". Other files: a "Download <kind>: <name>" link with an icon. Pending → "Downloading…", expired → "File not available any more", failed → "File could not be downloaded". A user without `whatsapp:send` (lead page) sees a label with no link.
- Not unit-tested: the thread rendering (no DOM test setup).
