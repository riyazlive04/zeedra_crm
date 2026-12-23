# M4: Business-level marketing consent (Settings → Integrations)

Status: **approved** (owner, 2026-12-23). Built and tested; release pending.

## Purpose
- Marketing templates to a lead with no recorded opt-in fail with `consent_required` (production 2026-12-23: `sd_welcome_message` to a walk-in lead).
- The business can confirm once that it collects opt-in, but Zeedra-managed accounts can't open Wasi's settings ("Your account is managed in Zeedra"). They need the control in Zeedra.

## Wasi contract (email 2026-12-23, checked against /developers)
- `GET /api/v1/account` → `marketing_consent {confirmed, confirmed_at, statement {version, text}}`.
- `PUT /api/v1/account/marketing-consent {confirmed, confirmed_by, statement_version}` → `{marketing_consent}`. `confirmed_by` always required (max 200); `statement_version` required to confirm.
- Errors: 400 `validation_failed`, 403 `partner_key_required`, 409 `statement_outdated`.
- Contacts who opted out stay blocked. After a withdrawal, unknown contacts get `consent_required` again.

## Conditions from Wasi (all must hold)
1. The statement is shown exactly as returned, never hardcoded.
2. The checkbox starts unticked.
3. Only the business's owner or an admin can confirm or withdraw.
4. Zeedra never confirms on a business's behalf.
5. The real name or email of the person is sent.

## Architecture
- `src/lib/wasi.ts`: `orgMarketingConsent(orgId, change?)` reads, confirms or withdraws, using `wasiRequest` and a zod response check.
- `src/app/api/wasi/marketing-consent/route.ts`: GET and PUT. `confirmed_by` is the user's email read from the DB: never the request, nor the session token (it can hold an old email for 7 days).
- **Nothing is stored in Zeedra** (no migration): Wasi is the only source, so the two can't disagree. Each change goes in `AuditLog` with the user and statement version.
- UI: `marketing-consent-row.tsx`, a "Marketing consent" row in `WhatsAppCard`, shown while connected: Confirmed (date) / Not confirmed, "Enable" (dialog: statement, unticked box, Confirm) and "Withdraw" (asks first).
- `CONSENT_REQUIRED` error text points to Zeedra Settings → Integrations instead of Wasi Settings.

## Permission gaps this must close
- `settings:manage` can be given to other roles, so it is not enough: the route also requires role OWNER or ADMIN.
- "View as" support sessions act as the tenant's user: PUT is refused while `session.imp` is set (conditions 4 and 5).

## Impact map
- `wasi.ts`: `refreshAccount` unchanged (`accountResponse` already passes unknown fields through).
- `whatsapp.ts`: error text only. Sends and per-lead consent (M1–M3) unchanged; a lead switched off in Zeedra stays blocked.
- `settings-panels.tsx`: `WhatsAppCard` only.
- Flows, broadcasts, automations: no code change, but **after confirming, Marketing templates reach leads with no recorded choice, including imported ones.** The dialog says so.

## Edge cases
- Wording changed (409 `statement_outdated`): load the new text, untick the box, ask again. Never retried automatically.
- Wasi unreachable: the row says the status couldn't be loaded; Enable is hidden.
- 401 / 402: existing reconnect / payment handling. 403 `partner_key_required`: ask to reconnect WhatsApp.
- `marketing_consent` missing from the response: treated as unavailable, never as confirmed.
- Two admins at once: the last change wins; the row shows Wasi's returned state.

## Acceptance criteria
1. AC1: the row shows the live state and the exact statement text from Wasi.
2. AC2: the box starts unticked; Confirm is disabled until it is ticked.
3. AC3: confirming sends `confirmed: true`, the user's email and the shown version; the audit log gets an entry.
4. AC4: withdrawing sends `confirmed: false` and is audited.
5. AC5: a non-owner/admin with `settings:manage` gets 403, and Wasi isn't called.
6. AC6: a "View as" session gets 403, and Wasi isn't called.
7. AC7: `statement_outdated` shows the new text with the box unticked.
8. AC8: a Wasi error or a malformed response never shows as Confirmed.
9. AC9: the `consent_required` text names the Zeedra page.
10. AC10: other organisations are never read or changed.
