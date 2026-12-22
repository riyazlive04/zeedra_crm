# L1: Show which Facebook Pages send leads

## Purpose
- The Settings card "Facebook & Instagram leads" doesn't show which Pages are connected. The tenant can't tell whether their Pages are linked without opening Wasi.
- Wasi has no endpoint that lists connected Pages (asked for in build-docs/wasi-request-pages-list-2026-12-22.md). But each Wasi lead carries `page_id` and `form_id` (wasi-answers-2026-12-21.md §6), and Zeedra currently throws them away (`pageId: ""`).
- L1 keeps those ids and lists **Pages that have sent leads**. It can't list a Page that has no submissions yet. That needs the endpoint from Wasi (L2, later).

## Architecture
- **Parse:** `wasiLeadSchema` in `src/lib/services/wasi-leads.ts` adds `page_id` and `form_id` (`idText`, so numbers become strings and missing values become null).
- **Store:** `ingestWasiLead` saves `pageId: l.page_id ?? ""` and `formId: l.form_id`. The `MetaLead.pageId` and `formId` columns already exist, so no migration is needed.
- **Read:** the Settings page (`src/app/(app)/settings/page.tsx`, integrations tab) runs one `groupBy` on `MetaLead` by `pageId` and `platform` for the org: the count, the latest `submittedAt`, and up to 3 distinct `formName`s per Page. The results go into `FacebookLeadsState.pages`. Rows with `pageId = ""` are counted as `unknownPage`.
- **Show:** `FacebookLeadsCard` adds a "Pages sending leads" list. Each row shows:
  - a Facebook or Instagram label;
  - the Page id, linking to `https://www.facebook.com/<id>` in a new tab, only when the id is all digits;
  - its form names;
  - the number of leads and the time of the last one.
  - Empty list: "No Page has sent a lead yet. A Page you connect in Wasi appears here after its first submission."
  - When `unknownPage > 0`: "N earlier leads didn't say which Page they came from."
- **Page names:** Wasi doesn't send them, so the card shows ids and form names. Names come with L2.

## Impact map
- `src/lib/services/wasi-leads.ts`: schema and ingest. Both the webhook (`lead.received`) and the catch-up use it, so both start storing the ids.
- `src/app/api/webhooks/wasi/[orgId]/route.ts`: no change; it calls `parseWasiLead`/`ingestWasiLead`.
- `src/app/(app)/settings/page.tsx`: one more query on the integrations tab. It uses the existing `MetaLead` index on `organizationId`.
- `src/components/settings/settings-panels.tsx`: `FacebookLeadsState` and `FacebookLeadsCard`.
- `prisma/schema.prisma`: only the `MetaLead` doc comment changes (it says Wasi rows have `pageId = ""`).
- Tests: `tests/wasi-leads.test.ts` (ingest), plus a test for the grouping helper.
- Not touched: lead creation, de-dup (still keyed on `wasi:<id>` and `leadgen_id`), automations, and the template builder work in progress.

## Edge cases and failure modes
- **A lead without `page_id` or `form_id`** (older Wasi or an odd payload): it's stored as `""`/null as today and counted under `unknownPage`. It never fails the ingest.
- **A numeric or oversized id:** `idText` converts it to a string and caps its length. A non-digit id is shown as text with no link, so an id can't inject a link.
- **Pre-W6 rows** (the CRM's old Lead Ads integration) already have real `pageId`s and are listed too. That's correct, since those Pages did send leads.
- **Leads Zeedra already imported:** they stay `""`. Re-fetching them is "seen" and doesn't update them. Backfilling them is out of scope: the only org with Wasi leads has 0 imported, so there's nothing to backfill yet.
- **Skipped submissions** (no phone): still a submission from that Page, so they're counted.
- **Many Pages:** shows at most 20 Pages, ordered by latest lead.
- **Same Page on FB and IG:** shown as separate rows (grouped by `platform`).

## Acceptance criteria
- AC1: A Wasi lead with `page_id` and `form_id` (string or number) is stored with those values. One without them is stored with `pageId ""` and `formId` null, and is still ingested.
- AC2: Grouping returns one row per (Page, platform) with the count, the latest time and up to 3 form names, newest first, at most 20, with blank Pages counted separately.
- AC3: The card lists those Pages. It links an all-digit id to facebook.com in a new tab, shows the empty-state text when there are none, and shows the "didn't say which Page" line when there are some.
- AC4: All existing tests for Wasi leads and the webhook still pass.

## As built (2026-12-22)
- As designed. `leadPages` lives in `src/lib/services/wasi-leads.ts` (3 queries: groupBy, distinct form names, blank count). `FacebookLeadsCard` is exported for its test.
