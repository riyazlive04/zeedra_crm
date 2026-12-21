# W7: Align with Wasi's verified answers

## Purpose
Wasi answered every open question against its own code (`build-docs/wasi-answers-2026-12-21.md`) and shipped revoke, `wasi_message_id` and per-key limits. Zeedra still guesses in places, and one guess is wrong: Wasi's pages cut `window.opener`, so W2's popup can never message the Settings tab.

## Changes
1. **Revoke on disconnect.** `disconnect()` first calls `POST /api/partner/revoke` `{partner, secret, api_key}` (200 also when already revoked). Then it clears the stored values. If Wasi is unreachable or answers 5xx, it still clears locally and tells the admin to disconnect in Wasi too. A 401 (bad partner secret) is logged as a config error. Removes the "also disconnect in Wasi" step from the normal path.
2. **Ticks for queued sends.** A 202 always has Wasi's `id` (already stored as `wasiMessageId`). `message.status` matches on `wasi_message_id` first, then the wamid, and stores the wamid as `providerId` when it first appears. The de-dup key uses `wasi_message_id` when present.
3. **Template status by Meta id.** Store `meta_template_id` (new `MessageTemplate.metaTemplateId`) from POST/PUT/GET. The webhook matches `message_template_id` to it as strings, then falls back to name + language. `reason: "NONE"` is never stored. Sync reads the bare array; the defensive paging code is removed, because Wasi says the list is not paged.
4. **Per-tenant pacing.** Wasi's limit is now 300 a minute per tenant key. Replace the shared 4-a-second slot with a per-org one (5 a second). On 429, use `Retry-After` (seconds), else `X-RateLimit-Reset` (epoch seconds).
5. **Popup that works without `window.opener`.**
   - The callback page shows the result with a "Close this window" button and tries `window.close()`. It stops navigating Settings inside the popup.
   - The Settings tab polls `GET /api/whatsapp/status` every 3 s while connecting, stopping after 10 minutes, and also checks on focus.
   - It refreshes when the status changes. It stops treating `popup.closed` as "done" until a status change is seen.
   - The `postMessage` path stays, for browsers that keep the opener.
6. **Leads catch-up recovery.** `next_since` is passed back exactly as received; null means caught up, so the last value is kept. A 400 `validation_failed` on our stored cursor clears it once and restarts from the oldest lead (de-dup by `leadgen_id` makes that safe).
7. **Docs.** Replace `build-docs/wasi-handover.md` with Wasi's updated `zeedra-wasi-integration.md`, and keep the answers file in `build-docs/`. The handover names the encryption setting `WASI_ENCRYPTION_KEY`; Zeedra keeps `DATA_ENCRYPTION_KEY`, because it is Zeedra's own setting.

## Impact map
- `src/lib/wasi.ts` (disconnect), `src/lib/whatsapp.ts` (pacing, 429), `src/lib/whatsapp-inbound.ts` (`fromWasi` status mapping, match by Wasi id), the webhook route (de-dup key), `src/lib/wasi-templates.ts`, `MessageTemplate` with a migration, `src/lib/services/wasi-leads.ts`.
- `src/app/api/wasi/callback/route.ts` and `WhatsAppCard`.
- Tests: wasi-connect, wasi-webhook, whatsapp-send, wasi-templates, wasi-leads and wasi-e2e.

## Edge cases
- **Revoke succeeds but the local clear fails:** the key is dead anyway, and the next status check shows reconnect_needed.
- **Status for a message that is neither ours nor known:** ignored, as today.
- **Two tabs connecting at once:** each polls; the single-use state still allows only one exchange.

## Acceptance criteria
- AC1: Disconnect calls revoke with the tenant key and partner secret, then wipes the stored values. Wasi unreachable → wiped anyway, and the admin is told.
- AC2: A queued (202) send reaches READ through status webhooks that carry `wasi_message_id`, and gets its wamid.
- AC3: A template status webhook updates the template whose `metaTemplateId` matches, even if another template has the same name.
- AC4: One tenant's burst doesn't delay another tenant's sends. A 429 retry uses `Retry-After`.
- AC5: With no opener, the Settings tab shows "Connected" within one poll after the callback; the popup page offers Close.
- AC6: A rejected stored cursor restarts the catch-up once without duplicates.

## As built (2026-12-21)
- `disconnect()` calls revoke, then wipes; the route returns `revoked`, and the card warns when it is false. The audit entry records `revoked`.
- `fromWasi` status: `message_id` and/or `wasi_message_id` (at least one). `processWaChange` finds the message by `(organizationId, wasiMessageId)` (new index), else by wamid, and fills `providerId` once. The webhook de-dup key prefers `wasi_message_id`.
- `MessageTemplate.metaTemplateId` is stored from POST/PUT and sync. The status webhook matches it first, then name + language. Sync reads the bare array; W5's paging code and its tests were removed (Wasi: not paged), and the template-list fixtures now use the bare array.
- Pacing: a per-org slot map, 200 ms apart. A 429 waits `Retry-After`, else `X-RateLimit-Reset` (epoch), and retries once if the wait is ≤ 10 s.
- Popup: the Settings tab polls the status every 3 s and on focus, for up to 10 minutes, with "Stop waiting"; done = `connectedAt` changed. The callback page posts to the opener only if one exists, calls `window.close()`, and after 400 ms falls back to Settings.
- Leads: a 400 on the stored cursor clears it and restarts once; a second 400 stops with `unavailable`.
- Migration `20261221060000_wasi_contract_fixes`: `MessageTemplate.metaTemplateId` plus an index on `WhatsAppMessage(organizationId, wasiMessageId)`.
- `build-docs/wasi-handover.md` replaced by Wasi's updated `zeedra-wasi-integration.md`. Wasi's answers are in `build-docs/wasi-answers-2026-12-21.md`.
- Not unit-tested: the browser polling in `WhatsAppCard` (no DOM test setup). The callback page script is tested.
