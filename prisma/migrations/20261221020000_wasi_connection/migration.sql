-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "waConnectedAt" TIMESTAMP(3),
ADD COLUMN     "waDisplayPhone" TEXT,
ADD COLUMN     "waProvider" TEXT NOT NULL DEFAULT 'NONE',
ADD COLUMN     "waQuality" TEXT,
ADD COLUMN     "waStatus" TEXT,
ADD COLUMN     "waVerifiedName" TEXT;

-- CreateTable
CREATE TABLE "ProcessedWasiEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedWasiEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProcessedWasiEvent_createdAt_idx" ON "ProcessedWasiEvent"("createdAt");

