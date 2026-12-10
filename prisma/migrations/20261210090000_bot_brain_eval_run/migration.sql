-- AlterTable
ALTER TABLE "Settings" ADD COLUMN     "botBrain" TEXT NOT NULL DEFAULT 'legacy';

-- CreateTable
CREATE TABLE "BotEvalRun" (
    "id" TEXT NOT NULL,
    "commit" TEXT NOT NULL,
    "brain" TEXT NOT NULL,
    "runs" INTEGER NOT NULL,
    "scoreAvg" DOUBLE PRECISION NOT NULL,
    "maxScore" INTEGER NOT NULL,
    "fabricatedCount" INTEGER NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotEvalRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BotEvalRun_commit_brain_createdAt_idx" ON "BotEvalRun"("commit", "brain", "createdAt");

