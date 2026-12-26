-- Meta Conversions API (build-docs/features/meta-capi.md). Guarded: production can differ from migration history.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "metaDatasetId" TEXT,
ADD COLUMN IF NOT EXISTS "metaCapiTokenEnc" TEXT,
ADD COLUMN IF NOT EXISTS "metaCapiError" TEXT;

ALTER TABLE "MetaLead" ADD COLUMN IF NOT EXISTS "metaLeadgenId" TEXT;
CREATE INDEX IF NOT EXISTS "MetaLead_leadId_idx" ON "MetaLead"("leadId");

CREATE TABLE IF NOT EXISTS "MetaConversionEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "stage" "LeadStage" NOT NULL,
    "metaLeadgenId" TEXT NOT NULL,
    "eventTime" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaConversionEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MetaConversionEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MetaConversionEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "MetaConversionEvent_leadId_stage_key" ON "MetaConversionEvent"("leadId", "stage");
CREATE INDEX IF NOT EXISTS "MetaConversionEvent_organizationId_status_nextTryAt_idx" ON "MetaConversionEvent"("organizationId", "status", "nextTryAt");
CREATE INDEX IF NOT EXISTS "MetaConversionEvent_claim_idx" ON "MetaConversionEvent"("claim");

-- Meta's lead id for forms already received: rows from before Wasi hold it directly, later ones only in the activity.
UPDATE "MetaLead" SET "metaLeadgenId" = "leadgenId"
WHERE "metaLeadgenId" IS NULL AND "leadgenId" ~ '^[0-9]{15,20}$';

UPDATE "MetaLead" m SET "metaLeadgenId" = a."meta"->>'metaLeadgenId'
FROM "Activity" a
WHERE m."metaLeadgenId" IS NULL
  AND a."organizationId" = m."organizationId"
  AND a."leadId" = m."leadId"
  AND m."leadgenId" = 'wasi:' || (a."meta"->>'wasiLeadId')
  AND a."meta"->>'metaLeadgenId' ~ '^[0-9]{15,20}$';
