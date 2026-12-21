-- DropIndex
DROP INDEX "Organization_metaPageId_idx";

-- AlterTable
ALTER TABLE "Organization" DROP COLUMN "metaPageId",
DROP COLUMN "metaPageName",
DROP COLUMN "metaPageToken",
ADD COLUMN     "wasiLeadsCursor" TEXT;

