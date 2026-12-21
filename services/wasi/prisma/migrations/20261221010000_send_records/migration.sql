-- CreateTable
CREATE TABLE "SendRecord" (
    "id" TEXT NOT NULL,
    "clientAppId" TEXT NOT NULL,
    "idemKey" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "httpStatus" INTEGER,
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SendRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SendRecord_createdAt_idx" ON "SendRecord"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SendRecord_clientAppId_idemKey_key" ON "SendRecord"("clientAppId", "idemKey");

