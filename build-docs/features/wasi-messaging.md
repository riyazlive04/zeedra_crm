# F4: Messaging through WASI

## Purpose
Connected tenants send and receive real WhatsApp messages, and everything that already exists keeps working unchanged: inbox, automations, nurture flows, broadcasts and AI drafts.

## Architecture
- **WASI `POST /v1/tenants/{externalOrgId}/messages`:**
  - Accepts `{to, type: text|template|interactive, ...}` (same payload shapes as today's `sendWhatsApp`) with an `Idempotency-Key` (the CRM message id).
  - Calls `POST /{phone_id}/messages` with the tenant's token and returns `{providerId}` or `{error, code}`.
- **As built (WASI side, 2026-12-21):**
  - **Validation:** the body is checked with zod, and it must contain exactly the object for its `type`. WASI adds `messaging_product` and `recipient_type`.
  - **Idempotency:** a repeated request gets the stored answer back from `SendRecord`, keyed by client app + `Idempotency-Key` and kept 24 h. The same key with a different body gets 422; a request still in progress gets 409.
  - **Responses:** 200 `{providerId}`. Meta errors return 422 `{error, code}` with Meta's code. Not reaching Meta returns 502 `UPSTREAM`; that key is then final, because Meta may have sent the message.
  - **Token loss:** on Meta error 190 the connection becomes `TOKEN_INVALID` and `connection.updated` is emitted.
  - **Test number:** `npm run connect:test` (`lib/connections.ts` `connectTestNumber`) checks with Meta that the number belongs to the WABA, stores the token encrypted, and emits `connection.created` or `connection.updated`. Development and App Review only.
- **As built (CRM side, 2026-12-21):**
  - `sendWhatsApp` builds one payload. WASI organisations go through `sendViaWasi` (Idempotency-Key = CRM message id); legacy ones go through `sendViaGraph`, which adds `messaging_product`. WASI's validator is strict and adds that field itself.
  - WASI's validator lives in `services/wasi/src/lib/send-schema.ts`, and the CRM's `tests/wasi-send.test.ts` runs every CRM payload shape through it as a contract test.
  - Meta error 131047 gets the same explanation on both paths.
- **CRM `src/lib/whatsapp.ts`:** keep building the payload in one place and swap only the transport:
  - `WASI` → `wasiFetch`
  - `LEGACY` → the existing Graph call
  - `NONE` → `SIMULATED` (unchanged)
- **Inbound:** WASI's `message.received` and `message.status` events carry Meta's raw `value` object.
  - The CRM moves the body of today's webhook loop (`src/app/api/webhooks/whatsapp/route.ts` lines 50–81) into `src/lib/whatsapp-inbound.ts` as `processWaChange(orgId, value)`.
  - The legacy webhook and `/api/webhooks/wasi` both call it, so there is one pipeline.

## Impact map
- `src/lib/whatsapp.ts` (transport branch), the new `src/lib/whatsapp-inbound.ts`, and the slimmed-down `src/app/api/webhooks/whatsapp/route.ts`.
- Callers that are unaffected but need regression runs: `api/whatsapp`, `api/broadcasts`, `lib/automation/engine.ts`, `lib/nurture/engine.ts`, and quotations (WhatsApp share).
- Tests: `tests/engine.test.ts`, `tests/nurture.test.ts` and `tests/modules.test.ts`, plus the new `tests/wasi-messaging.test.ts`.

## Edge cases and failure modes
- **WASI timeout or 5xx:** the message is saved as `FAILED` with "WhatsApp service unavailable", and the wa.me fallback link is returned as today.
  - No automatic resend, to avoid duplicates. The `Idempotency-Key` makes a manual retry safe: WASI keeps keys for 24 h.
- **Meta 131047** (outside the 24-hour window): the existing message is kept.
- **Meta 190** (token invalid): WASI marks the connection `TOKEN_INVALID` and emits `connection.updated`, and the CRM shows "Reconnect WhatsApp".
- **Meta 131056** (sending too fast to one recipient) **or rate limits:** saved as `FAILED` with Meta's message. Broadcast pacing stays as it is today.
- **Tenant isolation:** WASI resolves the connection only from the authenticated client app plus `externalOrgId`. A tenant can never send from another tenant's number.
- **Out-of-order statuses:** the existing rank logic, now in the shared function.

## Acceptance criteria
- AC1: When the org is `WASI`, sending calls WASI with the same payload shapes for text, template and interactive messages; `providerId` and `SENT` are saved.
- AC2: When WASI fails, the message is `FAILED` with an error and a wa.me link is returned.
- AC3: `message.received` creates or matches the lead, saves the inbound message, and runs flows and `fireTrigger` exactly as the legacy webhook does (the same tests pass through both entry points).
- AC4: `message.status` never downgrades (READ stays READ when a DELIVERED arrives late).
- AC5: Sending for org A can never use org B's connection (WASI returns 404).
- AC6: Manual test with the test number: a send from the CRM arrives on the phone, a reply appears in the inbox, and the ticks update. This doubles as App Review video 1.
