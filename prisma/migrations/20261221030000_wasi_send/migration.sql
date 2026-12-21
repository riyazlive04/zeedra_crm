-- AlterTable
ALTER TABLE "Organization" DROP COLUMN "waAccessToken",
DROP COLUMN "waBusinessId",
DROP COLUMN "waPhoneNumberId";

-- AlterTable
ALTER TABLE "WhatsAppMessage" ADD COLUMN     "wasiMessageId" TEXT;

