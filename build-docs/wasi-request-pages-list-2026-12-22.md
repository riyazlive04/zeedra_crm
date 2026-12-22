# Request for Wasi: list a tenant's connected Facebook Pages (2026-12-22)

## Why
- Zeedra's Settings should show which Facebook Pages (and Instagram accounts) a tenant has connected in Wasi for lead forms. Today the tenant can't see this without logging in to Wasi.
- Zeedra now reads `page_id`/`form_id` from each lead, but that only reveals a Page after its first submission. A Page that's connected but has no leads yet is invisible.
- This follows on from our earlier item "Facebook Pages in the partner flow" (wasi-requests.md §3.3, reply §1.2), which is still waiting on the Wasi owner. This read-only endpoint is independent of it and smaller.

## What Zeedra needs
1. `GET /api/v1/pages` with the tenant's API key. It should return every Page connected for lead forms:
   ```json
   { "pages": [ { "page_id": "112233445566778", "name": "KL Solar", "instagram_id": "1784...", "instagram_username": "klsolar", "lead_forms": true, "connected_at": "2026-12-20T10:00:00Z" } ] }
   ```
2. The same error shape as `/api/v1/leads` (401/402, and 403 when lead forms aren't enabled).
3. Optional: a `pages.updated` webhook when a Page is connected or removed, so Zeedra can refresh without polling.

## Please confirm
- That `page_id` and `form_id` are always present on `lead.received` and `GET /api/v1/leads` items, as in your 2026-12-21 answer.
