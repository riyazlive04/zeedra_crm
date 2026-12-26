# Changelog

_(one entry per feature commit)_

## 2026-12-26 feat(meta-capi): lead stages back to Facebook
- Settings → Integrations → "Send lead results to Facebook": connect a dataset with its own token, send a test event, see sent, waiting and refused events.
- Every stage a Facebook/Instagram form lead reaches is reported to Meta once: lead ID, stage and time only. Retried by the scheduler.
- Fix: the Settings page no longer sends the encrypted Wasi key and webhook secret to the browser.
- Tests: `TEST_DB=test-1.db npx vitest run --shard=1/3` lets shards run at the same time. Migration `20261226010000_meta_capi`.

## 2026-12-25 feat(facebook-pages): connected Pages and past leads
- Settings → Integrations shows each connected Facebook Page by name and whether it works, with "Pull past leads".
- "Import recent leads" is now "Check for missed leads" and says so when it finds nothing.
- Past leads send no messages and start no flows. Migration `20261225010000_past_leads`.

## fix scheduled-rules (2026-12-23)
- Visit reminders, no-contact and quotation-expiry rules each run only at their own delay. Before, every due rule also ran the others with the same trigger: with the default 24 h and 2 h reminders, a customer got 4 messages per visit instead of 2.
- A no-contact nudge no longer counts as contact, so it goes out once per silence instead of repeating, and a longer rule (7 days) can still run after a shorter one (3 days).
- The no-contact job reaches every silent lead, not only 500; at most 500 runs per rule per scheduler run.

## flow-send-failures (2026-12-23)
- A flow stops on a message that wasn't sent (refused, unreachable, or reported failed later) instead of moving on. WhatsApp busy: 3 automatic retries, 5 min apart.
- Runs panel: failed leads first, with step and reason, Retry and Retry all failed (`POST /api/flows/[id]/retry`). ✕ on a step = leads stopped there now.
- Notices: one per flow per day to managers; every time to the salesperson when a customer just wrote.
- Daily Vercel run moved from 08:00 to 09:30 IST (08:00 fell in quiet hours, so delayed messages were never sent). The GitHub Scheduler now fails when its secrets are missing.

## M4 marketing-consent-org (2026-12-23)
- Settings → Integrations → WhatsApp: "Marketing consent" row (Confirmed / Not confirmed, live from Wasi) with Enable (Wasi's statement, unticked box) and Withdraw. Owner or admin only; blocked in "View as". Audited; nothing stored, no migration.
- The `consent_required` error now points to this page.

## lead-direction (2026-12-23)
- New `Lead.direction` (Inbound / Outbound). It's set on the New lead form and defaults from Source (cold call, exhibition → Outbound; everything else, channel partner included → Inbound).
- Flow and automation condition "Direction". The value is saved before LEAD_CREATED fires.
- Import column "Direction". A badge on the lead page; editors click it to switch, and the change is logged. An Outbound chip and a Direction filter on the leads list.
- Migration backfills existing cold-call and exhibition leads to Outbound.

## M3 marketing-consent from lead forms (2026-12-23)
- A Facebook or Instagram form question about consent, opt-in or WhatsApp updates/offers answered yes → the lead is OPTED_IN (method `website_form`, the question and answer as the note). This is saved before LEAD_CREATED, so the welcome flow's template already carries it. Also applied to a repeat enquiry.

## M2 marketing-consent flow step (2026-12-23)
- New flow action "Record marketing consent" (on / off): on → method `other`, note "Agreed in WhatsApp chat · flow <name>". Put it after a "Yes, send updates" reply.

## M1 marketing-consent (2026-12-23)
- Lead page (WhatsApp tab): "Marketing messages" switch. On asks how consent was collected (Wasi's 4 methods) and an optional note; off is Zeedra-only. Every change goes on the timeline.
- Template sends to an opted-in lead carry Wasi `optIn {method, note}`; a Marketing template to a switched-off lead is refused before Wasi. Utility and chat unaffected.
- Wasi `consent_required` / `contact_opted_out` get clear text; the latter switches the lead off. STOP switches off, START switches on.
- Lead columns `marketingConsent*` (migration `20261223020000_marketing_consent`).

## fix template-sync-fields (2026-12-22)
- Per Wasi: template edits no longer send `null` for a removed header, footer or buttons (Wasi answers 400); leaving them out removes them. The "WhatsApp kept…" warning is gone.
- Sync reads Wasi's real fields `header_type`, `header_content`, `footer_text`; a `null` header, footer or `buttons` clears it in Zeedra.

## fix template-open-risks (2026-12-22)
- Removing a submitted template's header, footer or buttons sends explicit clears to Wasi; if Wasi keeps them, the editor says so.
- Sync reads lower-case button types; a body changed in WhatsApp notifies managers about steps now missing a value.
- `{{bill}}` falls back to the bill worked out from units; `{{salespersonPhone}}` falls back to the business WhatsApp number.

## T3 template-values-automated (2026-12-22)
- Automations, nurture flow message steps and broadcasts can use templates with their own variables: pick the template, type a fixed value per variable (shared `TemplateValuesFields`). Pickers no longer hide these templates.
- APIs refuse a step without every value (flow drafts excepted until activated); engines send the stored values plus the lead's own.
- A template edit that adds a variable: managers get one notice naming the affected active rules and flows; those steps fail with the variable named; a pending broadcast is cancelled and its creator notified.
- `Broadcast.params` column (migration `20261223010000_broadcast_params`).

## T2 template-send-values (2026-12-22)
- Picking a template with its own variables in the inbox or on a lead opens a form: one field per variable, with a live preview. Templates without them still send in one click.
- `POST /api/whatsapp` send takes `params`; only the template's own variables are read from it (a typed `{{name}}` or an extra key is ignored). Values: non-empty, one line, at most 4 spaces in a row, at most 500 characters.
- `sendWhatsApp` refuses any template variable without a value, naming it (no more "-"), before anything is stored or sent. A paused or disabled template reports that first. Lead values are put on one line for Meta.
- The thread stores template sends as the customer saw them: header, body, footer and button labels.

## fix wasi-webhook fast ack (2026-12-22)
- Wasi webhook stores receipts, lead and message, records the event and answers 200; activity, notify, flows, triggers and the media try run in `after()`, each step logged on failure without stopping the others.
- Deferred work runs only for messages the delivery inserted (a P2002 on the wamid counts as not new): flows once per message.
- `[wasi] timing` logs per-step durations for every delivery and for its after-work.
- Functions moved to Vercel region sin1 (next to Neon): real message answered in 310 ms, after-work 31 ms.

## T1 template-builder (2026-12-22)
- Template editor rebuilt like WhatsApp Manager: header (none/text/image/video/document; file ≤4 MB or public https link), body with any named variable + required sample (on Wasi), footer, up to 10 buttons (quick reply, link, call), live WhatsApp preview; key auto-filled from the name.
- Wasi submit sends header, footer, buttons and samples (multipart for a header file, re-sent on every edit); body-only templates send the same request as before. Sync imports them; custom named variables are no longer inactive.
- `GET /api/templates/[id]/header` serves the stored file; responses never carry its bytes (`hasHeaderFile`).
- Rules live in `src/lib/template-rules.ts`, shared by the editor and the API. Meta-only rules (samples, variable at start/end) apply only to orgs on Wasi.
- Templates with custom variables are refused by automations, flows and broadcasts (hidden from their pickers) until T3; `sendWhatsApp` refuses a missing custom value instead of sending "-".
- Migration `20261222010000_template_builder` (9 columns, IF NOT EXISTS).

## L1 lead-pages (2026-12-22)
- Wasi leads now store `page_id`/`form_id` in `MetaLead` (were dropped as `""`/null).
- `leadPages(orgId)`: Pages that sent leads, grouped by Page + platform, newest first, max 20, up to 3 form names; blank Pages counted apart.
- Settings → Integrations → Facebook & Instagram leads: "Pages sending leads" list (FB/IG, Page id linked to facebook.com when all digits, forms, count, last lead), empty state, and a line for leads with no Page.
- Request to Wasi for a connected-Pages list: build-docs/wasi-request-pages-list-2026-12-22.md.

## F1 shadow-outlines (2026-12-07)
- `shadowPolygons` returns exact swept pieces per prism (base, top, side quads) instead of a convex hull: L/U-shaped blockers no longer shade their own notch.
- Map draws shadows in a `shadows` pane (opaque pieces, pane opacity 0.38): overlaps no longer darken.

## F2 shading-modes (2026-12-07)
- One `shadeMode` (Off / Live sun / Annual) replaces two overlapping toggles; labeled radio group and a labeled Results button.
- Live legend (blue / amber / red / grey by shaded cell groups); night shows "sun below the horizon" instead of 100% loss.
- Module hover tooltips in both modes; annual colours stay (matched by module id) while recalculating; analysis errors stop the retry loop and show a toast.

## F3 shade-metrics (2026-12-07)
- `annualAnalysis` now also returns TOF, TSRF (per module, per zone, system), month×hour loss table, obstruction horizon profile (worst module, 15° bins) and 9am–3pm shade-free %.
- TOF reference = tilt |lat|, equator-facing (documented simplification of "optimal orientation").

## F4 shade-report (2026-12-07)
- Results: 5 KPI tiles (loss, TSRF, energy, yield, shade-free 9–3), per-roof table, single-axis monthly kWh chart, month×hour loss table (sequential red bins + legend), sun path with obstruction horizon, glossary.
- Print / Save PDF: report rendered into a body portal with company name, customer, site, system, module, weather, date; `@page shade` A4 with 12 mm margins, scoped via `body:has(> .shade-print)` so quote printing is unchanged.
- CSV gains TOF/TSRF/shade-free, zone summary and the 12×24 hour table.
- Editor modals now sit above map overlays.

## F5 analysis-worker (2026-12-07)
- Annual analysis runs in `src/lib/solar/shading.worker.ts` via `createAnalysisClient()`; falls back to the main thread if workers are unavailable or crash.
- `runAnalysisJob` (pure, never throws) shared by worker and fallback; CSV export awaits the same path.

## fix coordinate-entry (2026-12-07)
- `parseCoordinates` reads decimal, N/S/E/W, DMS and Google/Apple/OSM links locally (exact, offline, worldwide); rejects out-of-range, `0, 0`, bad minutes/seconds.
- Swapped latitude/longitude → inline "Use this" fix (shared `SwapHint`), in the new-design and new-lead forms.
- Pins shown to 6 decimals.

## fix coordinate-entry follow-up (2026-12-08)
- Parser also reads labelled values, Android `geo:` links, Google directions/place paths, GPS-style DMS (spaces or d/m/s), trailing punctuation, `/` and `|` separators.
- DMS results rounded to 8 decimals so saved == parsed; `/api/designs` rejects `0, 0`.

## WASI F1 wasi-core (2026-12-21)
- New service `services/wasi/` (Next.js 15, Prisma; SQLite dev / Postgres prod with initial migration) with its own models: ClientApp, Tenant, Connection, OutboxEvent.
- `/api/meta/webhook`: verify handshake; signature required (401 when `META_APP_SECRET` is unset); `messages` changes routed by phone number id to one event per message or status, with deterministic ids.
- Outbox: signed delivery to the client app (`X-Wasi-Event-Id`, `-Timestamp`, `-Signature`), lease-based claim safe for parallel runs, backoff 1 min → 1 h, dead after 72 h, purge after 7 days; `/api/cron/dispatch`.
- Client auth (API key + HMAC, ±5 min), `/api/v1/ping`, `/api/health`, `scripts/create-client.ts`; AES-256-GCM token encryption; logger redacts secrets; exits on startup without a valid `WASI_ENC_KEY`.
- Repo: root tsconfig, `.dockerignore` and `.gitignore` updated; `set-db-provider.mjs` takes a schema path; CI `wasi` job.

## WASI F4 wasi-messaging, WASI side (2026-12-21)
- `POST /v1/tenants/{externalOrgId}/messages`: authenticated, validated, idempotent send through the tenant's token; Meta errors passed through; token loss sets `TOKEN_INVALID` and sends `connection.updated`.
- `SendRecord` model + Postgres migration; cron purges keys older than 24 h.
- `npm run connect:test`: registers Meta's test number for an organisation (development and App Review only).

## CRM F3 crm-wasi-connection, without Connect/Disconnect (2026-12-21)
- `POST /api/webhooks/wasi`: signed WASI events, de-duplicated by event id (`ProcessedWasiEvent`, purged after 7 days by `/api/cron/run`); connection events set `waProvider`, `waStatus`, number, name, quality.
- Inbound handling moved to `src/lib/whatsapp-inbound.ts` (`processWaChange`) and shared with the legacy webhook; receipts are now scoped to the receiving organisation.
- `isWhatsAppConnected` / `whatsappView` replace 4 copies of the check; Settings shows the WASI connection card; manual credentials refused while on WASI.
- Organization fields + `ProcessedWasiEvent` with a Postgres migration; CRM tests get a throwaway SQLite database.

## CRM F4 wasi-messaging, CRM side (2026-12-21)
- `sendWhatsApp` sends through WASI for WASI organisations (signed, idempotent); legacy direct and simulated modes unchanged.
- WASI's send validator moved to `services/wasi/src/lib/send-schema.ts`, with a cross-app contract test.

## W1 wasi-cleanup (2026-12-21)
- Removed the self-built `services/wasi` gateway, its CI job and deployment notes, plus the CRM's code for its protocol (`src/lib/wasi.ts`, the old `/api/webhooks/wasi`, the WASI send branch). Wasi (wasi.sirahagents.com) is the gateway; see `build-docs/wasi-handover.md`.
- New settings in `.env.example`: `WASI_URL`, `WASI_PARTNER_ID`, `WASI_PARTNER_SECRET`, `WASI_REDIRECT_URI`, `DATA_ENCRYPTION_KEY`.
- `src/lib/secret-box.ts`: AES-256-GCM for per-tenant secrets.
- Plan replaced by "Zeedra on Wasi" (W1–W6); handover moved to `build-docs/wasi-handover.md`.

## W2 wasi-connect (2026-12-21)
- Connect WhatsApp from Settings: Wasi page in a popup, server-side code exchange, per-tenant key and webhook secret stored encrypted, status (connected, reconnect needed, payment needed) refreshed from Wasi, Disconnect.
- New routes: `/api/whatsapp/connect`, `/api/whatsapp/disconnect`, `/api/whatsapp/status`, public `/api/wasi/callback`.
- Schema: `wasi*` Organization fields replace `waProvider`/`waStatus`/`waDisplayPhone`/`waVerifiedName`/`waQuality`/`waConnectedAt`; new `WasiConnectState`.

## W3 wasi-webhook (2026-12-21)
- `POST /api/webhooks/wasi/{orgId}`: signed (per-tenant HMAC), de-duplicated, processed before answering 200. Customer messages and delivery ticks go through the shared inbound pipeline.
- Wasi `account_update` notices are stored (`wasiAccountNotice`, `wasiAccountNoticeAt`) and shown in Settings.

## W4 wasi-send (2026-12-21)
- All WhatsApp sends (manual, automations, nurture, broadcasts, quotations) go through the tenant's Wasi key: text, templates with named params, reply buttons. 201 → SENT with the wamid, 202 → QUEUED.
- Cancelled key / unpaid plan flip the org to `reconnect_needed` / `payment_needed`; later sends fail with the reason without calling Wasi. 429 retried once; sends paced to 4/s per server instance.
- Paste-a-token mode removed: Graph send, `/api/webhooks/whatsapp`, Settings manual form, `waPhoneNumberId/waAccessToken/waBusinessId` (migration `20261221030000_wasi_send`), `WHATSAPP_VERIFY_TOKEN`/`WHATSAPP_APP_SECRET`. New `WhatsAppMessage.wasiMessageId`.
- Docs (DEPLOYMENT, INTEGRATIONS), CI env, smoke test and "Cloud API" wording updated for Wasi.

## W5 wasi-templates (2026-12-21)
- Templates are submitted to Meta through Wasi on save (POST / PUT back to review), deleted there first, and show Meta's real status: approved, in review, rejected with reason, paused, disabled, missing, or not submitted.
- `message_template_status_update` webhook updates the status. "Sync from WhatsApp" links and imports the tenant's existing templates without duplicates.
- Only approved templates are sent as WhatsApp templates; paused or disabled ones are blocked. Nurture and broadcast warnings use the real status.
- Wasi errors (validation, unreachable, 401/402) are shown in the editor; the template is kept as not submitted and saving again retries.
- Migration `20261221040000_wasi_templates` (3 nullable columns on `MessageTemplate`).
- Fix: templates sync on connect; sync pages through the list and never overwrites drafts or marks templates missing from a partial list; inactive import for unfillable variables; paused/disabled templates refused for broadcasts and manual sends (400) instead of failing per lead; 409 when deleting a submitted template while WhatsApp needs attention; the status webhook ignores unlinked or ambiguous templates.

## W6 wasi-leads (2026-12-21)
- Facebook & Instagram lead forms come through Wasi: `lead.received` webhook and `GET /api/v1/leads` catch-up (Settings "Import recent leads" and `/api/cron/run`), de-duplicated per org in `MetaLead`. Cursor in `Organization.wasiLeadsCursor`.
- Retired the CRM's own Lead Ads: Page connect/sync/disconnect, `/api/webhooks/meta-leads`, the Graph client and the Page token columns. `MetaLead` history kept.
- Settings: "Facebook & Instagram leads" card links to Wasi to connect Pages.
- Fix: leads are read tolerantly, so only one with no id is refused. They are claimed under the Wasi id, and Meta's leadgen id is checked too. The cron catch-up runs last, with a 200 s deadline.

## W7 wasi-contract-fixes (2026-12-21)
- Disconnect cancels the key at Wasi (`/api/partner/revoke`) before wiping it.
- Queued sends get delivery ticks (matched on `wasi_message_id`).
- Template status is matched by Meta's template id.
- Pacing is per company (5/s), and a 429 honours `Retry-After`.
- The connect popup works although Wasi cuts `window.opener`: the Settings tab polls and the popup closes itself.
- Leads catch-up recovers from a rejected cursor.
- Handover replaced by Wasi's updated version; Wasi's answers are added to build-docs.

## W8 wasi-media (2026-12-21)
- Customers' photos, videos, voice notes, stickers and documents are kept: up to 10 MB in Postgres (`WhatsAppMedia`); bigger files are streamed from Wasi on demand.
- The webhook tries one quick download, within 8 s of the request's arrival. The cron retries failures with backoff (1 min up to 6 h) until the 30 days are up; 410 marks a file as expired. Status writes are compare-and-set.
- A file's caption is now the message text.
- New `GET /api/whatsapp/media/[id]`, scoped to the org and the lead. Only JPEG/PNG/WebP are shown inline; everything else downloads with `nosniff` and a sandbox CSP.
- The thread shows photos inline and other files as download links, with "Downloading…" and "File not available any more" states.

## fix whatsapp-thread (2026-12-22)
- Opening any WhatsApp conversation showed "Something went wrong". Cause: `useEffect(() => endRef.current?.scrollIntoView(...))` returned scrollIntoView's value, which current Chrome makes a Promise; React treated it as the clean-up and threw "destroy is not a function". The effect now has a block body.

## import-column-mapping (2026-12-22)
- Lead import accepts Excel (.xlsx) as well as CSV.
- After choosing a file, each column is shown with sample values and a dropdown: a lead field, "Don't import" or "Add to notes", pre-filled with a guess.
- Fix: a notes column was matched but discarded; notes columns are now saved as a note on the lead.
- The API takes JSON rows + matching (body ≤ 10 MB); the multipart CSV upload is removed.
- Import runs in batches of 50 rows with a progress bar ("N of M rows, P%") and a Stop button; large files no longer risk hitting the server time limit in one request.
- The "Choose file" button has a visible border.

## fix(facebook-leads): connect Pages and pay through one-time Wasi links (2026-12-22)
- "Connect Facebook Pages" was a link to Wasi's app, which needs a Wasi login and since 2026-12-22 has no Pages button (dead end; KL Solar Tecj couldn't connect). It is now a button: `POST /api/wasi/account-link` → Wasi `POST /api/v1/account/links {purpose}` → url opened as-is in a new tab; "Import recent leads" runs once when the tenant returns.
- "Pay now" on the WhatsApp card uses the same flow with `purpose: "pay"` (works while Wasi answers 402).
- Wasi errors shown in plain words (403 social_not_enabled, 409 lead_ads_unavailable, 409 no_plan, 401, 402, network). The link is never stored or logged.

## feat(wasi-plan-expiry): warn before a Wasi trial or plan ends; unblock after payment (2026-12-22)
- `Organization.wasiTrialEndsAt` / `wasiPaidUntil` (migration `20261222100000_wasi_plan_dates`), stored by `refreshAccount` from Wasi's `trial_ends_at` / `paid_until`.
- The scheduled job re-checks every connected or payment-blocked tenant before the lead catch-up (30 s budget, blocked first). Paying now unblocks sends and leads within one run.
- Notice on the WhatsApp card and as a banner for OWNER/ADMIN: "ends on <date>" from 3 days before; during a block, "sending is paused until payment. Facebook leads still arrive."
- The CRM trial banner and the new one share one `banners` list in the app shell.
- Fix: imports timed out (504) on production. New "Send the welcome message and run automations" checkbox, off by default; without it rows are saved in bulk (100 per request, a few queries per batch) with the same scoring, assignment, codes and timeline. With it, 5 rows per request through the normal path.
