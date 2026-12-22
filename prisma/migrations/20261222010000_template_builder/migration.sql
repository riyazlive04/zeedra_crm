-- AlterTable (T1 template builder: header, footer, buttons, samples)
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "headerType" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "headerText" TEXT;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "headerMediaData" BYTEA;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "headerMediaMime" TEXT;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "headerMediaName" TEXT;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "headerMediaUrl" TEXT;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "footer" TEXT;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "buttons" JSONB;
ALTER TABLE "MessageTemplate" ADD COLUMN IF NOT EXISTS "paramExamples" JSONB;
