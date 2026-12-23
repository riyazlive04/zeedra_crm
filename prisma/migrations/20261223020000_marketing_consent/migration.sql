-- M1: marketing consent per lead. IF NOT EXISTS: production can differ from migration history.
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "marketingConsent" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "marketingConsentMethod" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "marketingConsentNote" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "marketingConsentAt" TIMESTAMP(3);
