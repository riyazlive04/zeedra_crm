# Testing

## Strategy
- Engine logic: vitest unit tests named `F<n> AC<m>: ...` to map to feature acceptance criteria.
- UI-only criteria (legend, print preview, worker responsiveness): manual check in the running app, recorded here.
- Regression set for shading features: `tests/shading.test.ts`, `tests/engine.test.ts`.

## Baseline (2026-12-07)
- `tests/shading.test.ts`: 14/14 pass.

## Results per feature
### F1 Correct shadow outlines (2026-12-07)
- New: `F1 AC1` (L-shaped notch lit, behind arm shaded), `F1 AC2` (rectangle == swept hull on a 0.37 m grid), `F1` sun at horizon → none.
- Regression: shading 17/17, engine 13/13. `tsc --noEmit` clean.
- AC3 (manual): shadows pane present, opacity 0.38, z-index 399, below zones/panels. No failures found.

### F2 Clear shading modes and legends (2026-12-07)
- New: `F2 AC3` night summary, open roof at noon, summary averaging/removed modules, `F2 AC2` legend colour per cell-group count.
- Regression: shading 21/21, engine 13/13. `tsc --noEmit` clean.
- Manual (temporary "Shading QA" design, L-shaped block east of a 72-module roof): AC1 one mode at a time; AC2 legend shows; AC3 19:00 → "sun is below the horizon"; AC4 hover → "6:7 · 98.6% solar access · 822 kWh/yr". Even shadow opacity also confirmed for F1 AC3.

### F3 Professional shade metrics (2026-12-07)
- New: `F3 AC1`–`AC6` + southern-hemisphere reference plane.
- Regression: shading 28/28, engine 13/13. `tsc --noEmit` clean.
- Sanity values (Chennai, 12 m roof): south 13° TOF 1.00; north 30° TOF 0.78; east 10° TOF 0.97; SE tower: TSRF 0.94, horizon peak 105–135°, Dec loss 36–54% at 9–11 am vs ≤1% at 2–4 pm, shade-free 9–3 = 4% of modules.

### F4 Results view and printable report (2026-12-07)
- New: `F4 AC4` horizonPath rings/position/empty; loss bins cover all values.
- Regression: shading 30/30, engine 13/13. `tsc --noEmit` clean.
- Manual: AC1 results modal shows 5 KPIs, monthly chart, month×hour table + legend, sun path with obstruction horizon, most-shaded table (zone table only shown with >1 roof). AC2 report portal is a direct `body` child, chart renders static (animation off) at 680 px; checked via a stubbed `window.print` preview (real dialog not opened: blocks automation). AC3 CSV columns added (code review).
- Found and fixed: map legend/toolbar (z 500) drew over editor modals (z 70) → modal z 1100 (pre-existing bug).

### F5 Background simulation (2026-12-07)
- New: `F5 AC1` job == direct run, `F5 AC2` malformed design → `{ error }`, main-thread fallback without Worker, crashed worker re-runs pending jobs locally and isn't retried, out-of-order replies matched by id.
- Regression: shading 35/35, engine 13/13. `tsc --noEmit` clean.
- AC3: `next build` exit 0; worker emitted as its own chunk. Only warning is pre-existing (`jose` CompressionStream in Edge middleware).
- AC4 (browser, 72-module QA design): worker created after the 400 ms debounce, reply after ~1.16 s, PerformanceObserver logged **no long tasks** on the main thread.
- Note: running `next build` while `next dev` is up corrupts the dev `.next`; stop dev and `rm -rf .next` first.

### Fix: coordinate entry (2026-12-07)
- New `tests/coords.test.ts` (AC1–AC5): decimal/letter/DMS/typographic formats, southern & western hemispheres, swap hints, invalid values, addresses stay addresses, Google/Apple/OSM links, short links.
- Failures found: (1) `N13.0827 E80.2707` → null: the first value took the second value's letter → fixed with a letters-first pattern tried first. (2) Two test mistakes corrected: `200, 300` has no decimals so it is an address by design (test now uses `200.5, 300.1`); `91.5, 80.2` swapped is valid, so a hint is right (test now expects it; `95.5, 200.1` checks the no-hint case).
- Full suite 154/154. `tsc --noEmit` clean.
- AC6 (browser): new-design form pinned DMS (13.082694, 80.270694) and a Google place link (13.0827, 80.2707) exactly; `80.2707, 13.0827` showed the hint and "Use this" fixed pin + input; new-lead form same; 0 geocode requests in both.

### Fix: coordinate entry, follow-up (2026-12-08)
- Probe of real-world inputs found gaps: labelled (`Lat: …, Long: …`), Android `geo:`, Google `/dir//lat,lng` links (wrongly "no coordinates"), GPS DMS with spaces or d/m/s letters, trailing comma, `/` and `|` separators → all fixed; 6 new tests incl. "addresses with unit-like letters stay addresses".
- End-to-end (script against the local server, demo seed account): 8 inputs parsed → `POST /api/designs` → `GET` → saved lat/lng and editor centre compared, editor page 200, design deleted. Found: (1) DMS values lost their 17th digit in storage (≈1e-15°) → DMS now rounded to 8 decimals (~1 mm), result 8/8 exact; (2) server accepted `0, 0` → `createSchema` refine, now HTTP 400. 0 temporary designs left.
- Test change: three DMS assertions demanded 9 decimals; intended precision is now 8, so they check 7 (±0.05 mm). Full suite 160/160, `tsc` clean.
- Browser check not possible this session: the connected Chrome ("Browser 2") runs on another computer whose localhost:3000 is a different app; the tab then left the automation group. Client wiring was browser-verified on 2026-12-07.

## WASI (services/wasi)
- Run: `cd services/wasi && npx prisma generate && npm test` (vitest, SQLite `prisma/test.db` rebuilt by `tests/global-setup.ts`).
- The setup deletes only `services/wasi/prisma/test.db` and runs a plain `db push`. Prisma blocks `db push --force-reset` when an AI agent runs it, and that guard is deliberately not bypassed.
- Meta and the CRM are simulated: signed `Request` objects are sent to the route handlers, and `fetch` is stubbed for event delivery.

### WASI F1 core (2026-12-21)
- 33/33 pass: `crypto.test.ts` 13, `meta-webhook.test.ts` 7, `outbox.test.ts` 8, `client-auth.test.ts` 5. Passed on the first run.
- AC1 queues 3 events (2 messages, 1 status); Meta retries add nothing. AC2: unsigned, wrongly signed and secret-unset requests get 401; bad JSON 400. AC3 handshake. AC4 encryption round-trip, tamper, truncated tag, wrong key. AC5 key, signature, ±5 min skew. AC6 signed delivery, 500 and network-error retry, backoff, 2 parallel runs give 5 sends for 5 events, dead after 72 h, purge after 7 days.
- Manual `next start` check: without `WASI_ENC_KEY` the server first stayed up answering 500. Fixed to exit with code 1 and a clear message (`lib/startup.ts`). With the key, `/api/health` returns 200 and an unsigned webhook gets 401.
- Regression: CRM suite 160/160; root `tsc` clean (`services` excluded); WASI `tsc` and `next build` clean.

### WASI F4 send path, WASI side (2026-12-21)
- 57/57 WASI tests (+24): `messages.test.ts` 18, `connections.test.ts` 6.
- Covered: text, template and interactive pass-through; idempotent replay, key reused with a different body, two identical requests at once giving one send; network failure is final for its key; tenant isolation across client apps (404); NOT_CONNECTED 409; 7 validation cases; Meta 131047 passed through; 190 sets TOKEN_INVALID and emits an event without the token. Test number: number/WABA check, encrypted token, reconnect updates, refused when Meta rejects the token or another org owns the number.
- First run: 2 failures, caused by the tests. Their fetch stub handed back one `Response` object for every call, and a body can only be read once. Fixed by creating a fresh response per call; the code under test was unchanged.
- WASI `tsc` clean.

### CRM F3 crm-wasi-connection, without Connect/Disconnect (2026-12-21)
- CRM tests now have a throwaway SQLite database (`tests/global-setup.ts` → `prisma/test.db`), and `server-only` is aliased to an empty module for tests.
- `tests/wasi-connection.test.ts` 13: signature (fresh, wrong secret, ±6 min, secret unset, route 401), id/header mismatch 400, connection.created/updated/removed, event replay ignored, unknown org ignored, malformed payload 400 and not recorded; inbound through the real pipeline (lead created, reused, wamid stored once); receipts never downgrade and never touch another org's message; settings form refused (409) for a WASI org.
- First run: 1 failure. A malformed connection payload made the route throw (ZodError) instead of answering. Fixed in the route (`safeParse` → 400 with details); the test's expected status changed from 500 to 400, and what it checks stayed the same.
- Regression: full CRM suite 173/173 (160 existing). `tsc` clean.

### CRM F4 send through WASI (2026-12-21)
- `tests/wasi-send.test.ts` 9: signed POST with Idempotency-Key = message id; text, template (ordered parameters) and interactive payloads; **contract test**: CRM payloads pass WASI's real `sendSchema`; 131047 explanation; WASI 409 gives FAILED plus a wa.me link; WASI unreachable or not configured gives FAILED; regression: legacy Graph path (with `messaging_product`) and SIMULATED unchanged.
- First run: 1 failure, caused by the test. Its stub returned the same message id for 3 sends, which the unique `providerId` rejected. Meta never reuses ids, so the stub now returns a unique id per call; the code was unchanged.
- Regression: CRM 182/182; WASI 57/57 after moving the validator into `send-schema.ts`; both `tsc` clean; CRM `next build` passes. The first build printed "Compiled with warnings" once, and a second build did not reproduce it.
- **Live check on Meta's test number not done yet.** It needs the Meta app's test token and IDs, and a public HTTPS URL for replies.

### W1 wasi-cleanup (2026-12-21)
- Gateway removed. `tests/wasi-send.test.ts` (gateway contract) and `tests/wasi-connection.test.ts` (old route) are replaced by:
  - `whatsapp-inbound.test.ts` (5): pipeline scenarios unchanged, now calling `processWaChange` directly, plus the connection helper and the Settings 409.
  - `whatsapp-send.test.ts` (3): legacy send, the 131047 message, simulated.
  - `secret-box.test.ts` (6): AC2 round-trip, fresh IV, tamper, truncated tag, wrong key, missing or short key.
- All passed on the first run. CRM 174/174.
- `tsc` first failed only on stale `.next/types` from an earlier build that pointed at the deleted route; a rebuild regenerated them and `tsc` is clean. A clean `next build` passes.
- AC1: config files identical to before the gateway work (`git diff ce1854b~1` empty for `.gitignore`, `tsconfig.json`, `.dockerignore`, `set-db-provider.mjs` and `ci.yml`); no references to `services/wasi`, `WASI_API_KEY` or `WASI_SIGNING_SECRET` remain in code or config.

### W2 wasi-connect (2026-12-21)
- New `tests/wasi-connect.test.ts` (24), named by AC: AC1 URL/state hash/expiry, telecaller 403, 503 unconfigured; AC2 exact exchange body, sealed key and secret, audit, no secrets in the page or the Settings view; AC3 unknown, missing, reused and expired state make no call, `access_denied`; AC4 `invalid_grant`, `invalid_client`, `invalid_request`, 5xx, bad shape and network error each called once, secret and code not logged; AC5 401, 402, 200 refresh with the tenant's Bearer key, unreadable key, network trouble, never connected; AC6 wipe and audit, telecaller 403.
- `whatsapp-inbound.test.ts` updated to the new fields (`wasiStatus`).
- All passed on the first run. CRM 198/198 (15 files). `tsc` clean; `next build` passes.
- Not yet tested against live Wasi: needs `WASI_PARTNER_SECRET` and the registered callback URL.

### W3 wasi-webhook (2026-12-21)
- New `tests/wasi-webhook.test.ts` (20), named by AC: AC1 create, match, replay, button title, media placeholder, mapper rejects bad data; AC2 missing, wrong, garbage and unprefixed signatures, tampered body, unknown or unconnected org, another tenant's secret, malformed → 400; AC3 delivered → read, late delivered ignored, failed with error, other org untouched, unknown wamid; AC4 failure → 500, not recorded, redelivery stored; AC5 account_update stored and in the view, other events not recorded.
- One failure, a test bug: AC4 used `vi.spyOn` on a Prisma delegate, which broke the original `create` after the mocked rejection. It now fails `createLead` once through a module mock. The route was not changed.
- CRM 218/218 (16 files). `tsc` clean. `next build` skipped because the user's `next dev` was running (they share `.next`). The dev server compiled the route and answered 404 for an unknown org.

### W4 wasi-send (2026-12-21)
- `tests/whatsapp-send.test.ts` rewritten (33), named `W4 AC<n>`: AC1 exact text / template (named params, `-` for empty, no language) / button bodies, URL and Bearer key, 201 stores wamid + Wasi id, empty body refused; AC2 202 with and without id → QUEUED, one call; AC3 401/402/409 not-connected flip the org once, window-closed text, 400/403/404/409/502 → Wasi's message, bodiless 500, 429 retried once (seconds and epoch), 429 twice, 429 with long/missing/garbage reset, network error, missing and undecryptable key, reconnect/payment short-circuit with no call (activity logged); AC4 key A vs key B, A's 401 leaves B connected; AC5 SIMULATED, no Meta token fields or readers in `src`, legacy route gone; pacing 5 concurrent sends ≥ 1 s apart. Every test checks the key never reaches console output.
- `tests/whatsapp-inbound.test.ts`: legacy helper and Settings 409 tests dropped (code removed); connection helper now `wasiStatus === "connected"` only; pipeline tests unchanged.
- One failure, a test bug: AC4 returned the same wamid for two sends, which the unique `providerId` rejects; Meta ids are unique, so the stub now returns two.
- CRM 247/247 (16 files). `tsc` clean. `next build` passes (only the existing jose Edge-runtime warning).
- Review fixes on main: button titles are cut by character (no split emoji) and de-duplicated; new test. CRM 248/248. `tsc` clean except stale `.next/types` for the deleted route (the user's dev server was running; the next build regenerates them).

### W5 wasi-templates (2026-12-21)
- New `tests/wasi-templates.test.ts` (34), named `W5 AC<n>`.
  - AC1: exact POST body with `bodyParamExamples` and the Bearer key; name, category and language mapping; unknown variable → 400 with no call and nothing stored; local-only and inactive templates aren't submitted; PUT on a text edit; locked fields; delete in Wasi first (refusal keeps it, 404 deletes); every `leadTemplateVars` key and default-template variable has a sample; RBAC.
  - AC2: through the real webhook route with HMAC: approved and recorded, replay is a duplicate; rejected with reason, then cleared; paused/disabled per language; unknown event or template; bad signature; another tenant untouched.
  - AC3: `sendWhatsApp` payload `type` is `template` only when approved (`text` for pending, rejected or not submitted); paused is blocked before any call; `flowWarnings` uses the status.
  - AC4: invalid_template_body/params_mismatch/validation_failed messages with details; retry by saving again; unreachable; refused edit keeps the old text; 404 edit → missing → resubmitted; 401/402 and an unreadable key flip the org status.
  - AC5: id, then name matching; import; skip Authentication and malformed; missing; no duplicates on re-sync; key clash `_2`; bad answer changes nothing.
- `tests/nurture.test.ts`: the fixture now uses `wasiStatus` (the new `flowWarnings` input); assertions are unchanged.
- `tests/wasi-webhook.test.ts`: W3 asserted template events are *not* recorded, which W5 changes by design. That test now covers lead and unknown events only.
- Failures found: one test bug (two sends reused one provider id, which hit the unique constraint). The code was not changed.
- CRM 252/252 (17 files). `tsc` clean. `next build` OK (warnings as before: jose Edge, workspace root in a worktree).
- W5 review fixes: +15 tests (`W5 fix 1`–`6`): connect → sync with the new key, and a failing or thrown sync doesn't fail the connect; old `{{1}}` template can be deactivated, while text edits and re-activating are checked; unfillable imports inactive; paging via `next_cursor` / `paging.next`, while unusable, foreign-host or repeating next pages mark nothing missing; 409 delete; webhook ignores drafts and ambiguous names; draft kept, Wasi copy imported as `_2`; paused broadcast refused or held, disabled cancelled with one notification; manual send 400.
- The AC3 paused test now runs on a connected org with a sealed key, with a positive control that reaches Wasi.
- `tests/wasi-connect.test.ts`: two W2 assertions counted every fetch. They now count token-exchange calls, since the template sync after connect is intended.
- CRM 323/323 (19 files). `tsc` clean. `next build` OK.

### W6 wasi-leads (2026-12-21)
- New `tests/wasi-leads.test.ts` (16), named `W6 AC<n>`. AC1 (through the signed webhook route): one lead with mapped fields and activity; replay and changed-envelope redelivery create nothing; no phone → stored with reason; name/phone from answers, Instagram source; malformed → 400; failure → 500, claim released, redelivery creates. AC2: pages c1 → c2 → null, stores `c2`, next run resumes there; de-dup against webhook leads and by phone; 401/402 flip status and keep cursor; network error mid-run keeps the last page's cursor; 403 not_enabled; scheduler only connected orgs, one failing org doesn't stop others. AC3: schema has no `metaPage*`, migration drops them and keeps `MetaLead`; old routes/service gone, no source references.
- `tests/meta-leads.test.ts` kept unchanged: it covers `mapMetaFields`, which W6 reuses.
- `tests/wasi-webhook.test.ts` AC5: `lead.received` removed from the "acknowledged, not recorded" list. The test was wrong after W6, which handles that event; W6's AC1 tests cover it.
- CRM 234/234 (17 files). `tsc` clean. `next build` passes.
- Review fixes (2026-12-21). `tests/wasi-leads.test.ts` now has 25 tests and new `tests/wasi-leads-cron.test.ts` has 1. Added: a `leadgen_id` matching a pre-W6 row is not re-imported; the `wasi:<id>` key; webhook and catch-up copies make one row, with `leadgen_id` given to only one copy, in both orders; numeric ids, epoch `created_time`, answers as a list; id with unreadable fields → stored with reason, 200; catch-up item without an id is skipped and the cursor moves on; deadline stops after the first page and the next run resumes; the scheduler defers orgs after the deadline; cron order automations → nurture → purge → leads, with a deadline about 200 s out. The AC1 key assertion now expects `wasi:<id>` (key changed by review item 3).
- CRM 244/244 (18 files). `tsc` clean. `next build` passes.

### End-to-end: Zeedra on Wasi (2026-12-21)
- New `tests/wasi-e2e.test.ts` (9): one tenant through the real routes against a fake Wasi (routes by method and path, checks the Bearer key): connect + template sync, inbound message + replay, reply via `/api/whatsapp`, delivered → read (late receipt doesn't downgrade), approved template send then PAUSED webhook blocks the next send, Facebook lead by webhook then catch-up creates nothing, 401 → reconnect_needed and the next send skips Wasi, disconnect → webhook 404. Secrets check: partner secret only in the token body, tenant key only in Authorization headers, nothing in logs.
- No app bugs found. CRM 332/332 (20 files). `tsc` clean except stale `.next/types` for the removed routes (dev server running).
- Note: two concurrent `vitest` runs share `prisma/test.db` and fail (EPERM / missing rows). Run one suite at a time.

### W7 wasi-contract-fixes (2026-12-21)
- New `tests/wasi-contract.test.ts` (16), with payloads taken from Wasi's verified answers: AC1 revoke body and wipe, plus unreachable/401/500 → wiped with revoked false and no secrets in logs, and no call when nothing is stored; AC2 QUEUED → SENT (wamid filled) → DELIVERED → READ via `wasi_message_id`, wasi-id-only failed status, another org's same id untouched, neither id → 400; AC3 Meta id beats the name (numeric compared as string), fallback to name + language, sync stores `meta_template_id`; AC5 callback script; AC6 rejected cursor restarts once, a second 400 stops, `next_since` passed back exactly.
- `whatsapp-send.test.ts`: the 429 tests now follow the verified headers (Retry-After in seconds, X-RateLimit-Reset as epoch). Pacing is now per org, plus a cross-org test. The first pacing test failed on single-gap jitter (measured at fetch, after a DB read), so it now asserts the rate itself: 6 sends span ≥ 950 ms. Stable over 3 runs.
- `wasi-templates.test.ts`: the paging tests were removed along with the paging code; the list fixtures are bare arrays. `wasi-e2e.test.ts`: the fake Wasi serves revoke; E2E 8 checks the revoke body; the secrets check allows the partner secret and the tenant key in the revoke body only.
- CRM 346/346 (21 files). `tsc` clean except stale `.next/types` for removed routes (dev server running).

### W8 wasi-media (2026-12-21)
- New `tests/wasi-media.test.ts` (19). AC1: the file is stored with the tenant key and the caption is the text; the placeholder is kept when there is no caption; the thread API returns the file's details without the bytes; served inline with every header; text/html and SVG are served as attachments with a sanitised name; a malformed media object → message kept, no file; a redelivery → one message, one file, one download; too_large via Content-Length (body unread) and via an uncapped stream (cut off past 10 MB); too_large streamed from Wasi on demand, never copied. AC2: 502 → pending, then the cron stores it; 410 → expired, no further calls, route 410; a hanging download → webhook 200 in about 5 s, row pending (`TimeoutError`); network error / 404 up to 10 attempts → failed, then left alone; 402 flips the org, attempts not spent, another org still served, resumes after reconnect; pending > 30 days → expired; the deadline defers. AC3: another org → 404; a field-sales user who isn't assigned → 404 (200 once assigned); unknown id → 404.
- `wasi-leads-cron.test.ts` (W6): it mocks the DB, so it now also mocks `retryPendingMedia`. It asserts that the media step runs last with the lead import's deadline.
- All passed on the first run. CRM 365/365 (22 files). `tsc` is clean and `next build` passes.
- Review fixes (24 tests now): removed the 10-attempt `failed` test; added backoff (no fetch inside the 360 min window, a fetch after it, attempts 16 still pending), the webhook budget (fake Date + a 7.5 s flow → no fetch, row pending), compare-and-set (a late 502 leaves a stored file stored), Content-Length under the cap with an over-cap stream → too_large, unreadable key → reconnect_needed + pending, too_large streaming with Wasi 410 → row expired + 410 and 502 → 502. The cron deadline test now uses 9 s left → deferred, attempts unchanged. Mutation check: dropping the CAS or the budget skip fails the matching test. CRM 370/370 (22 files); `tsc` clean.

### fix whatsapp-thread (2026-12-22)
- Reproduced locally: a simulated Wasi text + photo for a new lead, then opening the thread → error page, console "destroy is not a function" in `<WhatsAppThread>`. After the fix: the thread shows the text, the photo ("Downloading…") and the welcome automation, no console errors.
- New `tests/effect-returns.test.ts`: scans `src` for an expression-bodied `useEffect` that isn't a clean-up function or a state setter, plus a check that the rule flags the old line. The first run failed because of the test's own regex (`\s*` backtracked into the lookahead); fixed the regex, not the rule. CRM 372/372 (23 files).

### import-column-mapping (2026-12-22)
- New `tests/lead-import.test.ts` (17): AC1 header guessing (first column per field, unknown → skip), CSV with BOM, .xlsx built in the test (numbers stay text), .xls / broken .xlsx / header-only / 5,001 rows refused; AC2+AC4 "Contact No." → phone, skipped column not saved, source/bill/owns/segment conversion, bad row reported by number, empty rows skipped; AC5 unknown field, field twice, no phone, no name, wrong length, bad JSON → 400, > 10 MB → 413, FIELD_SALES → 403, nothing imported; AC7/AC8 notes as one "Header: value" note, duplicate's note on the existing lead, blank header → "Column N".
- All passed on the first run. Mutation check: removing the one-column-per-field rule fails AC5 "a field twice". Removing the BOM strip didn't fail: `File.text()` already drops it, so the strip was removed as dead code.
- AC3 (Import disabled until Name and Phone are matched) checked by code reading only: the connected Chrome couldn't reach the local server.
- CRM 389/389 (24 files); `tsc` clean.
- Batches + progress: +2 tests (AC9: a batch from file row 102 reports its bad row as 103, leads import across batches; `firstRow` 1 → 400). The batching loop, progress bar and Stop in the dialog are not covered by automated tests (no component test setup); checked by hand. CRM 391/391 (24 files); `tsc` clean. After rebasing onto 6f9c8c1: 407/407.

## fix(facebook-leads) wasi-account-links (2026-12-22)
- `tests/wasi-account-links.test.ts`, 16 tests mapped to AC1–AC5 of `features/wasi-account-links.md`: purpose + tenant key sent; url returned and opened unchanged (fragment kept); each Wasi error's message; 401/402 set `wasiStatus` and never answer 401; non-https url → 502; no log contains the link; blocked pop-up creates no link; card has no Wasi-app link.
- All passed first run. Regression: full suite 405/405 passed (worktree on origin/main 24731fd). `tsc --noEmit` was clean on the code but not on this test file (a log-spy type); fixed in the wasi-plan-expiry commit.
- Not tested automatically: the real Wasi/Facebook page in a browser (needs a tenant key).

### L1 Lead Pages (2026-12-22)
- New `tests/lead-pages.test.ts` (8): `L1 AC1` ids stored as text / missing → `""`+null and still a lead; `L1 AC2` grouping (count, last time, 3 newest forms, FB/IG apart, skipped submissions counted, blank Pages counted apart), max 20, org isolation; `L1 AC3` card renders empty state, facebook.com link in new tab for digit ids, no link for non-digit ids, unknown-Page line (singular/plural).
- Test setup: Vitest compiles JSX in classic mode, so the test sets `globalThis.React`.
- Regression: wasi-leads 25, wasi-webhook 25, wasi-e2e 9, wasi-leads-cron 1, meta-leads 4; full suite 380/380 on this commit alone (445/445 with the uncommitted template work); `tsc --noEmit` clean. No failures in feature logic.

## feat(wasi-plan-expiry) (2026-12-22)
- `tests/wasi-plan-expiry.test.ts`, 12 tests for AC1–AC5: dates stored, missing field kept, unreadable → null; payment_needed → connected after a 200, then included in the lead catch-up; 402/network keep the status; deadline defers; blocked first, reconnect_needed skipped; notice texts (trial in IST, plan, past, >3 days, no dates, payment_needed never says "lost"); banner gated on settings:manage.
- `tests/wasi-leads-cron.test.ts` updated on purpose: the order now includes the account check before the lead import, with a 30 s budget.
- All passed first run. Full suite 427/427, `tsc --noEmit` clean.
- Not tested automatically: how the banner looks in a browser.
- Fix for the production 504 (bulk import): new `tests/lead-import-speed.test.ts` (8), a tenant provisioned like production (welcome rule) with WhatsApp connected and DB queries counted: AC10 100 new leads ≤ 15 queries, no WhatsApp/task/automation run; 100 duplicates ≤ 6 queries; codes continue the sequence; round-robin 9 leads → 3/3/3 with one "3 new leads" notification each; same phone twice → 1 + 1 duplicate, both notes; bad phone → row error. AC11 checkbox on → welcome sent + task. AC12 bulk vs createLead: same score, breakdown, qualification, stage, sizing, timeline (automations off for both).
- Failures while writing: names "A"/"B" (schema needs 2 characters, test data fixed); AC12 compared timelines including "Automation:" entries and then a +7 engagement score from a successful welcome send — both the rule's doing, so the comparison now switches automations off for both (not a scoring difference). A fixed fake `meta_message_id` collided on the unique `providerId`; the fake now returns unique ids. Mutation: dropping the round-robin memory fails the 3/3/3 test.
- CRM 435/435 (28 files); `tsc` clean.

### fix wasi-webhook fast ack (2026-12-22)
- New `tests/wasi-webhook.test.ts` "wasi-webhook-fast-ack" AC1–AC5: answer before slow flow/notify/media (each stubbed 1.5 s, answer < 1 s, none called yet); duplicate and post-dedupe redelivery run flows once; failing activity step logged as `[wasi] after-work failed activity <org> <wamid>`, notify and flows still run; message.status updates the row before the answer; bad signature 401 with no after-work.
- `tests/after-setup.ts` (vitest setupFiles) queues `after()` tasks; `settleAfter()` runs them. The existing route helpers in wasi-webhook and wasi-media settle after each delivery.
- Changed test: wasi-media "budgeted from arrival: after a 7.5 s flow there is no fetch" asserted the removed 8 s budget. It is now "a 7.5 s flow before it still leaves time to store the file".
- Result: full suite 440/440 (28 files) on origin/main c0bfcae + this fix, in its own worktree with its own `npm ci`. A shared node_modules gave false Prisma failures, because another session regenerates the client from a different schema.

### T1 template-builder (2026-12-22)
- Tests in `tests/wasi-templates.test.ts` by AC: AC1 (text header + footer + URL/quick-reply buttons + samples reach Wasi; phone_number; sample overrides built-in; 10-button max set; `customVariables`), AC2 (multipart upload, JPEG/MP4/PDF sniffed, file re-sent on PUT, file replaced, link instead of file, NONE/TEXT clears file), AC3 (26 refusal cases incl. `{{1}}`, start/end variable, 11 buttons, wa.me, api.whatsapp.com, http, 5-digit phone, TEXT header without text, private-host links, >4 MB, wrong bytes, bad multipart, PATCH checked), AC4 (auto key, `_2`/`_3`, typed key 409), AC5 (body-only byte-identical POST/PUT), AC6 (sync imports header/buttons/samples active; `{{1}}` inactive), Contract (no `headerMediaData` in responses, header route inline/attachment/404/403, send refuses missing custom value, automations/flows/broadcasts refuse custom-variable templates).
- QA additions: interleaved URL/quick-reply/URL refused; non-Wasi org accepts a start/end variable and no sample but still refuses `{{1}}`, wa.me and 26-char button text; shared rules module unit check (`templateErrors` with/without `wasi`, `isPublicHttpsUrl`, `linkError`).
- First run: 432/434. Failures and root causes:
  - "W5 AC1: organisations not on Wasi keep templates local" → 400. Code: `assertContent` applied Meta-only rules (sample, start/end variable) to every org. Now `assertContent(c, { wasi })`; editor `templateErrors(d, { wasi })` matches.
  - whatsapp-send "W4 AC1 … empty values sent as '-'" threw "needs a value for {{phone}}". Test was wrong against the Contract: `{{phone}}` isn't a Zeedra variable, so T1 refuses it instead of sending "-". Switched it to `{{companyPhone}}`; the "-" fallback is still asserted.
- Rules now in one module (`src/lib/template-rules.ts`): header types, limits, variable name, edge/sample rules, https/private-host check, wa.me check, phone regex, button grouping. The server and the editor both use it. Grouping is now Meta's rule (at most one switch between quick replies and other buttons) on both sides.
- Browser: Claude in Chrome had 3 connected browsers and none selected, so the UI walkthrough (AC7) wasn't run. Instead, on the dev server (localhost) via the API: created a template with text header, footer, buttons and a sample; uploaded a PNG header (served back byte-identical, inline, nosniff, no-store); `{{1}}`, 26-char button, http link and wa.me were refused; the templates tab rendered both. QA rows deleted. Local `dev.db` needed `prisma db push` for the new columns.
- Final: 437/437 (23 files). `tsc --noEmit` clean. `next build` passes.
- Rebased on origin/main (with plan-expiry, import batches and the 504 fix), clean install from the lockfile: full suite passes, `tsc` clean, `next build` passes. Editor browser check (AC7) left to the owner after deploy.

### T2 template-send-values (2026-12-22)
- New tests in `tests/wasi-templates.test.ts` "T2 template-send-values": AC1 (typed `{{offer_price}}` + lead `{{name}}` reach Wasi), AC2 (missing, blank, two lines, 5 spaces, 501 characters each refused with Wasi not called and nothing stored; a lead without `{{city}}` refused naming it), AC3 (extra keys dropped, typed `{{name}}` ignored), AC4 (stored header/body/footer/buttons), AC5 (no own variables → one-click send), lead value on two lines → one line for Meta.
- Changed on purpose (the "-" stand-in is gone): whatsapp-send "W4 AC1 … empty values sent as '-'" → split into a full-values send and "T2 AC2: an empty Zeedra value refuses the send"; wasi-templates "T1 Contract: … a missing Zeedra variable still gets -" → now asserts the refusal.
- Failures found: (1) the two "paused template" tests got "needs a value" instead of "paused": code fixed, the paused check now runs before the value check. (2) Successful sends through the route answered 500: the test session's user id `u1` didn't exist, so the activity insert failed its foreign key. Test setup fixed (a real user), not the code.
- Full suite 512/512 (28 files) in a clean worktree on origin/main `ff3acde`; `tsc` clean; `next build` passes. Values form not checked in a browser (owner checks after deploy).

### T3 template-values-automated (2026-12-22)
- New describe "T3 template-values-automated" in `tests/wasi-templates.test.ts`: AC1 (automation refuses missing/blank values on create and edit; run sends the value + lead `{{name}}`; a stored Zeedra value is ignored), AC2 (flow draft saves without, activation needs it, run sends it; broadcast to two leads), AC3 (broadcast cancelled before any send, creator notified once; automation run error names `{{offer_end}}`; template edit notifies each manager once naming the active rule and flow, not the draft, and not again on a rename or when values are complete; `flowWarnings`), AC4 (no-params rules and broadcasts unchanged).
- Removed on purpose: T1's three "custom-variable templates are refused in automations/flows/broadcasts" tests (T3 replaces that rule).
- Failures found: (1) "Unique constraint failed on providerId" noise: the T3 fake Wasi reused `wamid.1`; mock now returns its own id per send (test fix). (2) Full suite only: `lead-import-speed` AC10 "expected 4 to be 0": it counted `automationRun` across the whole shared test.db, and T3 now leaves runs for its own org. Test was wrong (not isolated); now counts runs of this org's rules only, same strictness for the import. (3) AC3 "owner notified once" was missing for automations and flows: added `notifyUnfilledSteps` on template save.

### fix template-open-risks (2026-12-22)
- New describe in `tests/wasi-templates.test.ts`: clears sent on removal; no clears when parts are kept; Wasi keeping a footer → warning naming only the footer; sync lower-case button types; sync body change → one notice naming the rule (not repeated); `{{bill}}` from units, `{{salespersonPhone}}` → WhatsApp number, no bill/units → empty.
- All passed first run. Full suite 524/524; `tsc` clean; `next build` passes.

### fix template-sync-fields (2026-12-22)
- Replaced the clear/warning tests (they encoded the wrong `null` contract): removal edit PUTs only body + samples with no `null`; kept parts are re-sent; sync reads `header_type`/`header_content`/`footer_text`; a row with all parts `null` clears them locally.
- Failures found: (1) `buttons: null` from Wasi kept the old buttons (read as "not said"): code fixed, `null` now clears. (2) "T3 AC2 flow step" failed when the suite ran after 21:00 IST: the flow's default quiet hours held the send. Test was time-dependent; its flow now has no quiet hours.
- Full suite 525/525; `tsc` clean; `next build` passes.

### M1 marketing consent (2026-12-23)
- New `tests/marketing-consent.test.ts` (11): `M1 AC1` on → stored, timeline, payload `optIn {method, note}`; repeat no-op; other org untouched. `M1 AC2` off → Marketing refused before Wasi; Utility + text still send with no consent call; off → on works. `M1 AC3` unknown → payload unchanged. `M1 AC4` `consent_required` text; `contact_opted_out` → lead off. `M1 AC7` STOP/START. Input validation.
- Failure found: 2 tests failed with a unique-constraint error. Cause was the test's fake Wasi reply (same `meta_message_id` on every send; `providerId` is unique), not the feature. Fixed the stub to give each send its own id.
- Regression: full suite 29 files / 536 pass. `tsc --noEmit` clean.
- Manual after deploy (owner): lead page → WhatsApp tab → "Marketing messages" switch on/off.

### M2 marketing consent flow step (2026-12-23)
- New `tests/marketing-consent-flow.test.ts` (3): `M2 AC5` on → OPTED_IN (method other, note names the flow) and the next Marketing template carries `optIn`; off → OPTED_OUT, the template is refused before Wasi and the run fails; an unknown value fails only that step.
- Regression: full suite 30 files; 1 failure in `whatsapp-send.test.ts` W7 AC4 (pacing: 783 ms against a ≥ 790 ms bound) while the machine was busy. M2 doesn't touch send pacing; the file passed 36/36 on two reruns. Flaky timing bound, not a regression; left as is. `tsc --noEmit` clean.
- Manual after deploy (owner): flow editor → Action → "Record marketing consent".

### M3 marketing consent from lead forms (2026-12-23)
- New `tests/marketing-consent-forms.test.ts` (11): consent questions and yes answers detected; "No" or "Maybe later", `whatsapp_number`, "best time to contact" and the property-ownership question are not consent; the answer stays on the timeline and is never taken as the phone.
- `tests/wasi-leads.test.ts` +2 (`M3 AC6`): webhook form lead "Yes" → OPTED_IN, method `website_form`; "No" or no question → unknown.
- `tests/marketing-consent-flow.test.ts` +1: consent is saved before LEAD_CREATED, so the flow's first Marketing template already carries `optIn`.
- Regression: full suite 31 files / 553 pass. `tsc` clean, `next build` OK. No failures found.

### lead-direction (2026-12-23)
- `tests/lead-direction.test.ts`: 11/11 pass (AC1–AC10, plus the permission check).
- Two first-run failures were test bugs, not feature bugs: import names must be at least 2 characters ("A" was rejected), and automation task titles get " · <lead name>" appended. Fixed in the test.
- AC7 runs the migration's portable UPDATE on SQLite. The Postgres `CREATE TYPE` guard isn't exercised locally.
- Regression: full suite 32 files / 564 tests pass. `tsc --noEmit` clean. `next lint` isn't configured in the repo (pre-existing).
- Manual (UI): the create-form toggle following Source, and the badge switch. Not run in a browser this session.

### M4 marketing-consent-org (2026-12-23)
- New `tests/marketing-consent-org.test.ts` (26), named by AC: AC1, AC3–AC10 and bad input.
- Browser (Playwright, local app, fake Wasi): AC1 exact statement; AC2 unticked, Confirm disabled, unticked again on reopening; AC3 confirm; AC4 withdraw; AC7 wording changed mid-dialog → new text, unticked; AC8 outage hides Enable, Try again recovers. All pass.
- Regression: full suite 33 files / 590 pass; `tsc` clean; `next build` passes.
- Found, not caused by M4: Settings → Integrations overflows 7 px at 390 px wide (long URL in a `<code>`, Google Calendar card). Not fixed.
- Not tested: the real Wasi API. Owner to confirm, check and withdraw on a test tenant.

### flow-send-failures (2026-12-23)
- New `tests/flow-send-failures.test.ts` (22), named by AC1–AC12.
- Browser (Playwright, local app, fake Wasi): step and reason shown for 3 failed leads; retry with the cause not fixed says "Still not sent"; retry one, then Retry all → exactly 3 messages; ✕ 3 → 2 → gone.
- Regression: 34 files / 612 tests; `tsc` clean; `next build` passes. W7 AC4 (pacing) missed its bound once (150 ms against < 150) with four suites running in parallel; 36/36 on its own. Known timing-sensitive test, code untouched.
- Not tested: real late receipts from Wasi, and the real scheduler.

### fix scheduled-rules (2026-12-23)
- New `tests/scheduled-rules.test.ts` (6): 24 h + 2 h reminders, 5-day + 2-day quotation expiry, event triggers still run every rule, 3-day + 7-day no-contact, other automated messages still count as contact, a due lead behind 500 others. 4 of the 6 fail on the old code.
- Full suite 618 tests (35 files) in three parallel parts with their own databases: 617 passed, 1 timed out (wasi-webhook-fast-ack AC1, 5 s limit). That part rerun alone: 192/192. The test takes about 4.8 s with and without this fix, so it can time out on a busy machine; not changed. `tsc` clean; `next build` passes.
- Not tested: real WhatsApp sends and the real scheduler.

## facebook-pages-past-leads, 2026-12-25
- `tests/facebook-pages.test.ts` maps to AC1–AC6; AC7 = full suite, 640 passed. Typecheck and production build pass.
- Browser check against a fake Wasi: couldn't check, not connected, nothing new, needs reconnecting, pull with progress; 3 past leads added with 0 messages and 0 tasks. Desktop and 375 px.
- Found and fixed: a pull that finished before the first check never brought its leads in; "no response" rules would have messaged past leads later.

### meta-capi (2026-12-26)
- New `tests/meta-capi.test.ts` (19): AC1–AC10, plus past and repeat forms, paused token, throttling, and Facebook failing partway through a batch.
- AC11: all migrations run on in-process Postgres (PGlite): the backfill is right for old, Wasi and ID-less rows, re-running is safe, and the result matches the schema. One-off check, not in the suite.
- Regression: full suite 659 tests in 3 parallel shards, all pass; `tsc` and `next build` clean. `next lint` can't run: ESLint isn't configured in this repo.
- Fixed on the way: `wasi-leads-cron.test.ts` mocks every scheduler step, so the new step was added to it with its deadline.
- Running app: card renders, connect and disconnect work, a test without a form lead explains why, and neither the token nor any encrypted secret is in the page.
- Not tested: a real send to Meta (needs the owner's dataset and token).
