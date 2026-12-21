-- AlterTable
ALTER TABLE "MessageTemplate" ADD COLUMN     "metaTemplateId" TEXT;

-- CreateIndex
CREATE INDEX "WhatsAppMessage_organizationId_wasiMessageId_idx" ON "WhatsAppMessage"("organizationId", "wasiMessageId");

