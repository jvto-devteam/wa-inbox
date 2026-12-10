◇ injected env (21) from .env // tip: ⌘ multiple files { path: ['.env.local', '.env'] }
-- AlterTable
ALTER TABLE "MessageDraft" ADD COLUMN     "suggestions" TEXT[] DEFAULT ARRAY[]::TEXT[];

