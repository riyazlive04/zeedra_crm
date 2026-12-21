# F7: Account health

## Purpose
Meta limits or blocks numbers with poor quality. Tenants and the platform admin need to see this early, before messages start failing.

## Architecture
- **WASI:**
  - `phone_number_quality_update` and `account_update` (restrictions, bans, `PARTNER_REMOVED`) become `account.health` events carrying `{quality, messagingLimit, restriction?}`.
  - A daily cron refreshes `GET /{phone_id}?fields=quality_rating,messaging_limit_tier,name_status,status` and emits only changes.
- **CRM:**
  - Updates `waQuality`, `waStatus` and the new `waMessagingLimit`.
  - On a downgrade to YELLOW or RED, or a restriction: notifies owners and admins, and shows a banner in the WhatsApp inbox and on the Settings card.
  - The platform admin's org page shows the same fields.

## Impact map
- CRM: Organization migration (one field), `/api/webhooks/wasi`, `settings-panels.tsx`, `components/whatsapp/inbox.tsx`, `app/platform/[orgId]/page.tsx`, and `lib/activity.ts` (notify).
- WASI: webhook handler and cron.

## Edge cases and failure modes
- **The same quality reported repeatedly:** no new notification. Only changes are announced.
- **`TOKEN_INVALID`:** the banner shows "Reconnect WhatsApp" with the Connect button.
- **Restricted account:** sends are blocked at WASI before calling Meta, with a clear error.

## Acceptance criteria
- AC1: A quality downgrade event updates the org and notifies owners and admins exactly once.
- AC2: A restriction event shows the banner and WASI blocks sends.
- AC3: The platform org page shows quality and the messaging limit.
