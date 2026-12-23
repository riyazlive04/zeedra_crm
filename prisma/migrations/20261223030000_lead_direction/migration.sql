-- Lead direction (Inbound / Outbound). Guarded: production can differ from migration history.
DO $$ BEGIN
  CREATE TYPE "LeadDirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "direction" "LeadDirection" NOT NULL DEFAULT 'INBOUND';

-- Backfill: cold-call and exhibition leads were ones we went to.
UPDATE "Lead" SET "direction" = 'OUTBOUND' WHERE "source" IN ('COLD_CALL', 'EXHIBITION');
