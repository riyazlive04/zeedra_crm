# W6: Facebook leads through Wasi

## Purpose
Facebook and Instagram lead-form submissions arrive through Wasi, which holds Meta's Lead Ads permission, so Zeedra holds no Page token. User decision 2026-12-21: retire the CRM's own Lead Ads integration.

## Architecture
- **`lead.received`** (W3) → `createLead(orgId, mapped fields, source "FACEBOOK")`, reusing `mapMetaFields` from `src/lib/meta-lead-fields.ts`. De-duplicated by the Wasi lead id.
- **Backfill and catch-up:** `GET /api/v1/leads?since=<cursor>`, called on connect and by `/api/cron/run`. The cursor (`next_since`) is stored on the org; null means caught up.
- **Connecting Pages:**
  - Settings → "Connect Facebook Pages" opens a one-time Wasi link with no Wasi login (`POST /api/v1/account/links`, see [wasi-account-links](wasi-account-links.md)).
- **Retire** `connectMetaPage`, `/api/webhooks/meta-leads`, `syncAllMetaLeads` and the `metaPage*` fields:
  - Done only after a tenant's Pages are connected in Wasi, so no leads are missed.
  - Migration: keep the `MetaLead` history, and clear the tokens.

## Impact map
- The `src/lib/services/meta-leads.ts` and `meta-lead-fields.ts` reuse.
- `src/app/api/webhooks/meta-leads/route.ts` (removed later).
- `src/app/api/cron/run/route.ts`.
- `MetaLeadsCard` in `settings-panels.tsx`.
- `prisma/schema.prisma`.
- `tests/meta-leads.test.ts`.

## Edge cases and failure modes
- **Both integrations active during the switch:** `createLead` already de-duplicates by phone within the org, and the Wasi lead id is de-duplicated as well.
- **A lead without a phone number:** stored with the reason, as the current integration does.
- **Cursor lost:** a backfill from the start is safe because of de-duplication.

## Acceptance criteria
- AC1: `lead.received` creates one lead with the mapped fields; a replay creates nothing.
- AC2: Backfill pages through `next_since` until null and stores the cursor.
- AC3: After the switch, the CRM holds no Meta Page token and the old webhook route is gone.

## As built (2026-12-21)
- Wasi's lead shape (developers page): `id`, `source` (`fb_lead_ads`|`ig_lead_ads`), `leadgen_id`, `form_name`, `ad_name`, `campaign_name`, `name`, `phone`, `email`, `answers` {key: value}, `contact_id`, `created_time`; `lead.received` sends it as `data.lead` (+ `waba_id`, `enqueued_at`). Wasi's 2026-12-21 answers add `page_id`, `form_id`, `ad_id`, `adset_id`, `campaign_id`; `page_id`/`form_id` are stored since L1 ([lead-pages](lead-pages.md)).
- `src/lib/services/wasi-leads.ts`:
  - `ingestWasiLead`: `answers` → `[{name, values}]` → `mapMetaFields`; Wasi's top-level name/phone/email win over the mapped answers. Claims a `MetaLead` row (unique per org + `leadgenId`) before `createLead`; a failure deletes the claim so the redelivery retries. No phone (or one `createLead` rejects) → row kept with `error`, no lead. `ig_lead_ads` → source `INSTAGRAM`, else `FACEBOOK` (as the old integration did).
  - De-dup: claimed as `leadgenId = "wasi:<Wasi id>"`, which every copy carries. Before claiming, both that key and Meta's `leadgen_id` are looked up, so neither a pre-W6 row nor a webhook/catch-up copy with or without `leadgen_id` makes a second row. `createLead` still matches by phone.
  - Reading is tolerant (review fix): numeric ids become strings; `created_time` can be ISO or epoch s/ms; `answers` can be an object or a `[{name|key|question, values|value|answer}]` list; other odd fields become null. Only a lead with no id is refused (webhook 400; catch-up logs and skips it, because nothing identifies it). A lead with an id but no usable phone is stored with the reason and answered 200.
  - A failure after the claim deletes it. If `createLead` had already succeeded, the retry matches that lead by phone and logs the form activity again.
  - `importWasiLeads`: `GET /api/v1/leads?limit=100&since=<cursor>`, up to 20 pages a run. Saves each non-null `next_since` in `Organization.wasiLeadsCursor` after its page. When Wasi answers `next_since: null`, the last cursor is kept (null would restart from the oldest lead). 401/402 → `wasiStatus` reconnect_needed/payment_needed; 403 → `not_enabled`; network or bad response → `unavailable`. The cursor is unchanged in all of these. `metaLeadsSyncedAt` = last error-free run.
  - `importAllWasiLeads(deadline)`: every org with `wasiStatus = "connected"`. Called from `/api/cron/run` last, after automations, nurture and the event purge, with a deadline 200 s after the cron starts (`maxDuration` is 300). Orgs aren't started after the deadline (`wasiLeadsDeferred`), and later pages stop there. The next run resumes from the stored cursor.
- Webhook: `case "lead.received"` in `src/app/api/webhooks/wasi/[orgId]/route.ts` reads `data.lead` (or `data` itself); 400 only without an id.
- `POST /api/integrations/facebook-leads` (`settings:manage`): "Import recent leads". 400 when no Wasi account is connected.
- Settings: `FacebookLeadsCard` (button "Connect Facebook Pages" → one-time link, import once on return; count imported; last import; 5 recent skips with reasons; import button).
- Cursor cleared on Wasi connect and disconnect (`src/lib/wasi.ts`), since another Wasi account's cursor could skip leads.
- Retired: `src/lib/services/meta-leads.ts`, `/api/webhooks/meta-leads`, `/api/integrations/meta`, `MetaLeadsCard`, `metaPageId`/`metaPageName`/`metaPageToken` (+ index). `MetaLead` history and `metaLeadsSyncedAt` kept. Migration `20261221050000_wasi_leads`.
- **Changed from the design:** no backfill on connect. The scheduler or the Settings button catches up.
- **Unverified Wasi behaviour:** what `since` means (opaque cursor, or a time); whether `leadgen_id` is always present; whether a 400 can come back for a stale cursor. A cursor Wasi rejects would need a manual reset (`wasiLeadsCursor = null`).
