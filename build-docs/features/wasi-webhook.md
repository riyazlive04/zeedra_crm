# W3: Per-tenant Wasi webhook

## Purpose
Customer replies, delivery ticks, template decisions and account news reach the right tenant in Zeedra, reliably and only when genuine (handover §7).

## Architecture
- **`POST /api/webhooks/wasi/[orgId]`** (under the public `/api/webhooks` prefix):
  1. Read the raw body and load the org; an unknown org or one with no stored secret gets 404.
  2. `x-wasi-signature-256` must equal `sha256=` + HMAC-SHA256(org's webhook secret, raw body), compared in constant time; otherwise 401.
  3. De-duplicate with `ProcessedWasiEvent`: `event:message_id` (plus `:status` for status events), or `event:lead id`.
  4. **Process, then answer 200** (user decision 2026-12-21; it fits Wasi's 10 s limit). A failure answers 500 so Wasi retries; the event id is recorded only after success.
- **Events:**
  - `message.received` → mapped to the Meta-shaped value that `processWaChange` already handles: `wa_id`, name, `message_id`, `message_type`, body, and the tapped button title or id.
  - `message.status` → the same pipeline. `message_id` is the wamid stored as `providerId` in W4.
  - `message_template_status_update` → W5.
  - `account_update` → stored on the org and shown in Settings and the inbox (not acted on, per handover).
  - `lead.received` → W6.
  - Unknown events → 200 and a log entry.

## Impact map
- The new route.
- `src/lib/whatsapp-inbound.ts`: a new mapper `fromWasi(data)` feeds the existing `processWaChange` unchanged.
- `ProcessedWasiEvent` (kept, purged by `/api/cron/run`).
- The org's account-update fields (W2 migration).
- The legacy `/api/webhooks/whatsapp` is removed in W4 together with paste-a-token mode.

## Edge cases and failure modes
- **Replay** (no timestamp in Wasi's signature): de-duplication makes repeated messages, statuses and leads harmless, and statuses never downgrade.
- **Out of order:** a status can arrive before Zeedra has stored the send; it's ignored, and the next status catches up. Ranks never go backwards.
- **Interactive replies:** the button title is used as the reply text so nurture keyword and branch rules keep working; the id is a fallback.
- **Media messages:** stored with Wasi's placeholder body (`[image]`) until Wasi offers media download.
- **A tenant that reconnected:** the new secret is in use and the old one fails with 401, which is correct.

## Acceptance criteria
- AC1: Valid signature → `message.received` creates or matches the lead and stores the message; replaying it changes nothing.
- AC2: Missing or wrong signature → 401; unknown org → 404; nothing stored.
- AC3: `message.status` updates by wamid, never downgrades, and never touches another org's message.
- AC4: A processing failure → 500 and the event is not recorded, so a redelivery is processed.
- AC5: `account_update` is stored and shown; unknown events → 200.
