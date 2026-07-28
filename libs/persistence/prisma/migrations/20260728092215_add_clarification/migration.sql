-- CreateEnum
CREATE TYPE "ClarificationStatus" AS ENUM ('PENDING', 'ANSWERED');

-- AlterEnum
ALTER TYPE "RunStatus" ADD VALUE 'AWAITING_INPUT';

-- CreateTable
CREATE TABLE "Clarification" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "options" TEXT[],
    "allowFreeText" BOOLEAN NOT NULL DEFAULT true,
    "answer" TEXT,
    "status" "ClarificationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),

    CONSTRAINT "Clarification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Clarification_runId_status_idx" ON "Clarification"("runId", "status");

-- AddForeignKey
ALTER TABLE "Clarification" ADD CONSTRAINT "Clarification_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;
