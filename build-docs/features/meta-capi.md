# Meta Conversions API (lead stages back to Facebook)

Status: **approved with option A, built and tested** (2026-12-26). Not yet tried against a real Meta dataset (AC9 needs the owner's token).

## Purpose
Meta sees that a form was submitted, but not whether the lead was any good. Zeedra reports each stage a Facebook/Instagram form lead reaches, so the tenant can optimise ads for qualified leads instead of cheap ones, and see lead quality in Events Manager.

## Architecture
- **Connect:** Settings → Integrations, card "Send lead results to Facebook": dataset (pixel) ID + access token. The tenant generates the token in Events Manager → Settings → Conversions API. No App Review is needed for a tenant's own token. The token is encrypted with `src/lib/secret-box.ts`, never returned by the API or logged.
- **Data model** (one migration):
  - `Organization`: `metaDatasetId`, `metaCapiTokenEnc`, `metaCapiError`.
  - `MetaLead.metaLeadgenId`: Meta's own ID. Today the row stores `wasi:<id>` and Meta's ID is only in the activity's `meta`. Backfill from `Activity.meta.metaLeadgenId`, and from `leadgenId` on pre-W6 rows.
  - `MetaConversionEvent`: org, lead, stage, `eventTime`, `sentAt`, `attempts`, `error`; unique on (lead, stage).
- **Flow:** stage changes → `queueConversion(lead, stage)` writes a row (only if the org is connected and the lead has a Meta lead ID) → sent in `after()` → `/api/cron/run` retries what is unsent.
- **Request:** `POST https://graph.facebook.com/v27.0/<dataset>/events`:
  - `event_name` = stage label, `event_time` = when the stage changed, `action_source: "system_generated"`
  - `user_data: { lead_id }`
  - `custom_data: { event_source: "crm", lead_event_source: "Zeedra" }`
- **Data minimisation:** only the lead ID, stage and time are sent. No name, phone, email or deal value.
- **Stages sent:** all, starting with New, as Meta asks.

## Impact map
| Touches | What could break |
|---|---|
| `src/lib/services/leads.ts` `onStageChanged` | Every manual and automatic stage move; queueing must never fail the move |
| `src/app/api/leads/[id]/actions/route.ts` (call logged: New → Contacted) | Skips `onStageChanged`; add the queue call only, so no new automations fire |
| `src/lib/nurture/engine.ts` `SET_STAGE` | Same: skips `onStageChanged`; queue call only |
| `src/lib/services/wasi-leads.ts` | Lead creation and de-dup; stores the extra ID and queues New |
| `src/app/api/cron/run/route.ts` | Shared time budget |
| `src/components/settings/settings-panels.tsx`, `prisma/schema.prisma`, new route `/api/integrations/meta-capi` | Settings page, migration |

## Edge cases and failure modes
- **Lead ID missing:** nothing is sent (website, WhatsApp, imported leads).
- **Lead qualifies while being created** (the form has the bill): `metaLeadgenId` is linked only after `createLead`, so New and the current stage are queued at that point.
- **Event older than 7 days** (Meta's limit): marked expired, never sent with a changed time. Past leads pulled from Facebook send only stages reached from now on.
- **Repeat form by the same person:** the newest Meta lead ID is used. The form itself reports New (if not reported yet), never stages the lead reached before it.
- **Lead moved back and forth:** each stage is sent once per lead.
- **One bad event makes Meta discard the batch:** on a 400 for a batch, send them one at a time and mark only the bad one.
- **Token revoked, or no access to the dataset:** sending stops, `metaCapiError` shows in Settings; unsent events go out after reconnecting if still under 7 days old.
- **Network failure or timeout:** retried by the cron. A timeout can double-count, so each row's id goes as `event_id` (Meta's docs don't confirm de-duplication for CRM events).
- **Two senders at once:** rows are claimed with a conditional update.
- **Security:** `settings:manage` only; dataset ID must be digits; tenant-scoped; token sent in the request body, not the URL; audit entry on connect and disconnect.
- **Disconnect:** clears the token and unsent events.

## Acceptance criteria
- AC1: Connecting stores the token encrypted; no API response contains it.
- AC2: A stage change on a Meta form lead sends one event with the payload above.
- AC3: Leads without a Meta lead ID, and tenants not connected, send nothing.
- AC4: The call-log and flow stage moves also send, and fire no new automations.
- AC5: The same stage twice sends once.
- AC6: Failures never block a stage change or lead creation, and are retried.
- AC7: Events over 7 days old are never sent.
- AC8: One bad event doesn't stop the others.
- AC9: "Send test event" with a test code reaches Events Manager → Test events.
- AC10: One tenant's events never use another tenant's dataset or token.
- AC11: The backfill gives existing form leads their Meta lead ID.

## Meta's conditions for optimising on a stage
Instant Forms only; about 200 leads a month; uploads at least daily; the chosen stage happens within 28 days of the lead and for 1–40% of leads. Choose Qualified or Site visit done rather than Won if solar deals take longer than 28 days. Below these limits reporting still works.

Source: developers.facebook.com, Conversion Leads integration and payload specification (read 2026-12-26).

## As built
- `src/lib/meta-capi.ts` (queue, send, connect, test, view); route `POST /api/integrations/meta-capi` with `action: connect | test | disconnect`; `src/components/settings/meta-capi-card.tsx`. Migration `20261226010000_meta_capi`.
- `lead_id` is written as a JSON number without going through a JS number (17 digits lose precision).
- Retry backoff: 2^attempts minutes, at most 6 h. Codes 190 / 10 / 200–299 / 100+33 pause the tenant; other 400s mark that event failed.
- Events are batched by 100 per tenant. Rows are claimed for 5 minutes.
- The Settings page no longer passes the whole organisation row to the browser: the encrypted Wasi key and secret were in the page data. Only the fields each panel shows are passed.
