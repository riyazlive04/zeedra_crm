# Architecture (build-docs)

App-wide architecture: see [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md). This file covers the shading subsystem and WASI (planned).

## WASI: WhatsApp Tech Provider service (planned, see PLAN.md)
- **Where:** `services/wasi/`, a separate deployable (Next.js 15, Prisma, its own Postgres) on a public HTTPS domain. It is the only system holding Meta secrets and tenant business tokens (AES-256-GCM).
- **Boundaries:**
  - WASI owns everything Meta-facing: Embedded Signup, token exchange, the webhook, Graph API calls, and template and media proxying.
  - The CRM owns business data: leads, messages, templates, automations, nurture. It never calls Meta for WASI tenants.
- **CRM → WASI:** REST `/v1/...` authenticated with an API key plus an HMAC (`X-Wasi-Timestamp`, `X-Wasi-Signature`), with idempotency keys on sends.
- **WASI → CRM:** signed events to `/api/webhooks/wasi` through an outbox with retries. Types: `connection.*`, `message.received`, `message.status`, `template.status`, `account.health`. De-duplicated by `X-Wasi-Event-Id`.
- **Tenant mapping:** `ClientApp` + `externalOrgId` (CRM `Organization.id`) → `Connection` (WABA, phone number id, token).
- **One inbound pipeline:** `processWaChange(orgId, value)` in the CRM is used by both the legacy webhook and WASI events.
- **Transport per org:** `Organization.waProvider` is `WASI` or `NONE`. `NONE` with a saved token means legacy direct mode (only until App Review passes); without a token, messages are simulated with a wa.me fallback.
- **CRM receiver:** `/api/webhooks/wasi`, under the middleware's public `/api/webhooks` prefix.

## Shading subsystem
- `src/lib/solar/shading.ts`: pure TS, no DOM. Projection (lat/lng → local metres), layout (`buildScene`), sun position, ray casting, `instantShading`, `shadowPolygons`, `annualAnalysis`.
- `src/components/design/editor.tsx`: state, modes, results modal, CSV/print report.
- `src/components/design/map2d.tsx`: Leaflet 2D map (zones, blockers, modules, shadows).
- `src/components/design/view3d.tsx`: Three.js 3D view with real-time shadow maps.
- `src/components/design/sun-controls.tsx`: date/time sliders, sun-path diagram.
- `src/lib/solar/analysis-client.ts`, `analysis-job.ts`, `shading.worker.ts`: off-main-thread annual analysis with main-thread fallback.
- `/api/designs/climate`: NASA POWER monthly GHI per site.

## Data flow
DesignData (JSON, saved on Design row) → `buildScene` → Scene (panels + obstructions)
→ live: `instantShading` + `shadowPolygons` → map colours/shadows
→ annual: `createAnalysisClient().analyse` → `shading.worker.ts` → `runAnalysisJob` → `annualAnalysis` → heatmap, results, report; loss % + kWh saved on Design.
