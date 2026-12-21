# F3: CRM connection

## Purpose
Show the WASI connection inside the CRM: a Connect button, the live status, and events arriving securely.

## Architecture
- **Environment variables** (CRM): `WASI_URL`, `WASI_API_KEY` and `WASI_SIGNING_SECRET`.
- **`src/lib/wasi.ts`:** `wasiPost(path, body, headers)`, which signs requests as F1 describes and has a 15-second timeout, plus `verifyWasiEvent(raw, headers)`.
- **Schema migration on `Organization`:**
  - Add `waProvider` (`NONE`|`WASI`), `waDisplayPhone`, `waVerifiedName`, `waStatus`, `waQuality` and `waConnectedAt`.
  - Keep `waPhoneNumberId` and `waBusinessId`, which WASI events fill. Legacy direct mode = `NONE` with a saved token.
  - **`isWhatsAppConnected(org)`** in `src/lib/wa-connection.ts` replaces the four separate copies of that check.
- **`POST /api/whatsapp/connect` and `/disconnect`** (`settings:manage`): built with F2 (they need Embedded Signup). Until then, the test number is connected with WASI's `connect:test` script.
- **`POST /api/webhooks/wasi`** (under the middleware's public `/api/webhooks` prefix):
  - Checks the signature and timestamp; the body's `id` must match `X-Wasi-Event-Id`.
  - De-duplicates with the `ProcessedWasiEvent` table. The id is recorded **after** processing, so if processing fails WASI's redelivery is processed. Ids older than 7 days are purged by `/api/cron/run`.
  - `connection.created|updated` sets `waProvider=WASI`, the status fields and the IDs, and wipes any legacy token. `connection.removed` sets `NONE` and `DISCONNECTED`.
  - `message.received|status` go to `processWaChange` in `src/lib/whatsapp-inbound.ts`, the code moved unchanged from the legacy webhook. Added check: a receipt only updates a message of the same organisation.
  - Owner notifications are deferred to F7.
- **Settings → Integrations UI:**
  - The Connect WhatsApp button, then a status card: number, verified name, quality, connected since, and Disconnect.
  - The legacy manual form stays behind an "Advanced (legacy)" toggle for Zeedra's own number until App Review passes.

## Impact map
- `prisma/schema.prisma` and a migration (Organization fields, ProcessedEvent).
- `src/app/api/settings/route.ts`: the `whatsapp` section of the GET response, and PATCH keeps legacy support.
- `src/components/settings/settings-panels.tsx`: the integration panel.
- The `connected` checks in `whatsapp/page.tsx`, `nurture/page.tsx`, `nurture/flows/[id]/page.tsx` and `platform/[orgId]/page.tsx` move to one helper, `isWhatsAppConnected(org)`.
- `src/lib/rbac.ts`: no change (`settings:manage` already exists).
- Tests: `tests/wasi-connection.test.ts`.

## Edge cases and failure modes
- **WASI unreachable:** Connect returns 502 "WhatsApp service unavailable" and nothing changes.
- **Events:** a bad signature or stale timestamp gets 401; a duplicate event id gets 200 without reprocessing; an unknown org id gets 200 and a log entry.
- **`connection.removed` arrives while messages are being sent:** sends fail softly with "WhatsApp disconnected" and the message is saved as `FAILED`, not lost silently.
- **A Telecaller or Field Sales user calls connect or disconnect:** 403.
- **Tenant is on the legacy mode and connects through WASI:** WASI wins; the legacy token is wiped.

## Acceptance criteria
- AC1: Connect (admin) returns the WASI URL; Connect (telecaller) returns 403.
- AC2: A signed `connection.created` sets `waProvider=WASI`, the status fields and the phone number id; replaying the same event id has no further effect.
- AC3: An unsigned, wrongly signed or stale event gets 401 and the DB is unchanged.
- AC4: Disconnect calls WASI, clears the fields, and writes an audit entry.
- AC5: The Settings card shows the number, name and quality; the inbox and nurture show "connected".
