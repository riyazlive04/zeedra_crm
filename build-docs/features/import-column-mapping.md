# Import: match file columns to lead fields

## Purpose
The lead import guessed columns from a fixed header list. A header it didn't know ("Customer Mobile", "Contact No.") was silently dropped, a notes column was thrown away, and only CSV was accepted. Users now see every column of their CSV or Excel file and choose where it goes.

## Architecture
- **Read (browser):** `readRows(file)` in `src/components/leads/import-modal.tsx`. CSV → `parseCSV`; `.xlsx` → `read-excel-file/browser` (first sheet, loaded on demand, `parseNumber` keeps numbers as text so phones and PIN codes don't become floats; dates → `yyyy-mm-dd`). Checks before upload: .csv/.xlsx only, ≤ 5 MB, ≥ 1 data row, ≤ 5,000 rows, ≤ 200 columns.
- **Match (browser):** one row per column: header, 2 sample values, a select: "Don't import", a lead field, or "Add to notes". Pre-filled by `guessMapping` (`src/lib/lead-import.ts`). A lead field can be picked for one column only; "Add to notes" for any number. Import stays disabled until Name and Phone are matched.
- **Automations checkbox** (off by default): "Send the welcome message and run automations for new leads".
- **Off → bulk path** `importLeads` (`src/lib/services/leads.ts`): 100 rows per request, ~10 queries per batch whatever its size: one lookup of existing phones, settings, assignees (`assigneePicker`, in-memory round-robin / least-loaded), one counter bump for all codes (`nextLeadCodes`), `createManyAndReturn` with the score/qualification/sizing/stage from `qualify` (shared with `requalify`), one `activity.createMany` (created, qualification, temperature, stage, notes, repeat enquiries), one notification per assignee per batch. No triggers: no welcome message, tasks or flows.
- **On → per-lead path** (`createLead` + automations), 5 rows per request.
- **Import (batches):** the dialog sends batches (header + batch + `firstRow`, the file row number of the batch's first row, so errors name file rows) and shows "N of M rows (P%)" with a progress bar. "Stop after this batch" or closing the dialog stops before the next batch; rows already sent stay imported. A failed request stops the import and shows what was imported before it.
- **Import (server):** `POST /api/leads/import` with JSON `{rows, mapping, source, firstRow}`, `maxDuration` 60 s. Body ≤ 10 MB (413). `importSchema` checks known targets, one column per field, name + phone, `mapping.length === rows[0].length`. `rowToLead` converts each row (same conversions as before), then `leadCreateSchema` → `createLead`. Notes columns become one `NOTE` activity, "Header: value" per line (≤ 4,000 chars), on the new lead or on the existing one for a duplicate.
- Fields: name, phone, alternate phone, email, address, city, district, state, PIN code, source, campaign, segment, monthly bill, monthly units, owns property.

## Decisions
- The browser parses the file; the server only receives rows as JSON. A malicious .xlsx (zip bomb) can only hurt the uploader's tab, and the server needs no Excel parser.
- The old multipart CSV upload is removed: the dialog was its only caller.
- 2026-12-22 production 504: a 50-row batch timed out. Measured locally: a new lead = 27 queries + 1 WhatsApp call, a duplicate = 3 queries. Production's `SELECT 1` health check suggests ~200 ms per query (functions in `iad1`; DB region unknown), so a batch of new leads took minutes. Fix: the bulk path (round trips per batch, not per lead) and automations off by default (owner's decision: imports shouldn't send hundreds of welcome messages; failed sends still cost time and leave failed messages and tasks).
- Bulk-path notifications: one per assignee per batch ("N new leads assigned to you") instead of one per lead.
- Batches: one request for a whole file ran every lead's scoring, assignment and welcome automation in one call and could pass Vercel's time limit on large files, cutting the import off midway. One audit entry per batch.
- `read-excel-file` pinned at 9.3.29 (npm `xlsx` 0.18.5 has unfixed CVEs; `exceljs` unmaintained since 2024). New releases come out almost daily, so a week-old one is pinned.

## Impact map
- `src/app/api/leads/import/route.ts`: JSON body, mapping, notes.
- `src/components/leads/import-modal.tsx` (new, moved out of `lead-filters.tsx`).
- `src/lib/lead-import.ts` (new): fields, guessing, schema, row conversion.
- `src/lib/services/leads.ts`: `qualify` extracted from `requalify` (same results, shared), `pickAssignee` → `assigneePicker`, new `importLeads`. `createLead` behaves as before (all other callers: forms, API, WhatsApp, Wasi leads, field app).
- `src/lib/counter.ts`: `nextSequence(…, n)`, `nextLeadCodes`.
- `package.json`: `read-excel-file` (browser bundle only, loaded when an .xlsx is chosen).

## Edge cases and failure modes
- Duplicate or blank headers: columns are identified by position; a blank header shows as "Column N".
- A mapping that doesn't fit the rows (tampered request): 400, nothing imported.
- Empty rows are skipped; bad rows are listed by row number and the rest import.
- `.xls` (old Excel) is refused with "Choose a .csv or .xlsx file"; a broken .xlsx → "couldn't be read".

## Acceptance criteria
1. AC1: after choosing a CSV or .xlsx file, every column is listed with sample values and a guessed field.
2. AC2: a column set to "Don't import" is not saved.
3. AC3: Import is disabled until Name and Phone are matched; one field can't be picked twice.
4. AC4: the server imports using the chosen matching (e.g. "Contact No." → phone).
5. AC5: an invalid matching (unknown field, duplicate, missing name/phone, wrong length), bad JSON or an oversized body → 4xx and nothing is imported.
6. AC7: a notes column is saved as a note on the lead (on the existing lead for a duplicate).
7. AC8: any number of columns can be set to "Add to notes".
8. AC9: rows are sent in batches with progress; errors keep the file's row numbers; Stop ends the import after the current batch.
9. AC10: without automations, 100 new leads take ≤ 15 queries and 100 duplicates ≤ 6; no WhatsApp call, task or automation run; codes consecutive; round-robin even across a batch; a phone repeated in a batch → one lead + one duplicate; an un-normalisable phone → row error.
10. AC11: with the checkbox on, the welcome rule runs (WhatsApp attempted, call task created).
11. AC12: the bulk path stores the same score, qualification, stage, sizing and timeline as createLead (automations off for both).
