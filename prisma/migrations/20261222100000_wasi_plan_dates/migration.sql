-- wasi-plan-expiry: Wasi trial_ends_at / paid_until (build-docs/features/wasi-plan-expiry.md)
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "wasiTrialEndsAt" TIMESTAMP(3);
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "wasiPaidUntil" TIMESTAMP(3);
