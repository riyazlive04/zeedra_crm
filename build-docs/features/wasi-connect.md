# W2: Connect WhatsApp

## Purpose
A tenant owner or admin connects their WhatsApp number to Zeedra without leaving it, and Zeedra stores that tenant's Wasi credentials safely (handover §4–5).

## Architecture
- **`POST /api/whatsapp/connect`** (`settings:manage`):
  - Creates a random 32-byte `state` and stores its sha256 in a new `WasiConnectState` table (orgId, userId, expiresAt = 15 min, single use).
  - Returns the Wasi URL: `/marketing/signup.html?partner=…&redirect_uri=WASI_REDIRECT_URI&state=…`.
- **Settings button:** opens that URL in a **popup**, so the Zeedra tab stays put. The handover's flow runs inside the popup.
- **`GET /api/wasi/callback`** (the registered `redirect_uri`; public in middleware, protected by `state`):
  - Looks up the `state` hash. It must exist, be unexpired and unused; it's then deleted.
  - `error=access_denied` means "not connected".
  - Otherwise it exchanges the code on the server: `POST /api/partner/token` with the partner secret, the code, `redirect_uri` and `webhook_url = {APP_URL}/api/webhooks/wasi/{orgId}`.
  - It stores `wasiClientId`, `wasiApiKey` and `wasiWebhookSecret` (encrypted with `secret-box`), plus the number, display name, quality, `wasiConnectedAt` and `wasiStatus = connected`.
  - It renders a tiny page that tells the opener window and closes, and also works as a plain page if no opener exists.
- **Disconnect** (`settings:manage`, confirm dialog, audit): deletes the stored key and secret and tells the tenant to disconnect in Wasi too (handover §9). This becomes one call when Wasi offers a revoke endpoint.
- **Status refresh:** `GET /api/v1/account` when Settings opens. A 401 sets `reconnect_needed`; a 402 sets `payment_needed`.
- **Schema:** rework the unapplied migration `20261221020000_wasi_connection`.
  - Organization: `wasiClientId`, `wasiApiKeyEnc`, `wasiWebhookSecretEnc`, `wasiPhoneNumber`, `wasiDisplayName`, `wasiQualityRating`, `wasiConnectedAt`, `wasiStatus` (`connected`|`reconnect_needed`|`payment_needed`).
  - New table `WasiConnectState`.
  - `waProvider`, `waStatus`, `waDisplayPhone`, `waVerifiedName` and `waQuality` from the earlier attempt are dropped.
- **Built behind `startConnect()` / `completeConnect()`,** so Wasi's future automatic flow (partner account creation, Embedded Signup from Zeedra's domain) replaces only these two.

## Impact map
- `prisma/schema.prisma` and the migration.
- `src/middleware.ts`: add `/api/wasi/callback` to the public prefixes.
- New `src/lib/wasi.ts` (bearer client, partner token exchange).
- `src/lib/wa-connection.ts` (`isWhatsAppConnected` = `wasiStatus === "connected"`; no legacy branch).
- `settings-panels.tsx`, `settings/page.tsx` and `api/settings`.
- The pages using `isWhatsAppConnected` (inbox, nurture, flows, platform).

## Edge cases and failure modes
- **Bad, expired or reused `state`:** error page and no exchange. Protects against CSRF and someone attaching their own number to another tenant.
- **Code exchange errors:** `invalid_grant` gets "Connection expired, please connect again" and is never retried with the same code (handover: reuse cancels the key). `invalid_client` and `invalid_request` are logged without secrets, and the tenant sees a generic error.
- **Reconnecting** overwrites the key and secret; the old ones are already cancelled by Wasi.
- **Popup blocked:** fall back to a full-page redirect, which returns to Settings.
- **Missing `DATA_ENCRYPTION_KEY` or partner secret:** the Connect button shows "WhatsApp connection isn't configured on this server".
- **Permissions:** Telecaller and Field Sales users get 403.
- **Secrets:** never sent to the browser and never logged.

## Acceptance criteria
- AC1: Connect (admin) returns a Wasi URL whose `state` is stored hashed with a 15-minute expiry; a telecaller gets 403.
- AC2: A callback with a valid state and code exchanges server-side with exactly the registered `redirect_uri` and the per-tenant `webhook_url`, stores the key and secret encrypted, and shows connected.
- AC3: Bad, expired or reused state is rejected without any call to Wasi; `access_denied` gives "not connected".
- AC4: `invalid_grant`, `invalid_client` and `invalid_request` each give the right message, with no retry.
- AC5: An account check returning 401 or 402 sets `reconnect_needed` or `payment_needed`.
- AC6: Disconnect wipes the stored credentials and writes an audit entry.

## As built (2026-12-21)
- `src/lib/wasi.ts`: `startConnect`, `completeConnect`, `disconnect`, `wasiRequest` (Bearer client; `WasiKeyError` for a missing or unreadable key), `refreshAccount`.
- Routes (all `settings:manage`): `POST /api/whatsapp/connect` (503 when not configured), `POST /api/whatsapp/disconnect`, `GET /api/whatsapp/status` (refreshes from `GET /api/v1/account`). Public: `GET /api/wasi/callback`.
- Callback answers a small no-store page: posts `{type:"wasi-connect"}` to the opener (same origin) and closes, or returns to `/settings?tab=integrations&whatsapp=<result>`.
- Settings card: Connect (popup, full-page fallback when blocked), Reconnect for `reconnect_needed`, pay link for `payment_needed`, Disconnect (reminds the tenant to also disconnect in Wasi). Status refreshed from Wasi when the card opens.
- Schema: `wasi*` fields on Organization and `WasiConnectState`; the migration `20261221020000_wasi_connection` was regenerated (it had never been applied).
- Differences from the doc above: `isWhatsAppConnected` keeps the legacy branch until W4 removes paste-a-token mode. The legacy form is shown only to organisations that already saved legacy credentials (inside "Manual setup, being retired").

- **Superseded by W7 (2026-12-21):** Disconnect revokes the key at Wasi first. Wasi cuts `window.opener`, so the Settings tab polls the status while connecting. See [wasi-contract-fixes](wasi-contract-fixes.md).
