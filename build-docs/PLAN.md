# PLAN: Zeedra on Wasi (WhatsApp and Facebook leads)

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
