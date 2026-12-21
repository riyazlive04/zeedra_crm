# W4: Send through Wasi

## Purpose
Every WhatsApp the CRM sends (manual, automations, nurture, broadcasts, quotations) goes out through the tenant's Wasi connection, with clear states when it can't.

## Architecture
- **`sendWhatsApp` (src/lib/whatsapp.ts):** keeps one entry point and one stored message. For a Wasi-connected org it calls `POST /api/v1/messages` with `Authorization: Bearer <decrypted wasiApiKey>`.
  - **Text:** `{to, type:"text", body}`.
  - **Template:** `{to, type:"template", template:<Wasi template name>, params:{name:value}}`. Named parameters come straight from the CRM's `{{variables}}`.
  - **Buttons:** `{to, type:"interactive", body, buttons:[…]}`, using the exact field shape from `/developers`.
- **Responses:**
  - **201:** store `meta_message_id` as `providerId` (it matches status webhooks) and Wasi's `id`; status `SENT`.
  - **202 pending:** status `QUEUED` with Wasi's `id`. Don't resend; the status webhook catches up, depending on Wasi's answer about including `id`.
- **Error mapping** (handover §6), via `error.code` and `error.message`:
  - 401 → `reconnect_needed`.
  - 402 → `payment_needed`.
  - 409/400 → show `error.message` (window closed, template not approved, opted out…).
  - 429 → retry once after `X-RateLimit-Reset` if under 10 s, otherwise FAILED with "busy, retried later" for automations.
  - 502 → show the message, no blind retry.
- **Paste-a-token mode is removed** (user decision 2026-12-21):
  - `sendViaGraph`, the Settings token form, `/api/webhooks/whatsapp`, and the `verifyMetaSignature` and `waLink`-only paths that served it.
  - The `waAccessToken`, `waPhoneNumberId` and `waBusinessId` fields, through a migration.
  - The `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET` settings, in `.env.example`, CI and DEPLOYMENT.
  - Unconnected organisations keep SIMULATED with a wa.me link.

## Impact map
- `src/lib/whatsapp.ts` (`sendViaWasi` rewritten).
- Callers to re-test: `api/whatsapp`, `api/broadcasts`, `lib/automation/engine.ts`, `lib/nurture/engine.ts`, quotations share.
- `WhatsAppMessage` gains `wasiMessageId` (nullable).
- Org status fields (W2).

## Edge cases and failure modes
- **Disconnected, or payment needed:** FAILED with a clear reason and the wa.me fallback link. The org status flips once, so the UI shows "Reconnect" or "Payment needed".
- **Credentials can't be decrypted** (key changed): FAILED with "Reconnect WhatsApp", and status `reconnect_needed`.
- **Broadcasts:** Wasi's 300 requests per minute is per IP and shared by all tenants (raised with Wasi). Sending is paced at ≤4 per second across the server until Wasi changes it.
- **Phone format:** the CRM already stores `91XXXXXXXXXX` digits, which is what Wasi expects.

## Acceptance criteria
- AC1: Text, template (named params) and button sends use the documented shapes and the tenant's bearer key; 201 stores the wamid as `providerId`.
- AC2: 202 → QUEUED with Wasi's id, and no resend.
- AC3: 401 → `reconnect_needed`; 402 → `payment_needed`; 409/400/502 → FAILED with Wasi's message; each returns a wa.me link.
- AC4: Sending for org A never uses org B's key.
- AC5: An unconnected org still gets SIMULATED with a wa.me link; no code path reads a Meta token, and `waAccessToken` no longer exists in the schema.

## As built (2026-12-21)
- `sendWhatsApp` reads only `wasiStatus`: `connected` → Wasi; `reconnect_needed` / `payment_needed` (or any other value) → FAILED with the reason, no call; `null` → SIMULATED. Every result returns the wa.me link.
- `sendViaWasi` uses `wasiRequest` (tenant key, 15 s timeout, no redirects). Bodies: text `{to,type:"text",body}`; template `{to,type:"template",template,params}` (names from `templateVariables(t.body)`, empty → `"-"`, no language); buttons `{to,type:"interactive",body≤1024,buttons:[{id:"b0..b2",title≤20}]}`.
- 2xx: 202 or `status:"pending"` → QUEUED, else SENT; `providerId` = `meta_message_id`, new `WhatsAppMessage.wasiMessageId` = `id` (each only when a non-empty string).
- Errors: 401/402/409 `whatsapp_not_connected` and `WasiKeyError` set the org flag with `updateMany where wasiStatus = "connected"` (flips once). 409 `session_window_closed` → the 24-hour text. Other non-2xx → `error.message` (≤500 chars), else `WhatsApp send failed (HTTP n).` 429 → one retry when `X-RateLimit-Reset` gives ≤10 s (>1e9 = epoch seconds), else "WhatsApp is busy. Try again shortly." Network error / timeout → "The WhatsApp service could not be reached."
- Pacing: module-level slot scheduler, 250 ms between Wasi calls (retries included). Per server instance only; several instances (e.g. Vercel lambdas) can together exceed 4/s.
- Removed: `sendViaGraph`, `verifyMetaSignature`, `/api/webhooks/whatsapp`, the Settings manual form and `whatsapp` PATCH branch, `phoneNumberId`/`businessId` in `WhatsAppView`, `Organization.waPhoneNumberId/waAccessToken/waBusinessId` (migration `20261221030000_wasi_send`), `WHATSAPP_VERIFY_TOKEN`/`WHATSAPP_APP_SECRET` in `.env.example`, CI and docs.
- **Changed from the design:** 401/402 show Zeedra's own reconnect / payment text, not Wasi's message (same text as the no-call path).
- **Known limits:** a QUEUED (202) message has no wamid, so status webhooks can't update it until Wasi documents the id it reports. A timeout after Wasi accepted a send is shown as FAILED (a manual resend could duplicate).

- **Superseded by W7 (2026-12-21):** pacing is per organisation (5/s), because Wasi now limits per tenant key; the 429 wait uses `Retry-After`, else `X-RateLimit-Reset` (epoch). See [wasi-contract-fixes](wasi-contract-fixes.md).
