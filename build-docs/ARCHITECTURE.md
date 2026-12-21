# Architecture (build-docs)

App-wide architecture: see [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md). This file covers the shading subsystem and the Wasi integration.

## WhatsApp and Facebook leads through Wasi (in progress, see PLAN.md)
- **Wasi** (`https://wasi.sirahagents.com`, separate product) is the gateway. It holds every Meta token, the Embedded Signup flow and the Lead Ads permission. Zeedra holds no Meta token. Contract: `build-docs/wasi-handover.md`.
- **Per tenant (Organization):** the Wasi client id, API key and webhook secret, encrypted with `src/lib/secret-box.ts` (`DATA_ENCRYPTION_KEY`).
- **Zeedra → Wasi:** REST `/api/v1/*` with `Authorization: Bearer <tenant API key>` (send, templates, account, leads). Connecting uses a partner code exchange at `/api/partner/token` with `WASI_PARTNER_SECRET`.
- **Connecting (W2):** Settings → `POST /api/whatsapp/connect` (one-time state, stored as sha256 with a 15-minute expiry) → Wasi signup page in a popup → `GET /api/wasi/callback` → server-side code exchange → key and secret stored sealed → popup tells Settings and closes.
- **Wasi → Zeedra:** `POST /api/webhooks/wasi/{orgId}`, with `x-wasi-signature-256` = HMAC of the raw body with that tenant's secret. Processed before answering 200; de-duplicated with `ProcessedWasiEvent`.
- **One inbound pipeline:** `processWaChange(orgId, value)` in `src/lib/whatsapp-inbound.ts` (lead match/create, message store, receipts that never downgrade and stay within the org, nurture flows, automations).
- **Disconnect (W7):** `POST /api/partner/revoke` (partner secret + tenant key) first, then the stored values are wiped; if Wasi can't be reached Zeedra still wipes them and tells the admin.
- **Connect popup (W7):** Wasi's pages cut `window.opener`, so the Settings tab polls `/api/whatsapp/status` (3 s, and on focus) while connecting; the callback page closes itself.
- **Sending (W4):** `sendWhatsApp` in `src/lib/whatsapp.ts` → `POST /api/v1/messages` (text, template with named params, reply buttons), paced to ≤5/s per organisation (Wasi's limit is 300/min per tenant key; per server instance). Queued (202) sends get their ticks through `wasi_message_id`. `wasiStatus` connected → Wasi; reconnect_needed / payment_needed → FAILED without calling Wasi; never connected → SIMULATED with a wa.me link. Paste-a-token mode and `/api/webhooks/whatsapp` are removed.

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
