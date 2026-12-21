# PLAN: WASI, WhatsApp Tech Provider service

Status: **approved** (2026-12-21). F1 done. Send path done (F4, plus F3 without Connect/Disconnect); live test-number check pending.

## Goal and scope
**WASI** is a separate service that connects the CRM to Meta as a **WhatsApp Tech Provider**. Each CRM tenant clicks *Connect WhatsApp*, completes Meta's Embedded Signup with their own Facebook/WhatsApp Business account, and the connection appears in the CRM automatically. After that, all of the tenant's WhatsApp traffic goes through WASI: sending, receiving, delivery receipts, templates and media.

Users:
- **Tenant owners and admins:** connect, disconnect, manage templates.
- **CRM staff:** use the inbox, automations and nurture flows exactly as today.
- **Platform admin:** sees each tenant's connection health.

**In scope:**
- New app `services/wasi/`: Next.js 15, Prisma, and its own Postgres database (same stack as the CRM, so no new tooling).
- CRM: a connection flow in Settings, an events endpoint, a WASI transport in `sendWhatsApp`, template sync and inbound media.
- Meta setup checklist and App Review support (F0).

**Out of scope:**
- Solution Partner or credit-line billing. As a Tech Provider, each tenant pays Meta directly with their own payment method.
- WhatsApp Calling, Flows (Meta's forms), catalog/commerce, analytics dashboards and business-profile editing (later).
- Storing media files permanently. The CRM has no file storage yet, so media is fetched on demand while Meta keeps it (open question).
- Storing message history in WASI. The CRM remains the system of record, and WASI only buffers undelivered events.
- Group chats and broadcast lists (not available through the Cloud API).

## Project memory
- **Respected:**
  - The existing CRM WhatsApp pipeline is reused unchanged: inbox, leads auto-created from inbound messages, automations (`fireTrigger`), nurture (`handleInboundForFlows`), and de-duplication by `providerId`.
  - RBAC: connecting or disconnecting needs `settings:manage`; sending needs `whatsapp:send`.
  - Never commit `.env*`, `env 9` or `env 2.example`.
- **Changes:**
  - The tenant's Meta access token moves out of the CRM (`Organization.waAccessToken`) into WASI, encrypted.
  - The current paste-a-token mode stays only as a legacy path for Zeedra's own number until WASI passes App Review; then it is removed (see MEMORY open questions).
- **Known issue to keep in mind:** `git push` to riyazlive04/zeedra_crm returns 403, so commits stay local until access is fixed.

## Architecture (summary, details in ARCHITECTURE.md)
```
Tenant browser ──Connect──▶ CRM ──create session──▶ WASI ──Embedded Signup (FB JS SDK)──▶ Meta
                                                     │  code → business token, subscribe WABA, register number
CRM ◀──signed events (connection.*, message.*, template.*, account.*)── WASI ◀──webhooks── Meta
CRM ──signed API (send, templates, media)──▶ WASI ──Graph API (tenant business token)──▶ Meta
```

## Features (priority order)
| # | Feature | Why | Doc |
|---|---------|-----|-----|
| F0 | Meta Tech Provider setup | Business verification, app, Embedded Signup config, webhook, App Review. Nothing works without it. | [wasi-meta-setup](features/wasi-meta-setup.md) |
| F1 | WASI core | Service skeleton, client-app auth, Meta webhook receiver (fail-closed signature), signed outbox to the CRM with retries | [wasi-core](features/wasi-core.md) |
| F2 | Tenant onboarding (Embedded Signup v4) | Self-serve connection per tenant; token exchange, subscribe, register | [wasi-onboarding](features/wasi-onboarding.md) |
| F3 | CRM connection | Connect/disconnect button, status in Settings, `/api/webhooks/wasi` | [crm-wasi-connection](features/crm-wasi-connection.md) |
| F4 | Messaging through WASI | Send, receive and status updates for connected tenants; reuses the existing CRM pipeline | [wasi-messaging](features/wasi-messaging.md) |
| F5 | Template sync | Create and submit templates from the CRM; real Meta status; correct variable mapping (needed for App Review) | [template-sync](features/template-sync.md) |
| F6 | Inbound media | Customers send EB-bill photos and documents; today shown as `[image message]` | [inbound-media](features/inbound-media.md) |
| F7 | Account health | Quality rating, messaging limit, restrictions, token loss shown to the tenant and platform admin | [account-health](features/account-health.md) |
| F8 | Coexistence (optional) | Tenant keeps using the WhatsApp Business app on the same number | [coexistence](features/coexistence.md) |

## Build order
- **F0 runs in parallel:** start Meta Business Verification today, because it takes days to weeks.
- **Code:** F1 → F2 (needs F1) → F3 (needs F2's events) → F4 → F5.
  - Development uses Meta's free **test number** and the 10-accounts-per-7-days limit that applies before App Review.
  - F4 and F5 together cover both App Review videos: a message sent from the app, and a template created from the app.
  - F0's App Review is submitted after F5.
- **Then:** F6 → F7 → F8.
- **Reordered 2026-12-21 (user's choice):** after F1, build the send path first on Meta's test number, before F2.
  1. **F4 (WASI side):** send endpoint, plus `connect-test-number` script that registers a connection by hand.
  2. **F3 (CRM side, without Connect/Disconnect buttons):** signed `/api/webhooks/wasi`, the org's connection status, and the shared inbound pipeline.
  3. **F4 (CRM side):** `sendWhatsApp` sends through WASI.
  4. **F2**, then F3's Connect/Disconnect UI.
- **Each feature:** design doc → implement → tests (Graph API and CRM mocked with `fetch` stubs) → regression (`tests/*.test.ts` in both apps) → docs → commit → push.

## Sources
- Meta, [Become a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers)
- Meta, [Onboarding customers as a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider)
- Meta, [Embedded Signup overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview) and [implementation](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation/)
- Meta, [Hosted Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/hosted-es)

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
