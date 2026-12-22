# wasi-plan-expiry: warn before a Wasi trial or plan ends; unblock after payment

## Purpose
- Zeedra didn't read Wasi's `trial_ends_at` / `paid_until`, so tenants got no warning before WhatsApp stopped. KL Solar Tecj's trial ends 2026-12-29 11:54 IST.
- After a 402, `wasiStatus = payment_needed` changed back only when someone opened Settings. Until then sends failed untried and the lead catch-up skipped the tenant.
- Wasi's answers: `build-docs/wasi-answers-trial-leads-2026-12-22.md`.

## Architecture
- Schema: `Organization.wasiTrialEndsAt`, `wasiPaidUntil` (DateTime?). These are kept apart from the CRM's own `trialEndsAt` (Zeedra billing).
- `refreshAccount` stores both from `GET /api/v1/account`. A field that is missing is left unchanged; one that is null or unreadable is stored as null.
- `refreshWasiAccounts(deadline)` (scheduled job, before the lead catch-up, about 30 s budget) re-checks every tenant on `connected` or `payment_needed`, `payment_needed` first. Paying therefore unblocks sends and the catch-up within one run. Network trouble changes nothing.
- `wasiPlanNotice(org, now)` (pure, `wa-connection.ts`):
  - `payment_needed` → "WhatsApp sending is paused until payment. Facebook leads still arrive."
  - `connected` with the end date (`trial_ends_at`, else `paid_until`) within 3 days → "Your trial/plan ends on <date, IST>. Pay to keep sending and receiving WhatsApp messages." Wording for an end date already past: "ended on".
  - Otherwise none.
- Shown on the WhatsApp card (with Pay now) and as an app-wide banner for users with `settings:manage`, linking to Settings → Integrations.

## Impact map
- `prisma/schema.prisma` + migration `20261222100000_wasi_plan_dates` (2 nullable columns, `IF NOT EXISTS`).
- `src/lib/wasi.ts` `refreshAccount` (also used by `/api/whatsapp/status`).
- `src/app/api/cron/run/route.ts`: the new step runs before the lead catch-up and shares its deadline.
- `src/lib/wa-connection.ts` `whatsappView` (Settings page, `/api/settings`, `/api/whatsapp/status`): adds `planNotice`.
- `src/app/(app)/layout.tsx` + `components/shell.tsx`: the banner list.
- `settings-panels.tsx` WhatsAppCard: the notice replaces the old payment_needed line.

## Edge cases
- `paid_until` null (offline billing) and no trial → no notice.
- Wasi keeps 402 → status stays `payment_needed`, notice stays.
- 401 during the check → `reconnect_needed` (existing behaviour); no plan notice.
- Many tenants → orgs not reached by the deadline wait for the next run.
- Impersonating → banner hidden (same as the CRM trial banner).

## Acceptance criteria
1. `refreshAccount` stores `trial_ends_at` and `paid_until`; a missing field leaves the stored value unchanged.
2. The scheduled job turns `payment_needed` back into `connected` once Wasi answers 200, and the lead catch-up then includes the tenant in the same run.
3. The notice text for: trial ending within 3 days, plan ending, already past, more than 3 days away (none), payment_needed (leads still arrive), no dates (none).
4. The banner shows for OWNER/ADMIN only.
5. No text says leads are lost.
