-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "wasiAccountNotice" TEXT,
ADD COLUMN     "wasiAccountNoticeAt" TIMESTAMP(3),
ADD COLUMN     "wasiApiKeyEnc" TEXT,
ADD COLUMN     "wasiClientId" TEXT,
ADD COLUMN     "wasiConnectedAt" TIMESTAMP(3),
ADD COLUMN     "wasiDisplayName" TEXT,
ADD COLUMN     "wasiPhoneNumber" TEXT,
ADD COLUMN     "wasiQualityRating" TEXT,
ADD COLUMN     "wasiStatus" TEXT,
ADD COLUMN     "wasiWebhookSecretEnc" TEXT;

-- CreateTable
CREATE TABLE "WasiConnectState" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WasiConnectState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedWasiEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedWasiEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WasiConnectState_expiresAt_idx" ON "WasiConnectState"("expiresAt");

-- CreateIndex
CREATE INDEX "ProcessedWasiEvent_createdAt_idx" ON "ProcessedWasiEvent"("createdAt");

