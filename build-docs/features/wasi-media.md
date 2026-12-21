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
