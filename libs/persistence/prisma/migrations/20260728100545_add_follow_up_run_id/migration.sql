-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "followUpFromRunId" UUID;

-- CreateIndex
CREATE INDEX "Run_followUpFromRunId_idx" ON "Run"("followUpFromRunId");
