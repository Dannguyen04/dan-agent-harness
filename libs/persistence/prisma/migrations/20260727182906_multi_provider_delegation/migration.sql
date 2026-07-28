-- AlterTable
ALTER TABLE "AgentVersion" ADD COLUMN     "credentialRef" TEXT;

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "delegatedFromRunId" UUID,
ADD COLUMN     "delegationDepth" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Run_delegatedFromRunId_idx" ON "Run"("delegatedFromRunId");
