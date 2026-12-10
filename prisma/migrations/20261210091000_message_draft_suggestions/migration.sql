-- AlterTable
ALTER TABLE "MessageDraft" ADD COLUMN     "suggestions" TEXT[] DEFAULT ARRAY[]::TEXT[];

