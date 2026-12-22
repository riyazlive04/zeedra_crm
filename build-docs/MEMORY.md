# Project memory

## Decisions
- 2026-12-07: `build-docs/` created for the build workflow; existing `docs/` (architecture, user guides) stays and is not duplicated.
- 2026-12-07: Shading work keeps the existing physics (NOAA sun, ray-traced beam shading, 3 bypass-diode substrings, sky-view diffuse, NASA POWER GHI). Only outputs, drawing and UX change.
- No DB schema changes for shading metrics; only `shadingLossPct` and `annualKwh` are persisted on Design. (Plan approved as-is 2026-12-07: TSRF not persisted, report via browser print without map image.)
- 2026-12-21: WhatsApp for every tenant goes through **WASI**, the user's name for a separate service connecting to Meta as a **Tech Provider** (Embedded Signup v4). It is not a third-party BSP. Tenants pay Meta directly; no credit line. Plan pending approval.
- 2026-12-21: WASI is a separate app (user's choice). Tradeoff raised: a second deployment and service-to-service auth, in exchange for keeping Meta secrets and tokens out of the CRM and letting other products reuse it.
- 2026-12-21: The CRM stays the system of record for messages; WASI stores no message history, only an outbox of undelivered events.
- 2026-12-21: Plan approved. WASI lives in `services/wasi/` in this repo. It follows the CRM's database pattern (SQLite dev, Postgres prod), so the outbox claims events with a conditional update (lease), not `SKIP LOCKED`.

- 2026-12-21: Send path built before F2 so the full CRM ↔ WhatsApp round trip can be proven on Meta's test number. The test-number connection is registered by a script and is not a tenant feature.
- 2026-12-21: CRM `Organization.waProvider` is `NONE` | `WASI`. "Legacy" means `NONE` with a saved token, so there are no extra states. Saving the legacy form is refused while the org is on WASI.

- 2026-12-21: **Superseded:** Wasi already exists as a live gateway (`https://wasi.sirahagents.com`, handover `wasi_handover_integration.md`). The CRM must not build a gateway or hold Meta tokens; the `services/wasi` work (commits ce1854b, 8448cca) is to be removed and the CRM side reworked to Wasi's partner API. Confirmed by user.
- 2026-12-21: Requirement: the tenant must never need to switch between the CRM and Wasi. Wasi's API already covers everything after connecting. Connect, billing, Facebook Pages and disconnect still go through Wasi pages; seamless versions need Wasi changes (requests drafted for the Wasi session).

- 2026-12-21: Zeedra-on-Wasi decisions: remove the gateway (W1); retire the CRM's own Facebook Lead Ads for Wasi's leads (W6); **remove paste-a-token WhatsApp mode now** (W4), since Zeedra holds no Meta tokens; **process Wasi webhooks before answering 200**, so a failure makes Wasi retry; the handover lives at `build-docs/wasi-handover.md`.
- 2026-12-21: W2: new organisations no longer see the paste-a-token form; it stays visible only for organisations that already saved one, until W4 removes it.
- 2026-12-21: W3: Wasi account notices (account_update) are shown in Settings only, not the inbox, since inbox users cannot act on them.
- 2026-12-21: User asked for "F1–F8 end to end with 6–7 agents". Clarified: F1–F8 was the removed gateway plan; user chose W4–W6 on Wasi, and 6–7 agents despite the conflict risk. Setup: 3 builders in separate git worktrees (own test DB) with strict file ownership, 3 independent reviewers, 1 end-to-end test agent after merge; the orchestrator merges in order W4 → W5 → W6.
- 2026-12-21: Wasi send contract (from /developers): buttons are {id,title} objects; template sends have no language field and params must match exactly; 202 body and X-RateLimit-Reset format undocumented; no idempotency key for sends.
- 2026-12-21: W4–W6 decisions from the builders and reviews: send errors 401/402/whatsapp_not_connected show Zeedra's own reconnect/payment text and flip the org status once (only from connected); Facebook lead de-dup claims `wasi:<id>` and also checks Meta's leadgen_id (matches pre-W6 rows); Instagram leads keep source INSTAGRAM; templates sync on connect; only approved templates go out as templates; a running broadcast with a paused template is held and retried, with a disabled one it is cancelled and its creator notified; sync marks templates missing only after reading every page.
- Before deploying W4–W6: count production orgs still on pasted Meta tokens (W4 drops them; they must Connect WhatsApp) and have tenants connect their Facebook Pages in Wasi first (W6 removes the old Lead Ads webhook). See docs/DEPLOYMENT.md.
- 2026-12-21: Wasi answered every question (build-docs/wasi-answers-2026-12-21.md) and shipped revoke, wasi_message_id in message.status, per-key rate limits (300/min per key) and media download. Partner app `zeedra` registered; the partner secret sits in a root-only file on the Wasi server for the owner to move into Vercel and then delete.
- 2026-12-21: User approved W7 (wasi-contract-fixes). W8 media: store files in Postgres, 10 MB cap (user's choice). Billing: each tenant pays Wasi; ask Wasi for a one-time no-login pay link on 402. Wasi recommends against running Embedded Signup on Zeedra's domain (accepted: the tenant already stays in Zeedra's popup).
- 2026-12-21: User asked Wasi for all four offered items (reply in build-docs/wasi-reply-2026-12-21.md): idempotency key on sends, Facebook Pages via a partner popup, a one-time no-login pay link on 402, and Wasi template id in the status webhook plus the standard 403 shape for leads. Zeedra adopts each once Wasi confirms the exact shape.
- 2026-12-21: W8 (wasi-media) decisions:
  - Storage: `WhatsAppMedia` table, one row per message, deleted with it; bytes ≤10 MB in the database. Statuses `pending|stored|too_large|expired`; there is no `failed`. Larger files are streamed from Wasi on demand.
  - Webhook: one download try, with timeout = min(5 s, arrival + 8 s − now), skipped if under 1 s is left, so it fits inside Wasi's 10 s wait.
  - Retries: the cron retries with backoff of min(2^attempts, 360) minutes and no attempt cap. A file still pending after 30 days, or one Wasi answers 410 for, becomes `expired`.
  - Concurrency: every status write is compare-and-set on `pending`, so the webhook and the cron can't overwrite a stored file.
  - 401/402: the org's status flips, the row stays pending and no attempt is used.
  - Display: only JPEG/PNG/WebP are shown inline; everything else downloads as an attachment with `nosniff` and a sandbox CSP.
  - Access: the media route needs `whatsapp:send` plus the user's org and lead scope.
  - Wasi confirmed (2026-12-21, answer to build-docs/wasi-question-media-redirect-2026-12-21.md): the media endpoint never redirects; any change will be announced in advance; keep `redirect:"error"`.
  - Every 200 carries an exact Content-Length (Zeedra refuses over 10 MB before reading), the Content-Type from WhatsApp, an attachment Content-Disposition and `no-store`.
  - Errors: 404 `message_not_found`/`media_not_found`, 410 `media_expired`, 502 `media_download_failed`.
  - WhatsApp limits: images 5 MB, video 16 MB, documents 100 MB. So only large documents and videos over 10 MB stay with Wasi and are streamed when opened.
- Open, for the Wasi session (sent as build-docs/wasi-requests.md, 2026-12-21; also lists undocumented-behaviour questions and an idempotency key for sends): partner account creation; partner billing; Embedded Signup from Zeedra's domain; Facebook Pages in the partner flow; a revoke endpoint; per-key rate limits; Wasi `id` in `message.status`; media download. Added 2026-12-22: a connected-Pages list endpoint (build-docs/wasi-request-pages-list-2026-12-22.md).
- 2026-12-22: Owner asked why Settings doesn't show connected Facebook Pages. Wasi has no Pages-list endpoint, and Zeedra discarded the `page_id`/`form_id` Wasi sends on each lead (wasi-leads.md wrongly said it sends none). Owner chose both: L1 (features/lead-pages.md) stores the ids and lists Pages that have sent leads; L2 waits on Wasi's `GET /api/v1/pages` (request: build-docs/wasi-request-pages-list-2026-12-22.md).

## Constraints and conventions
- Typed coordinates go through `src/lib/coords.ts` only. Plain numbers need a decimal point (else they're an address, e.g. "12, 45"); letters must be on both values or neither. Swap hints only for plain numbers (letters/links fix the order) and use India's bounding box.
- TOF reference plane = tilt |latitude|, facing the equator (not a searched optimum); TSRF = TOF × solar access. Shade-free 9–3 is checked on the 12 simulated mid-month days. Horizon profile = worst module per 15° azimuth bin.
- India time: `tzOffsetFor` returns +5.5 for lng 68–98; all clock-hour features use `siteDate`/`tzOffsetFor`.
- "Shade-free window" = 09:00–15:00 local, matching the auto row-gap rule.
- Tests: vitest, `tests/*.test.ts`. Shading tests in `tests/shading.test.ts`.
- Never commit `env 9`, `env 2.example` or any `.env*` file (untracked in repo root, may hold secrets).

- Charts follow the dataviz rule "one axis": monthly loss % lives in the hour table, not a second y-axis.

- Never run `next build` while `next dev` is running (shared `.next`).
- Production (verified 2026-12-21): https://zeedra.sirahdigital.in on **Vercel**, not Hostinger. DNS: CNAME → Vercel, zone `sirahdigital.in` on GoDaddy nameservers (domaincontrol.com). `/api/health` reports db up, AUTH_SECRET/CRON_SECRET/APP_URL set, AI and Google Calendar off.
- WASI: Prisma client is generated into `services/wasi/src/generated/prisma` (gitignored), and Prisma imports go through it. Locally it runs on the root `node_modules`, while CI and deploys `npm ci` inside `services/wasi`. Its tests rebuild `prisma/test.db` by deleting that file, since Prisma refuses `--force-reset` from agents.

## Open questions
- Should TSRF be persisted on Design for the designs list / proposals? (Needs a migration; deferred.)


## Known issues
- `next build` prints "Compiled with warnings": `jose` (imported by `src/lib/session.ts` in the middleware) references `CompressionStream`, which Edge doesn't support. This predates the Wasi work; the build succeeds.
- "Meta approved" template badge only checks that a name was typed; variables map by position in the body. Fixed by F5.
- 2026-12-07: `git push` to riyazlive04/zeedra_crm fails with 403 for user Jesheeba; feature commits stay local until access is granted. Resolved 2026-12-21: Jesheeba has write access.
- 2026-12-21 production incident: `20261221050000_wasi_leads` failed on Neon (42704, `Organization_metaPageId_idx` never existed in prod) → P3009 blocked every deploy while the old code ran on the new schema. Fixed by running the migration's SQL with `IF EXISTS` in Neon and setting its `finished_at`; redeploy then applied the rest. Prod schema can differ from migration history: write drops with `IF EXISTS`. Pre-WASI copy kept as Neon branch `backup-before-wasi`.
- Production deploys = push to `main` (Vercel Git integration, `vercel-build` runs `prisma migrate deploy` first). The GitHub `docker` CI job always fails (no DATABASE_URL in CI); it does not gate Vercel.
- Shadows on the 2D map are projected onto every zone-height plane and are not clipped to roof outlines.
- 2026-12-22: KL Solar Tecj connected its number in Wasi but Zeedra shows "not connected": Wasi's new-tenant flow (signup → pay → Meta) ends on Wasi's dashboard with no Allow step, so it never redirects to `/api/wasi/callback` (3 unused `WasiConnectState` rows, no key). Zeedra code is fine (Sirah Digital connected the same day). Workaround: click Connect again; an already-connected account should go straight to Allow. Request sent as build-docs/wasi-request-partner-return-2026-12-22.md.
- 2026-12-22: Resolved. Wasi fixed its partner flow (d679e3b: goes straight to Allow; an already-connected account goes straight to Allow). For KL Solar Tecj the owner chose not to ask the tenant to log in again: Wasi issued a one-time code, and a one-off script inserted a `WasiConnectState` (as startConnect does) and called the production `/api/wasi/callback`, so the normal completeConnect stored the key. Result: connected, +91 93631 94899. Meta has blocked that WhatsApp account (#141006, payment method); sends fail until the tenant fixes it in WhatsApp Manager.
- 2026-12-22: Supersedes "process Wasi webhooks before answering 200" (2026-12-21) for messages: only receipts, lead, message row and processedWasiEvent are written before the 200; activity, notify, flows, triggers and the media try run in `after()` (Wasi waits 10 s; KL Solar Tecj's first message was redelivered). Trade-off accepted by the owner: a failed or interrupted after-step isn't retried (it wasn't before either, since a redelivery finds the message stored); media is still retried by the cron. createLead's own side effects (LEAD_CREATED trigger, notify, requalify) still run before the 200.
- 2026-12-22: Chrome's `scrollIntoView` (and scroll methods) now return a Promise. Never write an expression-bodied `useEffect(() => el.scrollIntoView())`: React treats the Promise as the clean-up and the page crashes. `tests/effect-returns.test.ts` enforces block bodies.
- 2026-12-22: Lead import: the browser parses CSV/.xlsx and posts rows + the user's column matching as JSON; the server never parses files. `read-excel-file` pinned at 9.3.29 (not `xlsx` 0.18.5: unfixed CVEs). Unmatched columns can go to a note. See features/import-column-mapping.md.
- 2026-12-22: Correction to the "Pages stay connected through Wasi's page" decision: Wasi's app page has had no Pages button since 2026-12-22, and Wasi already offers no-login one-time links (`POST /api/v1/account/links`, purposes `facebook_pages` and `pay`, built 2026-12-21). "Connect Facebook Pages" and "Pay now" now use them. Don't ask Wasi for a Pages popup or API. "See details" on a WhatsApp notice still links to Wasi's app (no link purpose for it).
- 2026-12-22: Owner decision: the line above means no Wasi popup or API for *connecting* Pages. The read-only Pages-list request (build-docs/wasi-request-pages-list-2026-12-22.md, `GET /api/v1/pages`) stays open, so Settings can list connected Pages that haven't sent a lead yet (L2).
- 2026-12-22: Answered (build-docs/wasi-answers-trial-leads-2026-12-22.md): a 7-day trial includes lead forms. During a 402 block, `lead.received` keeps arriving and leads are kept; only API calls (except account links) stop. Pages stay connected.
- 2026-12-22: wasi-plan-expiry built (owner approved): Wasi plan dates are stored apart from the CRM's own billing `trialEndsAt`. The scheduled job re-checks connected and payment_needed tenants every run so payment unblocks without anyone opening Settings. Notice from 3 days before the end date; block wording never says leads are lost (Wasi keeps them).
- 2026-12-22: Owner decision: lead import does NOT run automations by default (checkbox, off). Without them the import uses the bulk path (a few queries per 100 rows). Reason: a 754-row import hit 504s and would have sent hundreds of (failing) welcome messages and created hundreds of call tasks.
- 2026-12-22: Production DB latency looks high (~200 ms per query from Vercel `iad1`, from `/api/health` timing). Region of the Neon DB not yet confirmed; if it isn't US East, set Vercel's function region to match it (whole app is slowed). Open question for the owner.
