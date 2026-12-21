# F6: Inbound media

## Purpose
Customers send EB-bill photos, documents and voice notes. Today these appear as `[image message]`, and staff can't see them.

## Architecture
- **WASI:**
  - `message.received` events include `media: {id, mime_type, filename?, caption?}`.
  - `GET /v1/tenants/{id}/media/{mediaId}` calls `GET /{mediaId}` (a short-lived URL), then fetches that URL with the tenant's token and streams it through. Nothing is stored on WASI.
- **CRM:**
  - `WhatsAppMessage` gains `mediaId`, `mediaType` and `mediaName` (migration).
  - The body becomes the caption, or `📎 Photo` / `📎 Document: <name>`.
  - `GET /api/whatsapp/media/{messageId}` checks the lead is visible to the user (`leadScope`), then streams from WASI.
  - The thread view shows image thumbnails and download links.

## Impact map
- `prisma/schema.prisma` and a migration.
- `src/lib/whatsapp-inbound.ts` (F4).
- `src/components/whatsapp/thread.tsx`.
- New media route.
- `src/app/api/whatsapp/route.ts` (inbox preview text).

## Edge cases and failure modes
- **Media expired at Meta** (kept for a limited time; confirm the exact period at build time): show "No longer available".
  - Keeping files permanently needs file storage (S3/R2), which is an open question.
- **Size and type:** stream with a 25 MB cap and the content type from Meta. `Content-Disposition: attachment` is used for anything other than images, so an uploaded HTML or SVG file can never run in the CRM's origin.
- **Access:** the user must be able to see the lead; otherwise 404.
- **Unsupported types** (sticker, location, contacts): stored as readable text (location becomes a maps link).

## Acceptance criteria
- AC1: An inbound image event saves `mediaId` and `mediaType`, with the caption or "📎 Photo" as the body.
- AC2: The media route streams for a user who can see the lead and returns 404 for one who can't.
- AC3: Non-image types are served as attachments; files over 25 MB are rejected.
- AC4: Media that has expired returns a clear 410 and the UI shows "No longer available".
