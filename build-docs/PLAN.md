# PLAN: Meta Conversions API (lead stages back to Facebook)

Status: **approved** (owner, 2026-12-26, option A). Built and tested. Doc: features/meta-capi.md.

- **Goal:** each stage a Facebook/Instagram form lead reaches is reported to the tenant's Meta dataset, so ads can be optimised for good leads.
- **Out of scope:** website pixel events; click-to-WhatsApp ads (need the ad click ID from Wasi); sending names, phones, emails or deal values.
- **Conflict with memory:** "Zeedra holds no Meta tokens" (2026-12-21). This needs one token per tenant. Options:
  - **A (recommended):** the tenant pastes their own dataset token; Zeedra encrypts it and sends directly. No App Review.
  - **B:** Wasi sends the events. Keeps the rule, but Wasi must build it and pass Meta App Review for ads permissions.
- **Build order:** migration + lead ID backfill → queue and sender → stage hooks → cron retry → Settings card and test event → tests → regression (leads, Wasi leads, nurture, cron).

---

# PLAN: Connected Facebook Pages and past leads (L2)

Status: **approved** (owner, 2026-12-25). Built and tested; release pending (Wasi goes first). Doc: features/facebook-pages-past-leads.md.

- **Goal:** Settings shows which Facebook Pages are connected, and one button pulls their past leads (up to 90 days, Meta's limit).
- **Out of scope:** disconnecting or pausing a Page from Zeedra; choosing single forms.
- **Respects:** Zeedra holds no Meta tokens, so Wasi does the Meta calls; imports don't run automations by default (owner, 2026-12-22).
- **Changes:** the Pages list was waiting on Wasi (2026-12-22); this builds it in Wasi, plus a past-lead import route.
- **Build order:** Wasi API, tests, deploy -> Zeedra Pages list -> past-lead pull without automations -> card -> regression.

---

# PLAN: Flow send failures (stop, show why, retry)

Status: **approved** (owner, 2026-12-23). Built and tested; release pending. Doc: features/flow-send-failures.md.

- **Goal:** a flow never continues past a message that wasn't sent; the team sees why and can retry.
- **Out of scope:** a "not sent" branch; changing runs already waiting.
- **Respects:** never resend a message Wasi may have accepted (so no automatic retry on a timeout); receipts stay fast (Wasi waits 10 s).
- **Build order:** scheduler time → stop and store the reason → busy retry → retry API → late receipts → screen → notices → tests → regression.

---

# PLAN: Business-level marketing consent (M4)

Status: **approved** (owner, 2026-12-23). Built and tested; release pending. Doc: features/marketing-consent-org.md.

- **Goal:** an owner or admin confirms or withdraws marketing consent in Settings → Integrations, through Wasi's new API.
- **Out of scope:** changing per-lead consent; bulk opt-in of leads; stopping a flow when a send fails (separate fix).
- **Supersedes** "Wasi's business-wide consent has no API" in the plan below.
- **Build order:** Wasi client → route (role and "View as" checks) → Settings row and dialog → error text → tests → regression.

---

# PLAN: Lead direction (Inbound / Outbound)

Status: **approved** (2026-12-23). Channel partner = Inbound (owner decision).

## Goal and scope
The team marks each lead Inbound (they came to us) or Outbound (we went to them) while creating it. Flows and automations can then start on "New lead created" only for the right kind. Doc: features/lead-direction.md.

**Out of scope:**
- Switching a running flow when direction changes later.
- Per-org custom source→direction mapping (later, if asked).

## Project memory
- Flows start on LEAD_CREATED with trigger conditions on lead fields (existing). Kept: direction is a plain lead field, so conditions need no engine change.
- Outbound leads usually have no marketing consent (2026-12-23 consent decision). Kept: direction doesn't switch consent on.

## Challenge (for the owner)
Source mostly implies direction, so a stored field could disagree with it. Chosen: store it, default it from Source, and allow an override. The override is the reason the feature exists: a WhatsApp lead we messaged first, or an exhibition visitor who walked up to us.

## Build order
1. Schema + migration (with backfill) + validator + `defaultDirection`.
2. createLead / bulk import / import column.
3. Condition field (flows + automations).
4. UI: create toggle, edit, badge, list filter.
Tests for AC1–AC10, then the regression suites. One commit: `feat(lead-direction): ...`.

## Decision
- Default OUTBOUND sources: COLD_CALL, EXHIBITION. CHANNEL_PARTNER is Inbound (owner, 2026-12-23).

---

# PLAN: Marketing consent (opt-in) per lead

Status: **approved** (2026-12-23). Off is Zeedra-only (owner decision). M1, M2, M3 built and pushed 2026-12-23.

## Goal and scope
Production sends of Marketing templates fail with Wasi `consent_required`, because Zeedra never records or passes on consent. The team records consent per lead, switching it on or off. Flows record it from a chat tap, and form leads that ticked consent get it automatically. Zeedra sends it to Wasi with each template.

**Out of scope:**
- Wasi's business-wide Settings → Marketing consent (there's no API; the owner sets it in Wasi).
- Bulk consent by CSV import (later, if needed).
- Sending an irreversible opt-out to Wasi from a team switch.

## Project memory
- Zeedra holds no Meta token; everything goes through Wasi (2026-12-21). Kept: consent travels in Wasi's `optIn` field on the send.
- `whatsappOptIn` = "has not replied STOP" (existing). Kept as is; marketing consent is a separate field.
- Only approved templates go out as templates (W5). Kept.

## Features (priority order)
| # | Feature | Doc |
|---|---------|-----|
| M1 | Consent on the lead, the lead-page switch, the send path (`optIn`, local block when off, Wasi error mapping), STOP/START | [marketing-consent](features/marketing-consent.md) |
| M2 | Flow action "Record marketing consent" | same doc |
| M3 | Consent from a form's consent question | same doc |

## Build order
- M1 → M2 → M3. M2 and M3 call M1's `setMarketingConsent`.
- **Each feature:** implement → tests → regression → docs → commit and push.

## Decisions needed
1. **Switching off is Zeedra-only** (recommended): Zeedra stops Marketing templates to the lead; Wasi is not told, because a Wasi opt-out can't be undone by the team.
2. **Ask Wasi:** whether `optIn.method` is required on a send, and whether START sets `opted_in` at Wasi. M1 assumes `method` is always sent.

---

# PLAN: WhatsApp template builder (like WhatsApp Manager)

Status: **approved** (2026-12-22), including both behaviour changes below. T1 built and pushed 2026-12-22 (editor browser check by the owner after deploy). T2 built and pushed 2026-12-22 (values form browser check by the owner after deploy). T3 built and pushed 2026-12-22 (forms browser check by the owner after deploy).

## Goal and scope
Tenants create WhatsApp templates in Zeedra the way they do in Meta's WhatsApp Manager: header, body with their own variables and sample values, footer, buttons and a live preview. Zeedra then sends those templates with the right values.

**In scope:**
- Template builder: name (key auto-filled), category, language, header (none / text / image / video / document), body with any named variables + sample values, footer, buttons (quick reply, URL, phone), live preview.
- Submitting all of it to Meta through Wasi (`POST/PUT /api/v1/templates`).
- Custom variable values at send time: a form in the inbox; fixed values per step in automations, nurture flows and broadcasts.

**Out of scope (Wasi doesn't support them; requests for the Wasi owner):**
- Numbered variables (`{{1}}`).
- Variables in header text or URL buttons.
- Copy-code buttons, carousels, Authentication templates, limited-time offers.

**Platform limit:** Vercel refuses request bodies over 4.5 MB. Header files are uploaded through Zeedra only up to 4 MB; larger videos or PDFs use a public `https` link (Wasi's `headerMediaUrl`).

## Project memory
- Zeedra holds no Meta token; templates go through Wasi only (2026-12-21). Kept.
- Only `approved` templates are sent as templates; paused or disabled ones are blocked (W4/W5). Kept.
- Today an unknown variable is refused on save, and a missing value is sent as `-`. **Changed:** any named variable is allowed if it has a sample. A missing value now blocks the send with a clear message instead of sending `-`.
- Facebook Pages stay connected through Wasi's page (2026-12-22). Not touched.
- Replaces the paused `template-auto-key` change (its code is in the working tree, uncommitted). It becomes part of T1.

## Features (priority order)
| # | Feature | Doc |
|---|---------|-----|
| T1 | Template builder: model, editor, preview, submit header/footer/buttons/samples to Wasi, key from name | [template-builder](features/template-builder.md) |
| T2 | Send templates with custom values from the inbox and lead page | [template-send-values](features/template-send-values.md) |
| T3 | Custom values in automations, nurture flows, broadcasts and quotation sends | [template-values-automated](features/template-values-automated.md) |

## Build order
- T1 → T2 → T3. T2 needs T1's variable list and samples; T3 reuses T2's value check.
- Since T3, templates with custom variables can be picked in automations, flows and broadcasts; each step stores fixed values.
- **Each feature:** design doc → implement → tests → regression → docs → commit and push.

---

# PLAN (done): Zeedra on Wasi (WhatsApp and Facebook leads)

Status: **approved** (2026-12-21). W1–W8 built and tested (2026-12-21); next: go-live steps, then Wasi's four requested items once confirmed. Replaces the "WASI Tech Provider service" plan; see MEMORY.

## Goal and scope
Each Zeedra tenant uses WhatsApp and Facebook Lead Ads through **Wasi** (`https://wasi.sirahagents.com`), the existing live gateway, without ever leaving Zeedra. Spec: `build-docs/wasi-handover.md` plus Wasi's `/developers` API reference.

**In scope (CRM only):**
- Remove the `services/wasi` gateway built earlier.
- Connect flow and encrypted per-tenant Wasi credentials.
- Per-tenant signed webhook.
- Sending, templates and leads through Wasi's API.
- Account status in Settings.

**Out of scope:**
- Any gateway or Meta token in Zeedra.
- Changes to Wasi itself. Those are requests to the Wasi session, listed in MEMORY.
- Inbound media, until Wasi offers a download endpoint.

**"Never switch" rule:** everything after connecting is already in Zeedra through Wasi's API. Connecting is the exception: until Wasi adds partner account creation, partner billing and Embedded Signup from Zeedra's domain, it runs in a popup that closes itself, so the Zeedra tab never changes.

## Project memory
- **Kept from today's work:** the shared inbound pipeline (`processWaChange`), `isWhatsAppConnected` and the Settings card, de-duplication of events, and the CRM test database.
- **Removed:** `services/wasi`, the outbox and HMAC request signing, `WASI_API_KEY` and `WASI_SIGNING_SECRET`.
- The four earlier commits were never pushed. The unapplied migration `20261221020000_wasi_connection` is rewritten instead of stacking another one on it.

## Features (priority order)
| # | Feature | Doc |
|---|---------|-----|
| W1 | Remove the gateway; settings and encryption helper | [wasi-cleanup](features/wasi-cleanup.md) |
| W2 | Connect WhatsApp (popup, code exchange, encrypted credentials, status) | [wasi-connect](features/wasi-connect.md) |
| W3 | Per-tenant webhook (signature, de-duplication, events into the pipeline) | [wasi-webhook](features/wasi-webhook.md) |
| W4 | Send through Wasi (text, template, buttons; error states) | [wasi-send](features/wasi-send.md) |
| W5 | Templates through Wasi (create, edit, delete, status) | [wasi-templates](features/wasi-templates.md) |
| W6 | Facebook leads through Wasi; retire the CRM's own Lead Ads | [wasi-leads](features/wasi-leads.md) |
| W7 | Align with Wasi's verified answers: revoke on disconnect, ticks for queued sends, template id match, per-tenant pacing, popup fix, leads recovery | [wasi-contract-fixes](features/wasi-contract-fixes.md) |
| W8 | Customer photos, voice notes and documents from Wasi | [wasi-media](features/wasi-media.md) |

## Build order
- **Order:** W1 → W2 → W3 → W4 → W5 → W6 → W7 → W8. W7/W8 approved 2026-12-21 after Wasi's answers (`build-docs/wasi-answers-2026-12-21.md`); W8 stores files in Postgres (10 MB cap).
- **W2** is built against the handover's current flow, behind one function, so Wasi's automatic flow can replace it later without touching the rest.
- **Paste-a-token mode is removed in W4** (user decision 2026-12-21): the send path, the Settings form, `/api/webhooks/whatsapp`, the `waAccessToken`, `waPhoneNumberId` and `waBusinessId` fields, and the `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET` settings. Unconnected organisations keep the simulated mode with a wa.me link.
- **Each feature:** design doc → implement → tests → regression → docs → commit.

---

# PLAN (archived): Professional shading design

Status: **done** (2026-12-07): F1–F5 built, tested and committed

## Goal and scope
Make the roof-design shading tools clear to a sales engineer and credible to a customer and financier: readable live shadows, correct shadow outlines, industry-standard metrics (TSRF/TOF), and a printable shade report. Users: installer sales/design staff, plus customers who see the shared report.

**In scope:** `src/lib/solar/shading.ts`, `src/components/design/{editor,map2d,sun-controls}.tsx`, new worker file, tests, user guide update.

**Out of scope:**
- Changing the irradiance/bypass-diode physics model (already tested; only adding outputs).
- String-level mismatch simulation (string inverter dragged by one shaded module).
- DB schema changes (TSRF is not persisted; designs list keeps `shadingLossPct`/`annualKwh`).
- Map/satellite snapshot inside the printed report (tile CORS); clipping shadows to roof outlines.
- 3D view changes (Three.js shadows already follow the sun).

## Project memory
No prior `build-docs/`; created now. Respected constraints from code: IST handled in `tzOffsetFor`; auto row gap targets 9am–3pm shade-free, so the new shade-free check uses the same window; existing 14 shading tests must keep passing.

## Features (priority order)
| # | Feature | Why | Doc |
|---|---------|-----|-----|
| F1 | Correct shadow outlines | Concave blockers over-shade; overlapping shadows stack darker | [shadow-outlines](features/shadow-outlines.md) |
| F2 | Clear shading modes and legends | Live colours unexplained; night shows 100% loss; icon-only, overlapping modes | [shading-modes](features/shading-modes.md) |
| F3 | Professional shade metrics (engine) | TSRF/TOF, per-zone, month×hour table, horizon profile, 9–3 shade-free | [shade-metrics](features/shade-metrics.md) |
| F4 | Results view and printable report | Show F3 clearly; Print/Save-as-PDF report | [shade-report](features/shade-report.md) |
| F5 | Background simulation (Web Worker) | UI freezes on large roofs | [analysis-worker](features/analysis-worker.md) |

## Build order
F1 → F2 → F3 → F4 (needs F3) → F5 (wraps F3's `annualAnalysis`; done last so the worker carries the final result shape).
Each: design doc → implement → tests → regression (`tests/shading.test.ts` + `engine.test.ts`) → docs → commit + push.
