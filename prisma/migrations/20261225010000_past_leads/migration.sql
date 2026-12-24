-- L2: past lead-form submissions pulled from Meta (no automations). Guarded: production can differ from migration history.
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "pastLead" BOOLEAN NOT NULL DEFAULT false;
