# F2: Tenant onboarding (Embedded Signup v4)

## Purpose
A tenant connects their own WhatsApp Business number in about 2 minutes, without copying IDs or tokens.

## Architecture
1. **Start:** the CRM calls `POST /v1/onboarding/sessions {externalOrgId, returnUrl}`. WASI returns `{url}`.
   - The URL carries a session id that is random, single-use, expires in 15 minutes, and is bound to the tenant and to a `returnUrl` on the client app's allow-list.
2. **Page `/onboard/[sessionId]` on WASI:**
   - Loads the FB JS SDK (`appId`, latest `version`).
   - Calls `FB.login(cb, { config_id, response_type: 'code', override_default_response_type: true, extras: { setup: {} } })`.
   - Listens for `message` events whose origin ends in `facebook.com` and whose type is `WA_EMBEDDED_SIGNUP`.
     - On `FINISH`, it captures `phone_number_id`, `waba_id` and `business_id`.
     - `CANCEL` and `ERROR` are shown to the user and logged.
3. **Complete:** the page POSTs `{sessionId, code, waba_id, phone_number_id, business_id}` to `/api/onboarding/complete`. On the server, in this order:
   1. Exchange the code for a business token: `GET /oauth/access_token?client_id&client_secret&code`. The code is valid for 5 minutes, so the exchange happens immediately.
   2. Confirm that `phone_number_id` belongs to `waba_id` by calling `GET /{waba}/phone_numbers` with the new token. Never trust IDs sent from the browser.
   3. `POST /{waba}/subscribed_apps`.
   4. `POST /{phone_id}/register` with a 6-digit PIN.
      - WASI generates the PIN with `crypto.randomInt`, stores it encrypted, and shows it to the tenant once.
      - If the number already has two-step verification, Meta rejects the generated PIN. The page then asks the tenant for their existing PIN.
   5. `GET /{phone_id}?fields=display_phone_number,verified_name,quality_rating`.
   6. Save the Connection as `CONNECTED` (token encrypted), queue the `connection.created` event, and redirect to `returnUrl?status=connected`.
4. **`account_update` webhook:**
   - `PARTNER_ADDED` is cross-checked against the session.
   - `PARTNER_REMOVED` sets `DISCONNECTED`, wipes the token, and queues `connection.removed`.
5. **Disconnect:** `DELETE /v1/tenants/{externalOrgId}/connection` calls `DELETE /{waba}/subscribed_apps`, wipes the token and PIN, and queues `connection.removed`.
   - It never deregisters the number, so the tenant can move to another provider.
6. **Hosted Embedded Signup:** possible as a no-JavaScript fallback later. Not built now.

## Impact map
- **WASI:** new `OnboardingSession` model (id, tenantId, returnUrl, expiresAt, usedAt), the onboarding page, the onboarding API, and the `account_update` handler in F1's webhook.
- **Meta:** uses the F0 `config_id` and the app domain allow-list.
- **CRM:** consumes `connection.*` events (F3).

## Edge cases and failure modes
- **Session expired or already used:** show an error and a "Start again" link back to CRM Settings.
- **Code exchange fails (more than 5 minutes passed, or wrong secret):** abort before any side effects and show "Signup timed out, please retry".
- **Partial failure** (subscribe works, register fails): the Connection stays `PENDING` with `lastError`, and a retry runs only the steps not yet done. Each step is safe to repeat.
- **Number already connected to another tenant:** reject with 409 and save nothing. Prevents taking over someone else's number.
- **Same tenant reconnects with a new number:** the old connection is disconnected first (unsubscribed, token wiped), then the new one is saved.
- **Popup blocked or third-party cookies disabled:** show instructions. The SDK needs a popup.
- **Message events from origins other than `facebook.com`:** ignored.
- **The 10 / 200 per-week onboarding limit is hit:** Meta's error is shown in plain words.

## Acceptance criteria
- AC1: A valid session plus a mocked Meta flow ends with the Connection `CONNECTED`, the token stored encrypted (not plain text in the DB), and one `connection.created` queued.
- AC2: An expired or reused session is rejected; a `returnUrl` not on the allow-list is rejected when the session is created.
- AC3: When `phone_number_id` isn't in the WABA's numbers, the request is rejected (403) and nothing is saved.
- AC4: When `register` fails, the Connection is `PENDING` and a retry completes it without calling subscribe twice.
- AC5: A number already connected to another tenant gets 409.
- AC6: `PARTNER_REMOVED` and Disconnect each wipe the token and queue `connection.removed`; deregister is never called.
- AC7: Manual test with Meta's test number: the real popup completes and the CRM shows Connected.
