# F3: CRM connection

## Purpose
Show the WASI connection inside the CRM: a Connect button, the live status, and events arriving securely.

## Architecture
- **Environment variables** (CRM): `WASI_URL`, `WASI_API_KEY` and `WASI_SIGNING_SECRET`.
- **`src/lib/wasi.ts`:** `wasiFetch(path, body)`, which signs requests as F1 describes and has a 15-second timeout, plus `verifyWasiEvent(raw, headers)`.
- **Schema migration on `Organization`:**
  - Add `waProvider` (`NONE`|`WASI`|`LEGACY`), `waDisplayPhone`, `waVerifiedName`, `waStatus`, `waQuality` and `waConnectedAt`.
  - Keep `waPhoneNumberId`; the existing webhook routing needs it during the transition.
  - `waAccessToken` is used only when `LEGACY`.
- **`POST /api/whatsapp/connect`** (`settings:manage`): creates a WASI session and returns the URL. The browser opens it.
- **`POST /api/whatsapp/disconnect`** (`settings:manage`): calls WASI, then clears the fields. Requires an audit entry and a confirm dialog.
- **`POST /api/wasi/events`:**
  - Checks the signature and timestamp, then de-duplicates by `X-Wasi-Event-Id` (new `ProcessedEvent` table, primary key = event id).
  - `connection.created|updated|removed` update the Organization and notify the owner.
  - `message.*`, `template.*` and `account.*` are handled in F4, F5 and F7.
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
