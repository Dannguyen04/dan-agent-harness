-- Phase 4 (memory): semantic recall storage for PostgresMemoryManager.recall()/write()
-- and the vector_search tool. Requires pgvector — see docker-compose.yml's
-- postgres image (pgvector/pgvector:pg16).
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateTable
CREATE TABLE "MemoryItem" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" vector(1536),
    "importance" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "sourceRunId" UUID,
    "metadata" JSONB,
    "lastAccessedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MemoryItem_tenantId_scope_kind_idx" ON "MemoryItem"("tenantId", "scope", "kind");

-- CreateIndex (approximate nearest-neighbor index for cosine distance — see
-- PostgresMemoryManager's `<=>` queries. Built after the table so it works on
-- a fresh, empty table; ivfflat needs ANALYZE once there's real data for the
-- planner to pick it up.)
CREATE INDEX "MemoryItem_embedding_idx" ON "MemoryItem" USING ivfflat ("embedding" vector_cosine_ops) WITH (lists = 100);
