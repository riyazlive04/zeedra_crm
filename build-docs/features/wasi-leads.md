# W6: Facebook leads through Wasi

## Purpose
Facebook and Instagram lead-form submissions arrive through Wasi, which holds Meta's Lead Ads permission, so Zeedra holds no Page token. User decision 2026-12-21: retire the CRM's own Lead Ads integration.

## Architecture
- **`lead.received`** (W3) → `createLead(orgId, mapped fields, source "FACEBOOK")`, reusing `mapMetaFields` from `src/lib/meta-lead-fields.ts`. De-duplicated by the Wasi lead id.
- **Backfill and catch-up:** `GET /api/v1/leads?since=<cursor>`, called on connect and by `/api/cron/run`. The cursor (`next_since`) is stored on the org; null means caught up.
- **Connecting Pages:**
  - Until Wasi offers it inside the partner flow, Settings links to Wasi's "Connect Facebook Pages". This is the one place a tenant still visits Wasi, raised with the Wasi session.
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
