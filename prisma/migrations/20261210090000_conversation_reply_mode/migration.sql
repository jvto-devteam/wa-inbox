◇ injected env (21) from .env // tip: ⌘ suppress logs { quiet: true }
-- CreateEnum
CREATE TYPE "ReplyMode" AS ENUM ('AUTO', 'SUGGEST', 'MANUAL');

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "replyMode" "ReplyMode" NOT NULL DEFAULT 'AUTO';


-- Backfill: bot nyala → AUTO, bot mati → MANUAL.
UPDATE "Conversation" SET "replyMode" = CASE WHEN "botEnabled" THEN 'AUTO' ELSE 'MANUAL' END::"ReplyMode";
