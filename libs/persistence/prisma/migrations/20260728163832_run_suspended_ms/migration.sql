-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedMs" INTEGER NOT NULL DEFAULT 0;
